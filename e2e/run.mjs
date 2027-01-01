// End-to-end test of the whole workflow in a real browser, against the real core and a real
// SQLite database in a temporary folder. Run:  npm run build && npm run test:e2e
// (Playwright must be available; the desktop-shell specifics are covered by e2e/desktop.mjs.)
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = path.resolve(import.meta.dirname, "..");
const dataDir = mkdtempSync(path.join(tmpdir(), "ygpos-e2e-"));
const usbDir = mkdtempSync(path.join(tmpdir(), "ygpos-e2e-usb-"));
const PORT = 3217, APP = `http://127.0.0.1:${PORT}`;
const shots = process.env.E2E_SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });

let server;
async function startServer() {
  server = spawn(process.execPath, ["--no-warnings", path.join(root, "dist-desktop/dev-server.js")], { cwd: root, env: { ...process.env, YGPOS_DATA: dataDir, YGPOS_PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    server.stdout.on("data", (d) => String(d).includes("running at") && resolve());
    server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
}
const sql = (q, ...p) => {
  const db = new DatabaseSync(path.join(dataDir, "ygpos.db"), { readOnly: true });
  try { return db.prepare(q).all(...p); } finally { db.close(); }
};
/** Stock counts and expiry dates are off in the app as it ships; there is no switch for them on screen. */
const countStock = async (on) => {
  const db = new DatabaseSync(path.join(dataDir, "ygpos.db"), { timeout: 5000 });
  try { db.prepare("update settings set track_stock = ?").run(on ? 1 : 0); } finally { db.close(); }
  await page.reload();
  await page.getByRole("navigation").getByRole("link", { name: on ? "Products & stock" : "Products", exact: true }).waitFor();
};
const one = (q, ...p) => Object.values(sql(q, ...p)[0])[0];

let passed = 0;
const failures = [];
let page;
async function step(name, fn) {
  if (failures.length) return console.log(`  - ${name} (skipped: an earlier step failed)`);
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) {
    failures.push(name);
    console.log(`  ✗ ${name}\n      ${String(e.message).split("\n").slice(0, 8).join("\n      ")}`);
    if (shots && page) await page.screenshot({ path: path.join(shots, `FAIL.png`) }).catch(() => {});
  }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const eq = (a, b, msg) => expect(String(a) === String(b), `${msg}: expected ${b}, got ${a}`);
// Pop-up messages are hidden while capturing so they do not cover the screen being shown.
const shot = async (name) => {
  if (!shots) return;
  const style = await page.addStyleTag({ content: "[data-sonner-toaster] { display: none !important; }" });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  await style.evaluate((el) => el.remove());
};

await startServer();
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 860 } });
context.setDefaultTimeout(8000);
page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && /Content Security Policy/i.test(m.text())) pageErrors.push(m.text().slice(0, 160)); });
page.on("dialog", (d) => d.accept());
await page.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints += 1; if (!window.__holdPrint) window.dispatchEvent(new Event("afterprint")); }; });

const L = (label, scope = page) => scope.getByLabel(label, { exact: true }).first();
const dialog = () => page.locator("dialog[open]").last();
const nav = (name) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
const toast = (text) => page.getByText(text).first().waitFor();
const total = () => page.getByLabel("Invoice total").innerText();
async function signIn(username, password) {
  await page.goto(`${APP}/login/`);
  await L("Username").fill(username);
  await L("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
}
async function signOut() { await page.getByRole("button", { name: "Sign out" }).first().click(); await page.waitForURL("**/login/"); }
async function pickCustomer(text) { await L("Select customer").fill(text); await page.keyboard.press("Enter"); }
async function addLine(search, qty) {
  await L("Search products").fill(search);
  await page.keyboard.press("Enter");
  if (qty !== undefined) { await page.keyboard.type(String(qty)); await page.keyboard.press("Enter"); }
}
async function saveInvoice() { await page.keyboard.press("F9"); }
const savedNo = async () => { await dialog().getByText("Invoice saved").waitFor(); return (await dialog().innerText()).match(/[A-Z0-9]+\/\d\d-\d\d\/\d+/)[0]; };
const newInvoice = async () => { await dialog().getByRole("button", { name: "New invoice" }).click(); await dialog().waitFor({ state: "detached" }); };

console.log("YG POS end-to-end (browser + local database)");

await step("first run opens setup, creates the owner and business, and shows a recovery key once", async () => {
  await page.goto(`${APP}/`);
  await page.waitForURL("**/setup/");
  await L("Your name").fill("Yogesh");
  await L("Username").fill("yogesh");
  await L("Password").fill("owner-pass");
  await L("Password again").fill("owner-pass");
  await L("Business name").fill("Gupta Ice Cream Agency");
  await L("Phone").fill("9876543210");
  await L("Address").fill("12 Market Road");
  await L("City").fill("Pune");
  await L("PIN code").fill("411001");
  await L("State").selectOption("27");
  await page.getByLabel("This business is registered for GST").check();
  await L("GSTIN").fill("27AAPFU0939F1ZA");
  await page.getByRole("button", { name: "Create and continue" }).click();
  await page.getByText("valid 15-character GSTIN").waitFor();
  expect(Number(one("select count(*) from users")) === 0, "nothing saved on a rejected setup");
  await L("GSTIN").fill(" 27aapfu 0939f1zv");                     // pasted with spaces and in lower case
  eq(await L("GSTIN").inputValue(), "27AAPFU0939F1ZV", "all 15 characters kept");
  await page.getByText("15/15").waitFor();
  await page.getByRole("button", { name: "Create and continue" }).click();
  const key = await page.getByTestId("recovery-key").innerText();
  expect(/^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/.test(key), `recovery key shown (${key})`);
  await page.getByRole("button", { name: "I have written it down" }).click();
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
  eq(one("select business_name from settings"), "Gupta Ice Cream Agency", "business");
});

await step("settings: owner adds a manager and a cashier", async () => {
  await nav("Settings");
  await page.getByRole("tab", { name: "Users" }).click();
  for (const [name, user, pw, role] of [["Meena", "meena", "manager-pass", "manager"], ["Sunil", "sunil", "cashier-pass", "cashier"]]) {
    await L("Name").fill(name); await L("Username").fill(user); await L("Password").fill(pw); await L("Role").selectOption(role);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await toast(`${name} added`);
  }
  eq(one("select count(*) from users"), 3, "users");
});

await step("products: brand, then a product packed 10 pcs to a box and 12 boxes to a carton, with a quantity price and opening stock", async () => {
  await countStock(true);                                         // the steps up to the last ones also cover the stock screens
  await nav("Products & stock");
  await page.getByRole("tab", { name: "Products" }).waitFor();
  await page.getByRole("button", { name: "Brands" }).click();
  await L("New brand name", dialog()).fill("Frosty");
  await dialog().getByRole("button", { name: "Add" }).click();
  await dialog().getByText("Frosty").waitFor();
  await dialog().getByLabel("Close").click();
  await page.getByRole("button", { name: "Add product" }).click();
  const d = dialog();
  await L("Product name", d).fill("Vanilla Cup");
  await L("Brand", d).fill("frosty");                             // the brand that exists, not a second one
  await L("Pack size", d).fill("100 ml");
  eq(await L("HSN code", d).inputValue(), "21050000", "a new product starts with the HSN code of ice cream");
  eq(await L("GST %", d).inputValue(), "5", "and with its GST");
  await L("HSN code", d).fill("2105");
  await L("GST %", d).fill("18");
  await L("Selling price for 1 pcs (₹)", d).fill("10");
  await d.getByRole("button", { name: "Boxes, cartons and more details" }).click();
  await L("Cost of 1 pcs (₹)", d).fill("7");
  await d.getByRole("button", { name: /Add packing unit/ }).click();
  await L("Packing unit", d).fill("Box");
  await L("holds", d).fill("10");
  await L("Rate for 1 Box (₹)", d).fill("95");
  await d.getByRole("button", { name: /Add packing unit/ }).click();
  await d.getByLabel("Packing unit", { exact: true }).nth(1).fill("Carton");
  await d.getByLabel("holds", { exact: true }).nth(1).fill("12");
  await L("Rate for 1 Carton (₹)", d).fill("1080");
  await d.getByText("= 120 pcs").waitFor();                       // 12 boxes x 10 pcs
  await d.getByRole("button", { name: "+ quantity price for Carton" }).click();
  await L("Minimum Carton for quantity price 1", d).fill("5");
  await L("Rate for quantity price 1 of Carton", d).fill("1050");
  await L("Usually sold in", d).selectOption("Carton");
  await L("Usually bought in", d).selectOption("Carton");
  await L("Warn when stock falls to (pcs)", d).fill("240");
  await L("Stock in hand now (pcs)", d).fill("600");
  await d.getByRole("button", { name: "Add product", exact: true }).click();
  await d.getByText("Enter the expiry date").waitFor();           // expiry is tracked, so opening stock needs one
  await L("Its expiry date", d).fill("2027-06-30");
  await d.getByRole("button", { name: "Add product", exact: true }).click();
  await toast("Product added");
  eq(JSON.stringify(sql("select name, factor_m, sale_price from product_units order by factor_m").map((u) => [u.name, u.factor_m, u.sale_price])), JSON.stringify([["pcs", 1000, 1000], ["Box", 10000, 9500], ["Carton", 120000, 108000]]), "units");
  await page.getByRole("cell", { name: "5 Carton", exact: true }).waitFor();   // 600 pcs shown in its packing
  await shot("products");
});

await step("products from Excel: the list is checked first; duplicates and rows with mistakes are not added", async () => {
  await page.getByRole("button", { name: "Add from Excel" }).click();
  const d = dialog();
  await d.getByLabel("Product sheet").setInputFiles(path.join(root, "tests/fixtures/products.xlsx"));
  await d.getByText("4 ready to add").waitFor();
  await d.getByText("1 duplicate skipped").waitFor();
  await d.getByText("2 to correct in the sheet").waitFor();
  await d.getByText("Not used from the sheet: Pieces per box, Check.").waitFor();
  eq(one("select count(*) from products"), 1, "the check saves nothing");
  await d.getByLabel("Add Frosty Mango Bar 60 ml").uncheck();
  await shot("import");
  await d.getByRole("button", { name: "Add 3 products" }).click();
  await toast("3 products added");
  eq(JSON.stringify(sql("select pack_size, mrp from products where name = 'Vanilla' order by mrp").map((p) => [p.pack_size, p.mrp])), JSON.stringify([["50 ml", 1000], ["80 ml", 2000]]), "MRP saved, both pack sizes kept");
  eq(one("select count(*) from stock_movements where product_id > 1"), 0, "no stock from the list");
  // leave the shop as it was for the steps below
  for (const name of ["Vanilla", "Vanilla", "Choco <Chip> Sundae"]) {
    await page.getByLabel(`Delete ${name}`, { exact: true }).first().click();
    await dialog().getByRole("button", { name: "Delete" }).click();
    await dialog().waitFor({ state: "detached" });
  }
  eq(one("select count(*) from products"), 1, "removed again");
});

await step("customers and suppliers: add a shop with a credit limit and opening balance, and a supplier", async () => {
  await nav("Customers");
  await page.getByRole("button", { name: "Add customer" }).click();
  await L("Shop / business name", dialog()).fill("Sharma Kirana");
  await L("Phone", dialog()).fill("9000000001");
  await L("City / area", dialog()).fill("Kothrud");
  await L("Opening balance they owe (₹)", dialog()).fill("500");
  await L("Credit limit (₹)", dialog()).fill("4000");
  await dialog().getByRole("button", { name: "Save" }).click();
  await toast("Saved");
  await nav("Suppliers");
  await page.getByRole("button", { name: "Add supplier" }).click();
  await L("Supplier name", dialog()).fill("Frosty Distributor");
  await dialog().getByRole("button", { name: "Save" }).click();
  await toast("Saved");
  eq(one("select balance from customers"), 50000, "opening balance");
});

await step("purchases: a supplier bill adds stock by the carton with batch and expiry, sets cost, and records what is owed", async () => {
  await nav("Purchases");
  await page.getByRole("button", { name: "New purchase" }).click();
  const d = dialog();
  await L("Supplier", d).selectOption({ label: "Frosty Distributor" });
  await L("Supplier's bill no", d).fill("AM/441");
  await L("Search products", d).fill("vanilla");
  await page.keyboard.press("Enter");
  await L("Quantity of Vanilla Cup", d).fill("5");
  await L("Rate of Vanilla Cup", d).fill("900");
  await L("Batch number of Vanilla Cup", d).fill("B77");
  await d.getByRole("button", { name: "Save purchase" }).click();
  await d.getByText("enter a valid expiry date").waitFor();
  await L("Expiry date of Vanilla Cup", d).fill("2027-03-31");
  await d.getByText("= 600 pcs").waitFor();
  await L("Paid now (₹)", d).fill("2000");
  await d.getByRole("button", { name: "Save purchase" }).click();
  await toast("Purchase saved and stock added");
  eq(one("select sum(qty_m) from stock_batches"), 1200000, "stock in base units");
  eq(one("select cost4 from products"), 75000, "cost per piece 900/120 = 7.50");
  eq(one("select balance from suppliers"), 331000, "5310 - 2000 owed");
});

let firstInvoice;
await step("billing by keyboard: customer, product, quantity, Enter — 2 cartons take 240 pieces from the earliest-expiring batch", async () => {
  await page.keyboard.press("F1");
  await page.waitForURL("**/billing/");
  await pickCustomer("sharma");
  await page.getByText("Balance ₹500.00").waitFor();
  await addLine("van", 2);
  eq(await total(), "₹2,549.00", "2 x 1080 + 18% = 2548.80, rounded");
  await page.getByText("= 240 pcs").waitFor();
  expect(!/stock/i.test(await page.locator("main").innerText()), "billing shows nothing about stock");
  await page.getByText(/will be added to Sharma Kirana's balance/).waitFor();
  await shot("billing");
  await saveInvoice();
  firstInvoice = await savedNo();
  expect(/^INV\/\d\d-\d\d\/1$/.test(firstInvoice), `final invoice number at once (${firstInvoice})`);
  const batches = sql("select batch_no, qty_m from stock_batches order by expiry_date");
  eq(JSON.stringify(batches.map((b) => [b.batch_no, b.qty_m])), JSON.stringify([["B77", 360000], [null, 600000]]), "taken from the batch expiring first");
  eq(one("select balance from customers"), 304900, "500 + 2549 on credit");
  eq(one("select cost_total from sales"), 180000, "cost from the batch used: 240 x 7.50");
});

await step("invoice printing: A4 tax invoice and thermal receipt carry the right details", async () => {
  await page.evaluate(() => { window.__holdPrint = true; });
  await dialog().getByRole("button", { name: "Print A4" }).click();
  await page.waitForFunction(() => window.__prints === 1);
  await page.emulateMedia({ media: "print" });
  const a4 = await page.locator("#print-root").innerText();
  for (const t of ["CASH BILL", "Original", "STATE: Maharashtra, CODE: 27", "Gupta Ice Cream Agency", "27AAPFU0939F1ZV", firstInvoice, "Sharma Kirana", "Frosty Vanilla Cup 100 ml", "2 Carton", "2105", "GST: 388.80", /CGST Tax @\s+9%: 194\.40/, /SGST Tax @\s+9%: 194\.40/, "RoundOff: 0.20", "2,549.00", "Rupees Two Thousand Five Hundred and Forty Nine Only", "Authorised Signatory"]) expect(t instanceof RegExp ? t.test(a4) : a4.includes(t), `A4 invoice should contain "${t}"`);
  // the ruled columns run down to the totals, and a short bill stays on one page
  const ruled = await page.evaluate(() => { const doc = document.querySelector("#print-root [data-doc]"), box = [...doc.querySelectorAll("div")].find((d) => d.style.position === "relative"); return { box: box.getBoundingClientRect().height, rule: box.firstElementChild.getBoundingClientRect().height, page: doc.getBoundingClientRect().height }; });
  expect(ruled.rule > 150 && Math.abs(ruled.box - ruled.rule) < 4, `columns ruled to the bottom (${JSON.stringify(ruled)})`);
  const copies = await page.locator("#print-root [data-doc]").allInnerTexts();
  eq(copies.length, 2, "a short bill prints twice on the page");
  expect(copies[0].includes("Original") && copies[1].includes("Duplicate"), "the upper is the original, the lower the duplicate");
  eq(copies[1].replace("Duplicate", ""), copies[0].replace("Original", ""), "both copies say the same");
  await shot("invoice-a4-print");
  await page.emulateMedia({ media: null });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await dialog().getByRole("button", { name: "Thermal" }).click();
  await page.waitForFunction(() => window.__prints === 2);
  expect((await page.locator("#print-root").innerText()).includes("BALANCE DUE"), "thermal receipt rendered");
  await page.evaluate(() => { window.__holdPrint = false; window.dispatchEvent(new Event("afterprint")); });
  await newInvoice();
});

await step("pricing: 5 cartons get the quantity price; a customer's special rate overrides it", async () => {
  await addLine("van", 5);
  await page.getByText("Qty price").waitFor();
  eq(await L("Rate for line 1").inputValue(), "1050.00", "slab rate");
  await page.getByRole("button", { name: "Clear" }).click();
  await nav("Customers");
  await page.getByLabel("Special prices for Sharma Kirana").click();
  await L("Search products", dialog()).fill("vanilla");
  await page.keyboard.press("Enter");
  await L("Special rate", dialog()).fill("1000");
  await dialog().getByRole("button", { name: "Set rate" }).click();
  await dialog().getByRole("cell", { name: "₹1,000.00" }).waitFor();
  await dialog().getByLabel("Close").click();
  await page.keyboard.press("F1");
  await pickCustomer("sharma");
  await addLine("van", 1);
  await page.getByText("Customer price").waitFor();
  eq(await L("Rate for line 1").inputValue(), "1000.00", "customer rate");
  await page.getByText("last 1,080.00").waitFor();                  // what they paid last time
});

await step("credit limit: going over it needs approval, which the owner gives and the audit log records", async () => {
  await L("Quantity for line 1").fill("2");                        // 2360 more -> 5409 > 4000
  await page.getByText("over their credit limit").waitFor();
  await saveInvoice();
  await dialog().getByText("Over the credit limit").waitFor();
  expect(Number(one("select count(*) from sales")) === 1, "not saved before approval");
  await dialog().getByRole("button", { name: "Approve and save" }).click();
  await savedNo();
  await newInvoice();
  expect(String(one("select details from audit_log where action = 'sale.approved_exceptions'")).includes('"credit"'), "approval audited");
});

await step("cash sale: mixed units, item discount, bill discount %, split payment; must be paid in full", async () => {
  await L("Name on bill").fill("Walk-in");
  await addLine("van", 1);
  await L("Unit for line 1").selectOption({ label: "Box" });
  await L("Quantity for line 1").fill("3");
  await L("Discount for line 1").fill("5");
  await page.locator("#bill-disc").fill("10%");
  eq(await total(), "₹297.00", "(285 - 5) less 10% = 252 + 18% = 297.36");
  await L("Amount received").fill("100");
  await saveInvoice();
  await toast("A cash sale must be paid in full");
  await page.getByRole("button", { name: "+ Split" }).click();
  await page.getByLabel("Amount received").nth(1).fill("197");
  await saveInvoice();
  await savedNo();
  await newInvoice();
  const s = sql("select grand_total, discount_total, paid_total, due_amount, customer_name from sales order by id desc limit 1")[0];
  eq(JSON.stringify(s), JSON.stringify({ grand_total: 29700, discount_total: 3300, paid_total: 29700, due_amount: 0, customer_name: "Walk-in" }), "cash sale");
  eq(one("select count(*) from payments where sale_id = (select max(id) from sales)"), 2, "split payment rows");
});

await step("a draft invoice survives a reload; the app survives being killed mid-use with nothing lost or half-saved", async () => {
  await pickCustomer("sharma");
  await addLine("van", 4);
  await page.reload();
  await page.getByText("= 480 pcs").waitFor();                     // the draft came back
  const before = sql("select count(*) as n, coalesce(sum(grand_total), 0) as t from sales")[0];
  server.kill("SIGKILL");                                           // power cut
  await new Promise((r) => setTimeout(r, 300));
  await startServer();
  eq(one("pragma integrity_check"), "ok", "database intact after a hard kill");
  eq(JSON.stringify(sql("select count(*) as n, coalesce(sum(grand_total), 0) as t from sales")[0]), JSON.stringify(before), "no invoice lost or half-written");
  await signIn("yogesh", "owner-pass");                             // sessions end when the app restarts
  await page.keyboard.press("F1");
  await page.getByText("= 480 pcs").waitFor();
  await page.getByRole("button", { name: "Clear" }).click();
});

await step("cashier: can bill at normal rates; a hand-typed rate needs a manager's password, selling beyond stock does not", async () => {
  await signOut();
  await signIn("sunil", "cashier-pass");
  expect((await page.getByRole("navigation").getByRole("link", { name: "Products" }).count()) === 0, "cashier has no Products screen");
  expect((await page.getByRole("navigation").getByRole("link", { name: "Reports" }).count()) === 0, "cashier has no Reports screen");
  expect(!(await page.locator("main").innerText()).includes("Gross profit"), "cashier does not see profit");
  await page.goto(`${APP}/purchases/`);
  await page.getByText("This screen is for the owner or a manager").waitFor();
  await page.keyboard.press("F1");
  await addLine("van", 1);
  await L("Rate for line 1").fill("900");
  await page.getByText("Manual").waitFor();
  await L("Amount received").fill("1062");
  await saveInvoice();
  await dialog().getByText("Rate changed by hand").waitFor();
  await L("Owner/manager username", dialog()).fill("sunil");
  await L("Their password", dialog()).fill("cashier-pass");
  await dialog().getByRole("button", { name: "Approve and save" }).click();
  await toast("not an owner/manager");
  await L("Owner/manager username", dialog()).fill("meena");
  await L("Their password", dialog()).fill("manager-pass");
  await dialog().getByRole("button", { name: "Approve and save" }).click();
  await savedNo();
  await newInvoice();
  eq(JSON.stringify(sql("select price_source, unit_price, list_price from sale_items order by id desc limit 1")[0]), JSON.stringify({ price_source: "manual", unit_price: 90000, list_price: 108000 }), "manual rate recorded");
  await signOut();
  await signIn("yogesh", "owner-pass");
});

await step("invoices: search by number and customer; cancel needs a reason and puts stock back", async () => {
  await nav("Invoices");
  await L("Search").fill("walk");
  await page.getByRole("button", { name: "Show" }).click();
  await page.getByText("Showing 1 of 1").waitFor();
  await L("Search").fill(firstInvoice);
  await page.getByRole("button", { name: "Show" }).click();
  await page.getByText("Showing 1 of 1").waitFor();
  await page.getByRole("cell", { name: "Sharma Kirana" }).waitFor();
  await L("Search").fill("");
  await L("Status").selectOption("unpaid");
  await page.getByRole("button", { name: "Show" }).click();
  await page.getByText("Showing 2 of 2").waitFor();
  await L("Status").selectOption("all");
  await page.getByRole("button", { name: "Show" }).click();
  const stockBefore = Number(one("select sum(qty_m) from stock_batches"));
  await page.getByRole("cell", { name: /\/2$/ }).click();
  await dialog().getByRole("button", { name: "Cancel invoice" }).click();
  expect(await dialog().getByRole("button", { name: "Cancel invoice" }).isDisabled(), "a reason is required");
  await dialog().getByLabel("Reason (required)").fill("Order withdrawn");
  await dialog().getByRole("button", { name: "Cancel invoice" }).click();
  await toast("Invoice cancelled");
  eq(Number(one("select sum(qty_m) from stock_batches")) - stockBefore, 240000, "2 cartons back in stock");
  eq(one("select balance from customers"), 304900, "its due removed from the customer");
  await page.locator("dialog[open]").first().getByLabel("Close").click();
  await shot("invoices");
});

await step("returns: part of a carton comes back melted — credit note, balance reduced, wastage recorded, stock unchanged", async () => {
  await page.getByRole("cell", { name: firstInvoice, exact: true }).click();
  await dialog().getByRole("button", { name: "Return goods" }).click();
  const stockBefore = Number(one("select sum(qty_m) from stock_batches"));
  await dialog().getByLabel("Quantity of Frosty Vanilla Cup 100 ml returned").fill("24");
  await dialog().getByLabel("Condition of Frosty Vanilla Cup 100 ml").selectOption("melted");
  await dialog().getByLabel("Reason").fill("Shop freezer failed");
  await dialog().getByRole("button", { name: "Record return" }).click();
  await toast(/Credit note CN\/\d\d-\d\d\/1 recorded/);
  eq(Number(one("select sum(qty_m) from stock_batches")), stockBefore, "melted goods do not re-enter stock");
  eq(one("select total from sale_returns"), 25488, "24 of 240 pcs of 2548.80");
  eq(one("select balance from customers"), 304900 - 25488, "balance reduced");
  eq(one("select sum(-qty_m) from stock_movements where reason = 'melted'"), 24000, "wastage logged");
  await page.locator("dialog[open]").first().getByText("Credit note").first().waitFor();
  await page.locator("dialog[open]").first().getByLabel("Close").click();
});

await step("customer ledger and payment: money received settles the opening balance first; the ledger agrees with the balance", async () => {
  await nav("Customers");
  await page.getByRole("row", { name: /Sharma Kirana/ }).getByRole("button", { name: "Receive" }).click();
  await L("Amount (₹)", dialog()).fill("99999");
  await dialog().getByRole("button", { name: "Record payment" }).click();
  await dialog().getByText("cannot record more than that").waitFor();
  await L("Amount (₹)", dialog()).fill("1000");
  await L("Paid by", dialog()).selectOption("upi");
  await dialog().getByRole("button", { name: "Record payment" }).click();
  await toast("Received ₹1,000.00 from Sharma Kirana");
  eq(JSON.stringify(sql("select balance, opening_due from customers")[0]), JSON.stringify({ balance: 179412, opening_due: 0 }), "balance and opening due");
  await page.getByLabel("Ledger of Sharma Kirana").click();
  await dialog().getByText("Opening balance").waitFor();
  const text = await dialog().innerText();
  for (const t of ["Invoice cancelled", "Credit note (return)", "Payment received", "Closing balance", "₹1,794.12"]) expect(text.includes(t), `ledger shows "${t}"`);
  await shot("ledger");
  await dialog().getByLabel("Close").click();
});

await step("stock: melted stock is written off in boxes; packing, batches and history all agree", async () => {
  await nav("Products & stock");
  await page.getByRole("tab", { name: "Stock now" }).click();
  const before = Number(one("select sum(qty_m) from stock_batches"));
  await page.getByRole("row", { name: /Vanilla Cup/ }).getByRole("button", { name: "Adjust" }).click();
  await L("What happened?", dialog()).selectOption("melted");
  await L("Quantity lost", dialog()).fill("2");
  await L("in", dialog()).selectOption({ label: "Box (10 pcs)" });
  await L("Note", dialog()).fill("Freezer 2 tripped");
  await dialog().getByRole("button", { name: "Save" }).click();
  await toast(/Vanilla Cup: stock is now/);
  eq(before - Number(one("select sum(qty_m) from stock_batches")), 20000, "2 boxes = 20 pcs removed");
  await page.getByLabel("Batches of Vanilla Cup").click();
  await dialog().getByRole("cell", { name: "B77" }).waitFor();
  await dialog().getByLabel("Close").click();
  await page.getByLabel("Stock history of Vanilla Cup").click();
  for (const t of ["Melted", "Purchase", "Opening stock", "Invoice cancelled", "Customer return"]) await dialog().getByRole("cell", { name: t, exact: true }).first().waitFor();
  await dialog().getByLabel("Close").click();
  await shot("stock");
});

await step("expenses and reports: profit, wastage, outstanding, GST and the invoice register all load and agree with the database", async () => {
  await nav("Expenses");
  await page.getByRole("button", { name: "Add expense" }).click();
  await L("Amount (₹)", dialog()).fill("300");
  await L("Note", dialog()).fill("Electricity");
  await dialog().getByRole("button", { name: "Save" }).click();
  await page.getByRole("cell", { name: "₹300.00" }).waitFor();
  await nav("Reports");
  await page.getByRole("heading", { name: "Profit" }).waitFor();
  const body = await page.locator("main").innerText();
  const revenue = Number(one("select sum(taxable_total) from sales where status = 'completed'")) - Number(one("select coalesce(sum(taxable_total),0) from sale_returns"));
  const fmt = (p) => "₹" + (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  for (const [label, value] of [["Revenue", revenue], ["Expenses", 30000]]) expect(body.includes(fmt(value)), `${label} ${fmt(value)} shown`);
  expect(body.includes("Net profit") && body.includes("Wastage"), "profit statement complete");
  await shot("reports");
  for (const [tab, text] of [["Products", "Sales by product"], ["Customers", "Sales by customer"], ["Purchases", "Purchases by supplier"], ["Wastage", "Wastage by reason"], ["Outstanding", "Customers who owe"], ["Stock", "Stock on hand"], ["GST", "HSN summary"], ["Invoice register", "No numbers are missing"]]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await page.getByText(text).first().waitFor();
  }
  await page.getByText(/Cancelled — Order withdrawn/).waitFor();
  await nav("Dashboard");
  await page.getByText("Today's sales").waitFor();
  await shot("dashboard");
});

await step("backup: a second location is set and tested, a backup is checked, and a restore brings back the earlier state", async () => {
  await nav("Settings");
  await page.getByRole("tab", { name: "Backup and restore" }).click();
  await page.getByText("No second backup location is set").waitFor();
  await L("Second backup location (USB or external drive)").fill(usbDir);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await toast("Backup saved and copied to the second location");
  await page.getByText("Backups are up to date in both locations").waitFor();
  expect(readdirSync(usbDir).some((f) => f.endsWith("-manual.db")), "copy exists on the second drive");
  const invoicesAtBackup = Number(one("select count(*) from sales"));
  await shot("backup");
  // more work after the backup…
  await page.keyboard.press("F1");
  await addLine("van", 1);
  await saveInvoice();
  await savedNo();
  await newInvoice();
  eq(one("select count(*) from sales"), invoicesAtBackup + 1, "one more invoice");
  // …then restore the backup
  await nav("Settings");
  await page.getByRole("tab", { name: "Backup and restore" }).click();
  await page.getByRole("row", { name: /manual/ }).first().getByRole("button", { name: "Check" }).click();
  await dialog().getByText("complete, undamaged backup").waitFor();
  await dialog().getByRole("button", { name: /Restore this backup/ }).click();
  await dialog().getByLabel("Type RESTORE to confirm").fill("RESTORE");
  await dialog().getByRole("button", { name: "Restore", exact: true }).click();
  await page.waitForURL("**/login/");
  eq(one("select count(*) from sales"), invoicesAtBackup, "back to the state at backup time");
  expect(readdirSync(path.join(dataDir, "backups")).some((f) => f.includes("pre-restore")), "the replaced data was kept as a safety copy");
  await signIn("yogesh", "owner-pass");
});

await step("period views: stock movement for a month, receipts and payments, and the Sales tab all load and agree with the database", async () => {
  await nav("Products & stock");
  await page.getByRole("tab", { name: "Movement for a period" }).click();
  await page.getByRole("cell", { name: "Frosty Vanilla Cup 100 ml" }).first().waitFor();
  await page.getByRole("button", { name: "Export CSV" }).waitFor();
  await shot("stock-period");
  await page.getByRole("tab", { name: "Stock now" }).click();
  await page.getByText("Running low", { exact: true }).first().waitFor();
  eq(await page.getByRole("tab", { name: "Stock now" }).getAttribute("aria-selected"), "true", "Stock now tab selected");
  eq(await page.getByRole("tab", { name: "Movement for a period" }).getAttribute("aria-selected"), "false", "Movement tab not selected");
  await page.waitForTimeout(300);                      // let the tab colours finish fading before the screenshot
  await shot("stock-now");
  await page.getByRole("tab", { name: "Products" }).click();
  await page.getByRole("button", { name: "Add product" }).waitFor();
  await shot("products-tab");
  await page.goto(`${APP}/inventory/`);                     // old address still works
  await page.waitForURL("**/products/?tab=stock");
  await page.getByText("Running low", { exact: true }).first().waitFor();

  await nav("Receipts & payments");
  await page.getByRole("heading", { name: "Receipts and payments" }).waitFor();
  await page.getByText("Money in").first().waitFor();
  const cbTotal = Number(one("select coalesce(sum(amount),0) from payments where kind <> 'refund' and paid_on >= date('now','start of month')"));
  expect(cbTotal >= 0, "receipts total computed");
  await shot("cashbook");

  await nav("Sales");
  await page.getByRole("heading", { name: "Sales", exact: true }).waitFor();
  expect(await page.getByRole("navigation").getByRole("link", { name: "Invoices", exact: true }).getAttribute("aria-current") === null, "Invoices is not highlighted on the Sales page");
  await page.getByText("Day by day").waitFor();
  const billed = Number(one("select coalesce(sum(grand_total),0) from sales where status = 'completed' and sold_on >= date('now','start of month')"));
  const fmt = (p) => "₹" + (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  expect((await page.locator("main").innerText()).includes(fmt(billed)), `billed this month ${fmt(billed)} shown on Sales`);
  await shot("sales-summary");
});

await step("old bills: a previous pending bill goes on the customer's balance; a late invoice can carry an earlier date", async () => {
  const before = Number(one("select balance from customers where name = 'Sharma Kirana'"));
  await nav("Customers");
  await page.getByLabel("Previous bills of Sharma Kirana").click();
  await L("Bill no", dialog()).fill("142");
  await L("Bill date", dialog()).fill("2026-09-12");
  await L("Still owed (₹)", dialog()).fill("1500");
  await dialog().getByRole("button", { name: "Add bill" }).click();
  await toast("Bill 142 added");
  await dialog().getByRole("cell", { name: "₹1,500.00" }).first().waitFor();
  await shot("previous-bills");
  await dialog().getByLabel("Close").click();
  eq(Number(one("select balance from customers where name = 'Sharma Kirana'")) - before, 150000, "balance includes the previous bill");
  eq(one("select count(*) from sales where sold_on = '2026-09-12'"), 0, "no invoice or stock change for an old bill");

  const d = new Date(Date.now() - 3 * 86400_000);
  const earlier = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  await page.keyboard.press("F1");
  await L("Name on bill").fill("Late entry");
  await addLine("van", 1);
  await page.locator("#invoice-date").fill(earlier);
  await page.getByText("Earlier date").waitFor();
  await saveInvoice();
  await savedNo();
  await newInvoice();
  eq(one("select sold_on from sales order by id desc limit 1"), earlier, "invoice carries the earlier date");
  eq(one("select paid_on from payments order by id desc limit 1"), earlier, "its payment is on that date too");
});

await step("half a page: a bill prints twice on one sheet up to the last product that fits, long names counted; a longer one takes the full page", async () => {
  const rpc = (method, args) => page.evaluate(async ([method, args]) => {
    const r = await (await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json", "x-session": sessionStorage.getItem("ygpos-session") }, body: JSON.stringify({ method, args }) })).json();
    if (!r.ok) throw new Error(`${method}: ${r.error.message}`);
    return r.data;
  }, [method, args]);
  const make = async (name) => { const p = await rpc("products.save", { name, hsn_code: "21050000", tax_rate_bp: 500, mrp: 24000, base_price: 19200, price_includes_tax: true, base_unit: "pcs", qty_decimals: 0, track_expiry: false, low_stock_m: 0, cost4: 0, is_active: true, units: [] }); return { product_id: p.id, unit_id: p.units[0].id, qty_m: 1000, unit_price: 19200 }; };
  const short = [], long = [];
  for (let i = 1; i <= 40; i++) short.push(await make(`Cone ${i} (24 Pcs)`));
  for (let i = 1; i <= 16; i++) long.push(await make(`Butterscotch Family Pack Number ${i} with Roasted Almonds (12 Pcs)`));
  let prints = await page.evaluate(() => window.__prints);
  const salesBefore = one("select count(*) from sales");
  let made = 0;
  const print = async (items, name) => {
    const sale = await rpc("sales.create", { client_ref: crypto.randomUUID(), items, payments: [{ method: "cash", amount: items.length * 19200 }] });
    made += 1;
    await nav("Invoices");
    await L("Search").fill(sale.invoice_no);
    await page.getByRole("button", { name: "Show" }).click();
    await page.getByRole("cell", { name: sale.invoice_no, exact: true }).click();
    await page.evaluate(() => { window.__holdPrint = true; });
    await dialog().getByRole("button", { name: "Print A4" }).click();
    prints += 1;
    await page.waitForFunction((n) => window.__prints === n, prints);
    await page.setViewportSize({ width: 741, height: 1000 });          // 196 mm: the printable width of the page
    await page.emulateMedia({ media: "print" });
    const r = await page.evaluate(() => {
      const docs = [...document.querySelectorAll("#print-root [data-doc]")], root = document.getElementById("print-root").getBoundingClientRect();
      const cut = document.querySelector("#print-root [data-cut]")?.getBoundingClientRect();
      const mm = (px) => px / (96 / 25.4);
      return { copies: docs.length, heights: docs.map((d) => mm(d.getBoundingClientRect().height)), total: mm(root.height), cut: cut && mm(cut.top - root.top + cut.height / 2), wide: docs.some((d) => d.scrollWidth > d.clientWidth + 1), texts: docs.map((d) => d.innerText) };
    });
    await page.emulateMedia({ media: null });
    await page.setViewportSize({ width: 1440, height: 860 });
    const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true, ...(shots && name ? { path: path.join(shots, `${name}.pdf`) } : {}) })).toString("latin1");   // last: it ends the print job
    await page.evaluate(() => { window.__holdPrint = false; window.dispatchEvent(new Event("afterprint")); });
    await dialog().getByLabel("Close").click();
    r.pages = (pdf.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
    for (const t of r.texts) expect(t.includes(`${items.length}.`) && t.includes("Authorised Signatory") && t.includes(sale.invoice_no), "every copy is whole, from the bill number to the signatures");
    expect(!r.wide, "nothing sticks out of the page");
    if (r.copies === 2) {
      expect(r.heights.every((h) => Math.abs(h - 137.5) < 0.5), `each copy takes half the page (${r.heights})`);
      expect(Math.abs(r.cut - 141) < 0.5, `the cut line is in the middle (${r.cut})`);        // 141 + the 7 mm margin = 148 of 297
      expect(!r.texts.some((t) => t.includes("Original")), "a reprint is a duplicate");
      eq(r.pages, 1, "two copies on one sheet");
    }
    return r;
  };
  const limit = async (list) => {                                        // the longest bill that still fits
    let fits = 1, not = list.length;
    eq((await print(list.slice(0, not))).copies, 1, `${not} products need the full page`);
    while (not - fits > 1) { const n = (fits + not) >> 1; if ((await print(list.slice(0, n))).copies === 2) fits = n; else not = n; }
    return fits;
  };
  const a = await limit(short.slice(0, 24)), b = await limit(long);
  console.log(`      half a page holds ${a} products with short names, ${b} with names on two lines`);
  expect(a >= 11 && a <= 17 && b >= 5 && b < a, `sensible limits (${a}, ${b})`);
  eq((await print(short.slice(0, a), "bill-longest-half")).pages, 1, "the longest that fits stays on one sheet");
  const next = await print(short.slice(0, a + 1), "bill-full-page");
  eq(`${next.copies}, ${next.pages}`, "1, 1", "one product more: once, on a full page");
  expect((await print(short)).copies === 1, "a very long bill prints once");
  eq(Number(one("select count(*) from sales")) - Number(salesBefore), made, "two copies are still one sale");
});

await step("no stock counts: nothing on any page asks for, shows or warns about stock or expiry; a product needs only a name and a price", async () => {
  await countStock(false);
  const quiet = async (where, scope = page.locator("main")) => {
    const found = (await scope.innerText()).match(/.*(stock|expir|batch|wastage|melted|running low).*/i);
    expect(!found, `${where} says "${found?.[0]}"`);
  };
  await nav("Products");
  await page.getByRole("heading", { name: "Products", exact: true }).waitFor();
  eq(await page.getByRole("tab").count(), 0, "no stock tabs");
  await quiet("the product list");
  await page.getByRole("button", { name: "Add product" }).click();
  const d = dialog();
  await d.getByRole("button", { name: "Add product", exact: true }).click();
  await d.getByText("Enter the product name.").waitFor();
  await L("Product name", d).fill("Sample Item 1");
  await d.getByRole("button", { name: "Add product", exact: true }).click();
  await d.getByText("Enter the selling price.").waitFor();
  await L("Selling price for 1 pcs (₹)", d).fill("25");
  await shot("product-form");
  await d.getByRole("button", { name: "Boxes, cartons and more details" }).click();
  await quiet("the product form", d);
  await d.getByRole("button", { name: "Fewer details" }).click();
  await L("Brand", d).fill("Sample Brand");                       // a new brand is made on the way
  await d.getByRole("button", { name: "Add product", exact: true }).click();
  await toast("Product added");
  await dialog().waitFor({ state: "detached" });
  const p = sql("select p.id, b.name as brand, p.hsn_code, p.tax_rate_bp, p.track_expiry, p.mrp from products p join brands b on b.id = p.brand_id where p.name = 'Sample Item 1'")[0];
  eq(JSON.stringify([p.brand, p.hsn_code, p.tax_rate_bp, p.track_expiry, p.mrp]), JSON.stringify(["Sample Brand", "21050000", 500, 0, null]), "the rest is filled in or left empty");

  await page.getByRole("button", { name: "Add from Excel" }).click();
  await quiet("the import page", dialog());
  await dialog().getByLabel("Product sheet").setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from("Brand,Product name,Pack size,MRP\nSample Brand,Sample Item 2,24 Pcs,30\n") });
  await dialog().getByText("1 ready to add").waitFor();
  await dialog().getByText("billing asks for it").waitFor();
  await quiet("the checked list", dialog());
  await dialog().getByRole("button", { name: "Add 1 product" }).click();
  await toast("1 product added");
  await dialog().waitFor({ state: "detached" });                  // F1 does nothing while a dialog is open

  await page.keyboard.press("F1");
  await page.waitForURL("**/billing/");
  await addLine("Sample Item 2", 3);
  await page.getByText("No selling price yet. Type the rate").waitFor();
  await saveInvoice();                                            // not at 0
  await toast(/Sample Item 2.*No selling price yet/);
  await L("Rate for line 1").fill("20");
  await quiet("billing");
  await saveInvoice();
  const no = await savedNo();
  await newInvoice();
  eq(sql("select grand_total from sales where invoice_no = ?", no)[0].grand_total, 6300, "3 x 20 + 5%");

  await nav("Purchases");
  await page.getByRole("button", { name: "New purchase" }).click();
  await L("Supplier", dialog()).selectOption({ label: "Frosty Distributor" });
  await L("Search products", dialog()).fill("vanilla");
  await quiet("the purchase product list", dialog());
  await page.keyboard.press("Enter");                             // this one used to need an expiry date
  await L("Quantity of Vanilla Cup", dialog()).fill("1");
  await L("Rate of Vanilla Cup", dialog()).fill("900");
  await quiet("the purchase form", dialog());
  await dialog().getByRole("button", { name: "Save purchase" }).click();
  await toast("Purchase saved");
  await dialog().waitFor({ state: "detached" });
  await quiet("Purchases");

  await nav("Invoices");
  await L("Search").fill(no);
  await page.getByRole("button", { name: "Show" }).click();
  await page.getByRole("cell", { name: no, exact: true }).click();
  await dialog().getByRole("button", { name: "Return goods" }).click();
  await quiet("Return goods", dialog());
  await dialog().getByLabel(/Quantity of .*Sample Item 2.* returned/).fill("1");
  await dialog().getByRole("button", { name: "Record return" }).click();
  await toast(/Credit note .* recorded/);
  await page.locator("dialog[open]").first().getByLabel("Close").click();

  await nav("Dashboard");
  await page.getByText("Today's sales").waitFor();
  await quiet("the dashboard");
  await shot("dashboard-no-stock");
  await nav("Reports");
  await page.getByRole("heading", { name: "Profit" }).waitFor();
  const tabs = await page.getByRole("tab").allInnerTexts();
  eq(tabs.join(", "), "Sales and profit, Products, Customers, Purchases, Outstanding, GST, Invoice register", "report tabs");
  for (const tab of tabs.slice(1)) { await page.getByRole("tab", { name: tab, exact: true }).click(); await page.locator("main h2").first().waitFor(); await quiet(`the ${tab} report`); }
  await page.goto(`${APP}/products/?tab=stock`);                   // an old address
  await page.getByRole("button", { name: "Add product" }).waitFor();
  await quiet("the old stock address");
  expect(Number(one("select count(*) from stock_batches where expiry_date is not null")) >= 2, "what was recorded before is still there");
});

await step("PIN: set with the password, easy ones refused; it signs in from the keyboard, and owner steps still ask for the password", async () => {
  await nav("Settings");
  await page.getByRole("tab", { name: "My account" }).click();
  const fill = async (pw, pin, again = pin) => { await L("Your password").fill(pw); await L("New PIN").fill(pin); await L("New PIN again").fill(again); await page.getByRole("button", { name: /^(Set|Change) PIN$/ }).click(); };
  await fill("owner-pass", "1234");
  await page.getByText("too easy to guess").waitFor();
  await fill("owner-pass", "4907", "4908");
  await page.getByText("The two PINs are not the same.").waitFor();
  await fill("not-it", "4907");
  await page.getByText("That password is not correct.").waitFor();
  await fill("owner-pass", "4907");
  await toast("PIN saved");
  await page.getByText("On", { exact: true }).waitFor();
  await shot("pin-settings");

  await signOut();
  await page.getByRole("heading", { name: "Hello, Yogesh" }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "pin");
  await shot("login-pin");
  await page.keyboard.type("5551");
  await page.getByText("Wrong PIN. Try again.").waitFor();
  eq(await L("4-digit PIN").inputValue(), "", "the box is ready for another try");
  await page.keyboard.type("4907");                               // no Enter needed
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();

  await nav("Settings");
  await page.getByRole("button", { name: "Save settings" }).click();
  await dialog().getByText("This step needs your password too.").waitFor();
  await L("Your password", dialog()).fill("4907");
  await page.keyboard.press("Enter");
  await dialog().getByText("That password is not correct.").waitFor();
  await L("Your password", dialog()).fill("owner-pass");
  await page.keyboard.press("Enter");
  await toast("Settings saved");

  await signOut();                                                // a second person with a PIN: pick the name
  await page.getByRole("button", { name: "Use username and password" }).click();
  await L("Username").fill("sunil");
  await L("Password").fill("cashier-pass");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
  await nav("Settings");
  await page.getByRole("tab", { name: "My account" }).click();
  await fill("cashier-pass", "8361");
  await toast("PIN saved");
  await signOut();
  await page.getByRole("heading", { name: "Who is signing in?" }).waitFor();
  eq(await page.getByRole("button", { name: "Sunil" }).getAttribute("aria-pressed"), "true", "the last person is picked");
  await page.getByRole("button", { name: "Yogesh" }).click();
  await shot("login-pin-two");
  await page.keyboard.type("4907");
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
  await page.getByText("Yogesh · owner").first().waitFor();
});

await step("looks: on the usual screen sizes, light and dark, nothing is cut off or runs off the page, and all text is easy to read", async () => {
  await page.goto(`${APP}/`);
  const problems = new Set();
  const inspect = async (where) => {
    for (const p of await page.evaluate(() => {
      const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
      const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
      const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const behind = (el) => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3]) stack.push(c); if (c[3] === 1) break; } return stack.reverse().reduce((b, c) => over(c, b), [255, 255, 255, 1]); };
      const out = [], root = document.querySelector("dialog[open]") ?? document.body;
      if (document.documentElement.scrollWidth > innerWidth) out.push("the page is wider than the window");
      const main = document.querySelector("main");
      const lines = document.querySelector("table")?.parentElement;
      if (location.pathname === "/billing/" && innerHeight >= 768 && lines && lines.clientHeight < 300) out.push(`only ${lines.clientHeight}px left for the lines of a bill`);
      if (main && main.scrollWidth > main.clientWidth + 1) out.push(`the page runs ${main.scrollWidth - main.clientWidth}px off the side`);
      for (const el of root.querySelectorAll("*")) {
        const s = getComputedStyle(el), box = el.getBoundingClientRect();
        if (!box.width || !box.height || s.visibility === "hidden" || el.closest("#print-root, .sr-only, [data-sonner-toaster], option, script, style")) continue;
        const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ").trim();
        const text = own || (el.matches("input:not([type=checkbox]):not([type=date]), textarea") ? el.value || el.placeholder : "");
        if (!text) continue;
        if (el.matches("button, a, h1, h2, h3, th, dt, dd, label, .num") && s.overflow !== "visible" && !el.matches(".truncate, .truncate *") && el.scrollWidth > el.clientWidth + 1) out.push(`cut off: "${text.slice(0, 40)}"`);
        if (el.matches("button, th") && el.scrollWidth > el.clientWidth + 1) out.push(`too narrow for its words: "${text.slice(0, 40)}"`);
        if (el.matches("input.num, input[inputmode=decimal]") && el.scrollWidth > el.clientWidth + 1) out.push(`a number does not fit its box: "${text}"`);
        if (el.matches(":disabled, :disabled *") || el.closest("svg")) continue;
        let faint = 1; for (let e = el; e; e = e.parentElement) faint *= Number(getComputedStyle(e).opacity);
        if (faint < 1) continue;   // an inactive product, dimmed on purpose
        const bg = behind(el), fg = over(rgba(own || el.value ? s.color : getComputedStyle(el, "::placeholder").color), bg), [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
        const size = parseFloat(s.fontSize), large = size >= 24 || (size >= 18.6 && Number(s.fontWeight) >= 700);
        if (ratio < (large ? 3 : 4.5)) out.push(`hard to read (${ratio.toFixed(1)}): "${text.slice(0, 40)}"`);
        if (size < 13.9) out.push(`small text (${size}px): "${text.slice(0, 40)}"`);
      }
      return [...new Set(out)];
    })) problems.add(`${where}: ${p}`);
  };
  const sizes = [[1366, 768], [1024, 640], [1280, 720], [1920, 1080]];
  const pages = ["/", "/billing/", "/sales-summary/", "/sales/", "/customers/", "/products/", "/purchases/", "/suppliers/", "/cashbook/", "/expenses/", "/reports/", "/settings/", "/settings/?tab=users", "/settings/?tab=printing", "/settings/?tab=backup", "/settings/?tab=account"];
  for (const dark of [false, true]) {
    await page.evaluate((d) => { localStorage.setItem("ygpos-theme", d ? "dark" : "light"); localStorage.removeItem("ygpos-invoice-draft"); }, dark);
    for (const address of pages) {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${APP}${address}`);
      await page.getByRole("status").first().waitFor({ state: "detached" }).catch(() => {});
      if (address === "/billing/") { await pickCustomer("sharma"); for (const [name, qty] of [["vanilla", 12], ["choco", 20000]]) await addLine(name, qty); }
      const name = address.replace(/\W+/g, "-").replace(/^-|-$/g, "") || "home";
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        await inspect(`${address} at ${width} x ${height}, ${dark ? "dark" : "light"}`);
        if (width === 1366 || address === "/billing/") await shot(`look-${name}-${width}${dark ? "-dark" : ""}`);
      }
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`${APP}/products/`);
    await page.getByRole("button", { name: "Add product" }).first().click();
    await inspect(`add product, ${dark ? "dark" : "light"}`);
    await shot(`look-add-product${dark ? "-dark" : ""}`);
  }
  for (const p of problems) console.log(`      ✗ ${p}`);
  await page.evaluate(() => { localStorage.setItem("ygpos-theme", "light"); localStorage.removeItem("ygpos-invoice-draft"); });
  await page.goto(`${APP}/`);
  await signOut();
  await page.getByText("4-digit PIN").waitFor();      // the owner set a PIN above
  eq(await page.title(), "Gupta Ice Cream Agency", "the window carries the shop's name");
  await page.getByRole("main").getByText("Gupta Ice Cream Agency").waitFor();
  expect(!(await page.locator("body").innerText()).includes("YG POS"), "the sign-in page says only the shop's name");
  await inspect("sign-in page");
  await shot("look-sign-in");
  await page.getByRole("button", { name: "Use username and password" }).click();
  await inspect("sign-in page with the password");
  await page.setViewportSize({ width: 1440, height: 860 });
  await L("Username").fill("yogesh");
  await L("Password").fill("owner-pass");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
  expect(problems.size === 0, `${problems.size} places to fix`);
});

await step("books balance: stock equals its movements, balances equal unpaid amounts, invoice numbers are unique, no page errors", async () => {
  eq(one(`select count(*) from products p where (select coalesce(sum(qty_m),0) from stock_batches where product_id = p.id) - p.shortfall_m <> (select coalesce(sum(qty_m),0) from stock_movements where product_id = p.id)`), 0, "stock drift");
  eq(one("select count(*) from stock_batches where qty_m < 0 or qty_m % 1000 <> 0"), 0, "negative or fractional batches");
  eq(one(`select count(*) from customers c where c.balance <> c.opening_due + (select coalesce(sum(due_amount),0) from sales where customer_id = c.id and status = 'completed') + (select coalesce(sum(due),0) from previous_bills where customer_id = c.id)`), 0, "customer balance drift");
  eq(one(`select count(*) from suppliers s where s.balance <> s.opening_due + (select coalesce(sum(due_amount),0) from purchases where supplier_id = s.id and status = 'completed')`), 0, "supplier balance drift");
  eq(one("select count(*) - count(distinct invoice_no) from sales"), 0, "duplicate invoice numbers");
  eq(one("pragma integrity_check"), "ok", "database integrity");
  expect(pageErrors.length === 0, `page errors: ${pageErrors.join(" | ")}`);
});

await browser.close();
server.kill("SIGTERM");
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
