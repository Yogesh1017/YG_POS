// Updates a made-up shop from an older version of YG POS to this one and checks that nothing is lost,
// that a backup was taken first, and that the older version can be put back with that backup.
//   node e2e/upgrade.mjs <old> <new>      each is an installer (.exe, Windows) or a built dist-desktop/dev-server.js
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const [oldApp, newApp] = process.argv.slice(2).map((p) => path.resolve(p));
const installed = oldApp.endsWith(".exe");
const work = mkdtempSync(path.join(tmpdir(), "ygpos-upgrade-"));
// The installed app uses its normal folder, as on a shop's computer. This runs on a throw-away machine only.
// It is named after the package, not after the product.
const dataDir = installed ? path.join(process.env.APPDATA, "yg-pos", "data") : path.join(work, "data");
if (installed && (!process.env.CI || existsSync(dataDir))) throw new Error("This test installs YG POS and writes to its data folder. It only runs on a clean CI machine.");
const programDir = path.join(work, "app"), dbFile = path.join(dataDir, "ygpos.db"), backups = path.join(dataDir, "backups");
const detailsFile = path.join(work, "details.json");
writeFileSync(detailsFile, JSON.stringify({ business_name: "Not this", phone: "0000000000", address: "Not this", invoice_terms: "Goods once sold are not taken back", gstin: "Not this", bill_tagline: "SAMPLE BRANDS", bill_address: "SAMPLE ROAD, PUNE", invoice_prefix: "" }));

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const same = (a, b, msg) => { const [x, y] = [JSON.stringify(a), JSON.stringify(b)]; if (x !== y) { let i = 0; while (x[i] === y[i]) i++; throw new Error(`${msg}\n        now    …${x.slice(Math.max(0, i - 60), i + 80)}\n        before …${y.slice(Math.max(0, i - 60), i + 80)}`); } };
const ok = (msg) => console.log(`  ✓ ${msg}`);

let app = null, page = null, server = null, token = "";
async function start(which, env = {}) {
  if (!installed) {
    const port = 3300 + Math.floor(Math.random() * 500);
    server = spawn(process.execPath, ["--no-warnings", which], { env: { ...process.env, YGPOS_DATA: dataDir, YGPOS_PORT: String(port), ...env }, stdio: ["ignore", "pipe", "inherit"] });
    server.url = `http://127.0.0.1:${port}`;
    await new Promise((resolve, reject) => { server.stdout.on("data", (d) => String(d).includes("running at") && resolve()); server.on("exit", (c) => reject(new Error(`the app stopped (${c})`))); });
    return;
  }
  const r = spawnSync(which, ["/S", `/D=${programDir}`], { stdio: "inherit", windowsVerbatimArguments: true, timeout: 240_000 });
  expect(r.status === 0, `installing ${path.basename(which)} (${r.status ?? r.error})`);
  const { _electron } = createRequire(import.meta.url)("playwright");
  app = await _electron.launch({ executablePath: path.join(programDir, "YG POS.exe"), env: { ...process.env, ...env } });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.waitForURL(/login|setup/);
  const folder = path.join(await app.evaluate(({ app: a }) => a.getPath("userData")), "data");
  expect(folder.toLowerCase() === dataDir.toLowerCase(), `the app keeps its data in ${folder}, not in ${dataDir}`);
}
async function stop() {
  if (server) { const s = server; server = null; s.removeAllListeners("exit"); await new Promise((r) => { s.on("exit", r); s.kill("SIGTERM"); }); }
  if (app) { await app.close(); app = page = null; }
}
async function rpc(method, args = {}) {
  const send = async ([url, m, a, t]) => (await fetch(`${url}/api/rpc`, { method: "POST", headers: { "content-type": "application/json", "x-session": t }, body: JSON.stringify({ method: m, args: a }) })).json();
  const r = page ? await page.evaluate(send, ["", method, args, token]) : await send([server.url, method, args, token]);
  if (!r.ok) throw new Error(`${method}: ${r.error.message}`);
  return r.data;
}
const signIn = async () => { token = (await rpc("auth.login", { username: "owner", password: "owner-pass" })).token; };
const ref = () => crypto.randomUUID();

/** Every row of every table. */
function snapshot(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all().map((t) => t.name);
    return Object.fromEntries(tables.map((t) => [t, db.prepare(`select * from "${t}" order by rowid`).all().map((r) => ({ ...r }))]));
  } catch (e) { throw new Error(`reading ${file}: ${e.message}`); } finally { db.close(); }
}
/** The version of the database's layout. */
const layout = () => { const db = new DatabaseSync(dbFile, { readOnly: true }); try { return db.prepare("pragma user_version").get().user_version; } finally { db.close(); } };
/** The rows of `now` cut down to the tables, columns and row counts there were before. */
const cut = (now, before) => Object.fromEntries(Object.entries(before).map(([t, rows]) => [t, (now[t] ?? []).slice(0, t === "audit_log" ? rows.length : undefined).map((r) => (rows[0] ? Object.fromEntries(Object.keys(rows[0]).map((k) => [k, r[k]])) : r))]));
const withoutConfig = (s) => { const c = { ...s }; delete c.config; return c; };

console.log(`YG POS update: ${path.basename(oldApp)} -> ${path.basename(newApp)}`);
let shopBefore, billsBefore, reportsBefore;
const range = { from: "2020-01-01", to: "2099-12-31" };
const readReports = async () => ({ gst: await rpc("reports.gst", range), stock: await rpc("reports.stock"), outstanding: await rpc("reports.outstanding"), products: await rpc("products.list"), customers: await rpc("customers.list") });
try {
  await start(oldApp);
  token = (await rpc("setup.create", { username: "owner", display_name: "Owner", password: "owner-pass", business: { business_name: "Sample Agency", phone: "9000000000", address: "1 Sample Road", city: "Pune", pincode: "411001", state_code: "27", gst_registered: true, gstin: "27AAPFU0939F1ZV", default_tax_rate_bp: 500, prices_include_tax: true, invoice_prefix: "SA" } })).token;
  await rpc("users.create", { display_name: "Cashier", username: "cashier", password: "cashier-pass", role: "cashier" });
  const products = [];
  for (let i = 1; i <= 25; i++) {
    products.push(await rpc("products.save", { name: `Sample ${i}`, hsn_code: i % 4 ? "2105" : "", tax_rate_bp: i % 5 ? 500 : 1800, price_includes_tax: i % 3 > 0, base_unit: "pcs", qty_decimals: 0, track_expiry: false, low_stock_m: 10000, cost4: 70000, is_active: true, base_price: 1000 + i * 37,
      units: [{ name: "Box", factor_m: 12000, sale_price: 11000 + i * 400 }], default_sale_unit: "Box", opening: i % 6 ? { qty_m: 600000 } : null }));
  }
  const customers = [];
  for (const c of [{ name: "Customer One", gstin: "27AAPFU0939F1ZV", address: "2 Sample Road", city: "Pune", opening_balance: 50000 }, { name: "Customer Two", state_code: "29", phone: "9000000002" }, { name: "Customer Three", credit_limit: 5000000 }]) customers.push(await rpc("customers.save", c));
  await rpc("previousBills.add", { client_ref: ref(), customer_id: customers[0].id, bill_no: "77", bill_date: "2026-08-01", amount: 123400 });
  const sales = [];
  for (let n = 0; n < 40; n++) {
    const items = products.filter((_, i) => (i + n) % 5 < 2).slice(0, 1 + (n % 9)).filter((p) => p.on_hand_m > 0).map((p, i) => { const u = p.units[(i + n) % 2]; return { product_id: p.id, unit_id: u.id, qty_m: 1000 * (1 + ((i + n) % 3)), unit_price: u.sale_price, discount: n % 7 === 3 ? 100 : 0 }; });
    if (items.length) sales.push(await rpc("sales.create", { client_ref: ref(), customer_id: customers[n % 3].id, items, bill_discount: n % 6 === 5 ? 500 : 0, payments: n % 2 ? [{ method: n % 4 === 1 ? "cash" : "upi", amount: 5000 }] : [], note: n % 10 ? null : "Sample note", approved: ["price", "credit"] }));
  }
  expect(sales.length > 30, "enough bills");
  await rpc("sales.cancel", { id: sales[4].id, reason: "Sample reason" });
  const back = await rpc("sales.get", { id: sales[8].id });
  await rpc("sales.return", { client_ref: ref(), sale_id: back.id, reason: "Sample", refund_method: "cash", items: [{ sale_item_id: back.items[0].id, base_qty_m: 1000, disposition: "melted" }] });
  await rpc("customers.collect", { client_ref: ref(), customer_id: customers[0].id, amount: 70000, method: "cash" });
  billsBefore = await Promise.all(sales.map((s) => rpc("sales.get", { id: s.id })));
  reportsBefore = await readReports();
  await stop();
  shopBefore = snapshot(dbFile);
  ok(`the older version made a shop: ${products.length} products, ${customers.length} customers, ${sales.length} bills, last one ${sales.at(-1).invoice_no}`);
  const filesBefore = new Set(readdirSync(backups)), layoutBefore = layout(), keep = path.join(work, "before-update.db");
  copyFileSync(dbFile, keep);

  await start(newApp, { YGPOS_SHOP_DETAILS: detailsFile });
  const pre = readdirSync(backups).filter((f) => !filesBefore.has(f) && f.endsWith("-pre-upgrade.db"));
  if (layout() === layoutBefore) {
    expect(pre.length === 0, `no extra backup when the database does not change (${pre})`);
    ok("the database needed no change for this version");
  } else {
    expect(pre.length === 1, `one backup from before the update (${pre})`);
    copyFileSync(path.join(backups, pre[0]), keep);
    same(snapshot(keep), shopBefore, "the backup holds the shop exactly as it was");
    ok("a backup was taken before the update, and it holds everything");
  }

  await signIn();
  const now = snapshot(dbFile);
  const expected = structuredClone(withoutConfig(shopBefore));
  expected.settings[0].invoice_terms = "Goods once sold are not taken back";      // it was empty; nothing else is touched
  same(withoutConfig(cut(now, shopBefore)), expected, "every row of every table is unchanged");
  for (const c of shopBefore.config.filter((c) => !c.key.startsWith("last_backup"))) same(now.config.find((n) => n.key === c.key), c, `preference ${c.key}`);
  ok("products, stock, customers, balances, bills, payments, users and settings are all as they were");
  const like = (a, b) => (Array.isArray(b) ? b.map((x, i) => like(a?.[i], x)) : b && typeof b === "object" ? Object.fromEntries(Object.keys(b).map((k) => [k, like(a?.[k], b[k])])) : a);
  const billsNow = await Promise.all(sales.map((s) => rpc("sales.get", { id: s.id })));
  same(like(billsNow, billsBefore), billsBefore, "old bills read the same");
  same(like(await readReports(), reportsBefore), reportsBefore, "reports read the same");
  ok("old bills and reports read the same");
  const config = await rpc("config.get"), settings = await rpc("settings.get");
  same([config.bill_tagline, config.bill_address, settings.business_name, settings.phone, settings.address, settings.invoice_prefix], ["SAMPLE BRANDS", "SAMPLE ROAD, PUNE", "Sample Agency", "9000000000", "1 Sample Road", "SA"], "the shop's details fill only what was empty");
  ok("details that come with the installer fill empty settings and replace nothing");

  const p = products[0];
  const next = await rpc("sales.create", { client_ref: ref(), items: [{ product_id: p.id, unit_id: p.units[0].id, qty_m: 1000, unit_price: p.units[0].sale_price }], payments: [], customer_id: customers[2].id, approved: ["price", "credit"] });
  const last = sales.at(-1).invoice_no.split("/");
  expect(next.invoice_no === [...last.slice(0, 2), Number(last[2]) + 1].join("/"), `numbers go on: ${sales.at(-1).invoice_no}, then ${next.invoice_no}`);
  expect(next.cgst_total === next.sgst_total, "the new bill has equal halves");
  await rpc("auth.setPin", { password: "owner-pass", pin: "4907" });
  const [who] = await rpc("auth.pinUsers");
  token = (await rpc("auth.pinLogin", { user_id: who.id, pin: "4907" })).token;
  same(await Promise.all(sales.map((s) => rpc("sales.get", { id: s.id }))), billsNow, "a PIN sign-in sees the same bills");
  ok("a PIN can be set after the update, and signs in");
  ok(`bill numbers go on: ${sales.at(-1).invoice_no}, then ${next.invoice_no}`);

  if (page) {
    await page.evaluate((t) => { sessionStorage.setItem("ygpos-session", t); }, token);
    await page.goto("app://ygpos/sales/");
    const old = sales.at(-1);
    await page.getByRole("cell", { name: old.invoice_no, exact: true }).click();
    const text = await page.locator("dialog[open] [data-doc=invoice-a4]").innerText();
    expect(text.includes(old.invoice_no) && text.includes("SAMPLE BRANDS") && text.includes(old.items[0].name), "an old bill opens in the new layout");
    ok("an old bill opens in the new layout");
  }
  await stop();

  // Going back: install the older version and put the backup in the place of the database.
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) rmSync(f, { force: true });
  copyFileSync(keep, dbFile);
  await start(oldApp);
  await signIn();
  same(await Promise.all(sales.map((s) => rpc("sales.get", { id: s.id }))), billsBefore, "after going back the bills are the same");
  same(await readReports(), reportsBefore, "after going back the reports are the same");
  await stop();
  same(withoutConfig(cut(snapshot(dbFile), shopBefore)), withoutConfig(shopBefore), "after going back every row is the same");
  ok("the older version can be put back with that backup");
  console.log("\nupdate test passed");
} catch (e) {
  console.log(`  ✗ ${e.message}`);
  await stop().catch(() => {});
  process.exit(1);
}
process.exit(0);
