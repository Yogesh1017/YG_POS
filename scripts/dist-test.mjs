// Builds the installer of the test copy: another app id, name, shortcut and data folder, so installing
// it never replaces the real app or opens its data. It is not published anywhere.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Arch, build, Platform } from "electron-builder";

const env = { ...process.env, YGPOS_BUILD: "test", NEXT_PUBLIC_YGPOS_TEST: "1" };
const r = spawnSync("npm", ["run", "build"], { stdio: "inherit", env, shell: process.platform === "win32" });
if (r.status !== 0) process.exit(r.status ?? 1);
const config = JSON.parse(readFileSync("package.json", "utf8")).build;
await build({
  targets: Platform.WINDOWS.createTarget("nsis", Arch.x64), publish: "never",
  config: {
    ...config, appId: "in.ygpos.desktop.test", productName: "YG POS TEST", extraMetadata: { name: "yg-pos-test", productName: "YG POS TEST" },
    directories: { ...config.directories, output: "release-test" }, nsis: { ...config.nsis, shortcutName: "YG POS TEST", artifactName: "YG-POS-TEST-Setup-${version}.${ext}" },
  },
});
