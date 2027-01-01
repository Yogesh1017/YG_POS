import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createCore, shopName, type Core } from "../desktop/core";
import { APP_NAME, appName, screenName } from "../src/lib/name";

const ok = (core: Core, method: string, args: object = {}, token: string | null = null): any => { const r = core.call(method, args, token); if (!r.ok) throw new Error(r.error.message); return r.data; };

describe("the name on screen", () => {
  it("is the shop's own, with a name in capitals made easier to read", () => {
    expect(screenName("SAMPLE ICE SHOP")).toBe("Sample Ice Shop");
    expect(screenName("S.K.TRADERS (PUNE)")).toBe("S.K.Traders (Pune)");
    expect(screenName("McKay & Sons")).toBe("McKay & Sons");
    for (const none of ["", "  ", null, undefined]) expect(appName(none)).toBe(APP_NAME);
  });
  it("comes from the shop's installer until set-up, then only from the settings; nothing else is public", () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "ygpos-name-"));
    let core = createCore({ dataDir, shopDetails: { business_name: "SAMPLE ICE SHOP", phone: "9000000000" } });
    expect(ok(core, "app.status")).toEqual({ setup_complete: false, business_name: "SAMPLE ICE SHOP", user: null });
    ok(core, "setup.create", { username: "owner", display_name: "Owner", password: "owner-pass", business: { business_name: "Typed Name", gst_registered: false } });
    core.close();
    core = createCore({ dataDir, shopDetails: { business_name: "SAMPLE ICE SHOP" } });
    expect(ok(core, "app.status")).toEqual({ setup_complete: true, business_name: "Typed Name", user: null });
    expect(shopName(core)).toBe("Typed Name");
    core.close();
  });
  it("is the plain app name when neither is there", () => {
    const core = createCore({ dataDir: mkdtempSync(path.join(tmpdir(), "ygpos-name-")) });
    expect(appName(shopName(core))).toBe(APP_NAME);
    core.close();
  });
});
