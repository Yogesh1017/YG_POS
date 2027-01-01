// Builds the installer for one shop:  npm run build && npm run dist:shop -- <shop-details.json> [output folder]
// The same app, with the shop's details beside it and the shop's name on the shortcut and in Windows.
// The app id, the program file and the data folder do not change, so it updates an installed copy in place.
// The details file and the installer belong to the shop: keep both out of the repository.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Arch, build, Platform } from "electron-builder";

const [details, output = "release-shop"] = process.argv.slice(2);
if (!details) throw new Error("Give the shop's details file.");
// The same rule the app uses on screen.
const r = spawnSync(process.execPath, ["node_modules/esbuild/bin/esbuild", "src/lib/name.ts", "--format=esm"], { encoding: "utf8" });
const { appName } = await import(`data:text/javascript,${encodeURIComponent(r.stdout)}`);
const name = appName(JSON.parse(readFileSync(details, "utf8")).business_name);
const fileName = name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
const config = JSON.parse(readFileSync("package.json", "utf8")).build;
await build({
  targets: Platform.WINDOWS.createTarget("nsis", Arch.x64), publish: "never",
  config: {
    ...config, productName: name, win: { ...config.win, executableName: config.productName }, directories: { ...config.directories, output },
    nsis: { ...config.nsis, shortcutName: name, artifactName: `${fileName}-Billing-Setup-\${version}.\${ext}` },
    extraResources: [{ from: path.resolve(details), to: "shop-details.json" }],
  },
});
