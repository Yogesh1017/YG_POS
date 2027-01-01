// Installs an older version, then the installer made for one shop over it, the way a shop does it (no folder given), and
// checks that there is still one app, in the same place, with the same data, and that it carries the shop's name.
//   node e2e/shop-installer.mjs <old installer> <shop installer> <name>      Windows, on a throw-away machine only
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const [oldFile, newFile] = process.argv.slice(2, 4).map((p) => path.resolve(p)), name = process.argv[4];
const dataDir = path.join(process.env.APPDATA, "yg-pos", "data");
if (!process.env.CI || existsSync(dataDir)) throw new Error("This test installs YG POS and writes to its data folder. It only runs on a clean CI machine.");
const { _electron } = createRequire(import.meta.url)("playwright");
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const eq = (a, b, msg) => expect(JSON.stringify(a) === JSON.stringify(b), `${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const ps = (script) => { const r = spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }); expect(r.status === 0, r.stderr); return r.stdout.trim().split(/\r?\n/).filter(Boolean); };
/** Every shortcut and every entry in Windows' list of apps that belongs to this app. */
const traces = () => ({
  links: ps(`$w = New-Object -ComObject WScript.Shell; Get-ChildItem ([Environment]::GetFolderPath('Desktop')), ([Environment]::GetFolderPath('Programs')) -Filter *.lnk -Recurse | ForEach-Object { $t = $w.CreateShortcut($_.FullName).TargetPath; if ($t -like '*YG POS*') { $_.Directory.Name + '|' + $_.BaseName + '|' + $t } }`).map((l) => l.split("|")),
  apps: ps(`Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.UninstallString -like '*YG POS*' -or $_.DisplayName -like '*${name}*' -or $_.DisplayName -like 'YG POS*' } | ForEach-Object { $_.DisplayName }`),
});
const install = (file) => { const r = spawnSync(file, ["/S"], { stdio: "inherit", timeout: 240_000 }); expect(r.status === 0, `installing ${path.basename(file)} (${r.status ?? r.error})`); };
async function open(exe, work) {
  const app = await _electron.launch({ executablePath: exe });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.waitForURL(/login|setup/);
  const rpc = async (method, args = {}, token = "") => {
    const r = await page.evaluate(async ([m, a, t]) => (await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json", "x-session": t }, body: JSON.stringify({ method: m, args: a }) })).json(), [method, args, token]);
    if (!r.ok) throw new Error(`${method}: ${r.error.message}`);
    return r.data;
  };
  try { return await work({ app, page, rpc }); } finally { await app.close(); }
}
const windowTitle = ({ app }) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
const ok = (msg) => console.log(`  ✓ ${msg}`);

console.log(`Shop installer: ${path.basename(oldFile)} -> ${path.basename(newFile)}`);
install(oldFile);
const before = traces();
eq(before.links.map((l) => l[1]), ["YG POS", "YG POS"], "shortcuts of the older version");
const exe = before.links[0][2];
const products = await open(exe, async (w) => {
  const { token } = await w.rpc("setup.create", { username: "owner", display_name: "Owner", password: "owner-pass", business: { business_name: name.toUpperCase(), phone: "9000000000", state_code: "27", gst_registered: false } });
  for (let i = 1; i <= 5; i++) await w.rpc("products.save", { name: `Sample ${i}`, tax_rate_bp: 500, price_includes_tax: true, base_unit: "pcs", qty_decimals: 0, track_expiry: false, low_stock_m: 0, cost4: 0, is_active: true, base_price: 1000 * i, units: [] }, token);
  await w.rpc("auth.setPin", { password: "owner-pass", pin: "4907" }, token);
  return w.rpc("products.list", {}, token);
});
ok("the older version is installed and has a shop with products and a PIN in it");

install(newFile);
const after = traces();
eq(after.links.map((l) => l[1]), [name, name], "shortcuts now");
expect(after.links.every((l) => l[2] === exe), `the shortcuts open ${after.links.map((l) => l[2])}, not ${exe}`);
eq(after.apps.length, 1, `entries in Windows' list of apps (${after.apps})`);
expect(after.apps[0].startsWith(name), `the entry says ${after.apps[0]}`);
expect(readdirSync(path.dirname(exe)).filter((f) => f.endsWith(".exe") && !/uninstall/i.test(f)).length === 1, "one program file");
ok("it replaced the older one: one app, same folder, one desktop and one menu shortcut, both with the shop's name");

await open(exe, async (w) => {
  await w.page.getByText("Hello, Owner").waitFor();
  await w.page.getByRole("main").getByText(name, { exact: true }).waitFor();
  eq(await windowTitle(w), name, "window title");
  expect(!(await w.page.locator("body").innerText()).includes("YG POS"), "the sign-in page still says YG POS");
  await w.page.getByLabel("4-digit PIN").pressSequentially("4907");
  await w.page.getByRole("heading", { name: "Dashboard" }).waitFor();
  const token = await w.page.evaluate(() => sessionStorage.getItem("ygpos-session"));
  eq(await w.rpc("products.list", {}, token), products, "products");
});
ok("it opens the same data: the PIN still signs in, and the products are the same");
process.exit(0);
