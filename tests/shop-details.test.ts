import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createCore, readShopDetails, type Core, type ShopDetails } from "../desktop/core";

const DETAILS: ShopDetails = { business_name: "Sample Agency", phone: "9000000000,9000000001", address: "1 Sample Road", city: "Pune", state_code: "27", gstin: "27AAPFU0939F1ZV", invoice_terms: "No returns", bill_tagline: "SAMPLE BRANDS", bill_address: "SAMPLE ROAD, PUNE", invoice_prefix: "" };
const folder = () => mkdtempSync(path.join(tmpdir(), "ygpos-details-"));
const ok = (core: Core, method: string, args: object = {}, token: string | null = null): any => { const r = core.call(method, args, token); if (!r.ok) throw new Error(r.error.message); return r.data; };
const owner = { username: "owner", display_name: "Owner", password: "owner-pass" };

describe("details that come with a shop's installer", () => {
  it("fill the first-run form, and cannot be read without signing in after that", () => {
    const core = createCore({ dataDir: folder(), shopDetails: DETAILS });
    expect(ok(core, "setup.defaults")).toEqual(DETAILS);
    const { token } = ok(core, "setup.create", { ...owner, business: { ...DETAILS, bill_tagline: undefined, bill_address: undefined, gst_registered: true } });
    expect(ok(core, "setup.defaults")).toBeNull();
    expect(ok(core, "config.get", {}, token)).toMatchObject({ bill_tagline: "SAMPLE BRANDS", bill_address: "SAMPLE ROAD, PUNE" });
    core.close();
  });
  it("fill only what a shop already set up has left empty, once, and leave GST, name and numbering alone", () => {
    const dataDir = folder();
    let core = createCore({ dataDir });
    expect(ok(core, "setup.defaults")).toBeNull();
    ok(core, "setup.create", { ...owner, business: { business_name: "Typed name", phone: "9111111111", state_code: "29", gst_registered: false, invoice_prefix: "AB" } });
    core.close();
    core = createCore({ dataDir, shopDetails: DETAILS });
    let token = ok(core, "auth.login", owner).token;
    expect(ok(core, "settings.get", {}, token)).toMatchObject({ business_name: "Typed name", phone: "9111111111", address: "1 Sample Road", city: "Pune", state_code: "29", gst_registered: 0, gstin: null, invoice_prefix: "AB", invoice_terms: "No returns" });
    ok(core, "config.set", { key: "bill_tagline", value: "" }, token);
    core.close();
    core = createCore({ dataDir, shopDetails: DETAILS });
    token = ok(core, "auth.login", owner).token;
    expect(ok(core, "config.get", {}, token).bill_tagline).toBe("");      // emptied on purpose: it stays empty
    core.close();
  });
  it("a missing, damaged or odd file changes nothing", () => {
    const file = path.join(folder(), "shop-details.json");
    expect(readShopDetails(file)).toBeUndefined();
    writeFileSync(file, "{ not json");
    expect(readShopDetails(file)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ business_name: 5, phone: "  9000000000 ", password: "x", address: "a".repeat(9999) }));
    expect(JSON.parse(JSON.stringify(readShopDetails(file)))).toEqual({ phone: "9000000000" });
  });
});
