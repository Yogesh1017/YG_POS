import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readProducts } from "../src/lib/product-import";
import { readCsv, readSheet } from "../src/lib/sheet";
import { Q, R, cup, newShop, ref } from "./helpers";

const bytes = (b: Buffer): ArrayBuffer => new Uint8Array(b).buffer;
const fixture = () => readFileSync(path.join(import.meta.dirname, "fixtures/products.xlsx"));
const OPTS = { gst: true, includesTax: true };
const csv = (text: string) => readProducts(readCsv(text), OPTS);
const one = (text: string) => csv(text).lines[0];

describe("reading a product sheet", () => {
  it("reads an Excel file: skips hidden sheets and titles, keeps MRP and selling price apart, points at rows as Excel numbers them", async () => {
    const { lines, ignored } = readProducts(await readSheet(bytes(fixture())), OPTS);
    expect(ignored).toEqual(["Pieces per box", "Check"]);
    expect(lines.map((l) => [l.row, l.label, !!l.product])).toEqual([[4, "Frosty Vanilla 50 ml", true], [5, "Frosty Vanilla 80 ml", true], [6, "frosty VANILLA 50ml", true],
      [7, "Snow & Co Choco <Chip> Sundae", true], [8, "Frosty Mango Bar 60 ml", true], [9, "Frosty Kulfi 60 ml", false], [11, "Frosty Cone 120 ml", false]]);
    expect(lines[0].product).toMatchObject({ hsn_code: "2105", mrp: R(10), base_price: R(9.5), tax_rate_bp: 500, gst_pending: false, units: [], track_expiry: false });
    expect(lines[1].product).toMatchObject({ mrp: R(20), base_price: 0 });
    expect(lines[3].product).toMatchObject({ mrp: R(60.5), base_price: R(55.25), hsn_code: "21050000", tax_rate_bp: 500, gst_pending: false });   // no code or GST in the sheet: ice cream at 5%
    expect(lines[5].error).toMatch(/GST reads as 0.05%. Type 5/);
    expect(lines[6].error).toMatch(/HSN code "21" should be 4 to 8 digits/);
    expect(lines[6].error).toMatch(/MRP "abc" is not an amount/);
  });
  it("reads CSV with quotes, semicolons, a byte-order mark and Windows line endings", () => {
    expect(readCsv('\uFEFFName;Note\r\n"Big ""Cup""; 1 L";x\r\n')).toEqual([["Name", "Note"], ['Big "Cup"; 1 L', "x"]]);
    expect(one("Item Name,Brand,Rate,GST\nCup,Frosty,\"1,050.50\",18%").product).toMatchObject({ name: "Cup", base_price: R(1050.5), tax_rate_bp: 1800 });
    expect(one("Product name,Pack size,Pieces in box,Box price\nCup,100 ml,10,95").product!.units).toEqual([{ name: "Box", factor_m: Q(10), sale_price: R(95) }]);
    expect(one("Product name,Brand,Box price\nCup,Frosty,95").error).toMatch(/how many pieces are in one box/);
    expect(one("Product name,Brand,GST %\nCup,Frosty,five").error).toMatch(/GST "five"/);
  });
  it("explains files it cannot use, and never hangs or grows without limit on a bad one", async () => {
    expect(() => csv("a,b\n1,2")).toThrow(/No headings/);
    expect(() => csv("Brand,Product name\n,")).toThrow(/no products/);
    await expect(readSheet(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]).buffer)).rejects.toThrow(/old .xls file/);
    await expect(readSheet(new ArrayBuffer(6 * 1024 * 1024))).rejects.toThrow(/5 MB/);
    const good = fixture();
    await expect(readSheet(bytes(good.subarray(0, 900)))).rejects.toThrow(/could not be read/);
    const broken = Buffer.from(good); broken.fill(0x55, 200, 2500);
    await expect(readSheet(bytes(broken))).rejects.toThrow();
    // a small file that unpacks to far more than a product list
    const { deflateRawSync } = await import("node:zlib");
    const name = Buffer.from("xl/workbook.xml"), data = deflateRawSync(Buffer.alloc(60 * 1024 * 1024, 32));
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + name.length + data.length, 16);
    await expect(readSheet(bytes(Buffer.concat([local, name, data, central, name, end])))).rejects.toThrow(/too large to be a product list/);
  });
});

describe("adding many products at once", () => {
  const rows = (text: string) => csv(text).lines.map((l) => l.product);
  const LIST = "Brand,Product name,Pack size,HSN code,MRP,Selling price,GST %\nFrosty,Vanilla,50 ml,2105,10,9,5\nFrosty,Vanilla,80 ml,2105,20,,5\nSnow,Kulfi,60 ml,0403,25,30,\n";

  it("the check saves nothing; adding goes through the normal product rules, without stock or cost", () => {
    const shop = newShop();
    const r = shop.ok<any>(shop.manager, "products.import", { rows: rows(LIST), dry_run: true });
    expect(r.saved).toBe(0);
    expect(r.results.map((x: any) => [x.status, x.warnings])).toEqual([["ok", []], ["ok", ["No selling price yet"]], ["ok", ["The selling price is above the MRP", "No GST rate yet"]]]);
    for (const t of ["products", "brands", "product_units", "audit_log where action like 'product%'"]) expect(shop.sql(`select count(*) as n from ${t}`)[0].n).toBe(0);
    expect(shop.ok<any>(shop.manager, "products.import", { rows: rows(LIST).map((x) => ({ ...x, cost4: 999, opening: { qty_m: Q(50) } })), dry_run: false }).saved).toBe(3);
    const list = shop.ok<any[]>(shop.owner, "products.list");
    expect(list.map((p) => [p.brand_name, p.name, p.pack_size, p.mrp, p.on_hand_m, p.cost4])).toEqual([["Snow", "Kulfi", "60 ml", R(25), 0, 0], ["Frosty", "Vanilla", "50 ml", R(10), 0, 0], ["Frosty", "Vanilla", "80 ml", R(20), 0, 0]]);
    expect(shop.sql("select count(*) as n from brands")[0].n).toBe(2);
    expect(shop.sql("select details from audit_log where action = 'product.import'")[0].details).toBe('{"count":3}');
  });
  it("finds duplicates in the list and in the shop whatever the case and spacing, but keeps other pack sizes", () => {
    const shop = newShop();
    cup(shop);                                                      // Vanilla Cup 100 ml, no brand
    const check = (text: string) => shop.ok<any>(shop.owner, "products.import", { rows: rows(text), dry_run: true }).results;
    expect(check("Product name,Pack size,Rate,GST\nVANILLA  cup,100ML,5,5\nVanilla Cup,1.5 l,5,5\nVanilla Cup,15 l,5,5\nvanilla cup,1.5L,5,5").map((x: any) => [x.status, x.message]))
      .toEqual([["duplicate", "This is already in your products"], ["ok", null], ["ok", null], ["duplicate", "This is the same as row 2 of this list"]]);
    expect(check("Brand,Product name,Pack size,Rate,GST\nFrosty,Vanilla Cup,100 ml,5,5")[0]).toMatchObject({ status: "ok", warnings: ["The same name and pack size is already in your products without a brand"] });
  });
  it("adds all or nothing, and only for an owner or manager", () => {
    const shop = newShop();
    const list = rows("Product name,Pack size,SKU,Rate,GST\nA,1,X1,5,5\nB,1,x1,5,5");
    expect(shop.ok<any>(shop.owner, "products.import", { rows: list, dry_run: true }).results[1]).toMatchObject({ status: "error", message: "Another product already uses this SKU." });
    expect(shop.fail(shop.owner, "products.import", { rows: list, dry_run: false }).message).toMatch(/Nothing was added. Product 2/);
    expect(shop.sql("select count(*) as n from products")[0].n).toBe(0);
    for (const dry_run of [true, false]) expect(shop.fail(shop.cashier, "products.import", { rows: list, dry_run }).code).toBe("forbidden");
    expect(shop.fail(null, "products.import", { rows: list, dry_run: false }).code).toBe("auth");
    expect(shop.fail(shop.owner, "products.import", { rows: Array(1001).fill(list[0]), dry_run: true }).message).toMatch(/1,000/);
    expect(shop.ok<any>(shop.owner, "products.import", { rows: [null, 5, { name: "x'); drop table products; --" }], dry_run: true }).results.every((x: any) => x.status === "error")).toBe(true);
  });
  it("a product without a rate or GST cannot be billed by accident", () => {
    const shop = newShop();
    shop.ok(shop.owner, "products.import", { rows: rows(LIST), dry_run: false });
    const p = (n: string, s: string) => shop.ok<any[]>(shop.owner, "products.list").find((x) => x.name === n && x.pack_size === s);
    const bill = (x: any, price: number, over = {}) => ({ client_ref: ref(), items: [{ product_id: x.id, unit_id: x.units[0].id, qty_m: Q(1), unit_price: price }], payments: price ? [{ method: "cash", amount: price }] : [], ...over });
    const v80 = p("Vanilla", "80 ml"), kulfi = p("Kulfi", "60 ml");
    expect(shop.fail(shop.owner, "sales.create", bill(v80, 0)).message).toMatch(/Vanilla has no selling rate per pcs yet/);
    expect(shop.fail(shop.owner, "sales.create", bill(kulfi, R(30))).message).toMatch(/Kulfi has no GST rate yet/);
    expect(shop.fail(shop.cashier, "sales.create", bill(v80, R(18))).code).toBe("needs_approval");
    expect(shop.ok<any>(shop.owner, "sales.create", bill(v80, R(18), { approved: ["price"] })).grand_total).toBe(R(18));
    // once the GST rate is set in the product form, it bills
    const { units: [base], ...rest } = kulfi;
    shop.ok(shop.owner, "products.save", { ...rest, gst_pending: false, tax_rate_bp: 500, base_price: base.sale_price, units: [] });
    expect(shop.ok<any>(shop.cashier, "sales.create", bill(kulfi, R(30))).tax_total ?? 1).toBeTruthy();
  });
});
