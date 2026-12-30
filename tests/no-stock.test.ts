import { describe, expect, it } from "vitest";
import { C4, Q, R, addStock, checkBooks, countStock, cup, customer, newShop, product, ref, supplier } from "./helpers";

// How the shop runs: no stock counts and no expiry dates. What is recorded stays, and nothing asks or warns.
describe("a shop that does not count stock", () => {
  const bill = (p: any, qty: number, price: number, over = {}) => ({ client_ref: ref(), items: [{ product_id: p.id, unit_id: p.units[0].id, qty_m: Q(qty), unit_price: price }], payments: [], ...over });

  it("is how every shop starts", () => expect(newShop().sql("select track_stock as v from settings")[0].v).toBe(0));

  it("adds a product from its name and price alone, and sells it without limit", () => {
    const shop = newShop(), c = customer(shop);
    const p = product(shop, { name: "Sample cup", tax_rate_bp: 500, price_includes_tax: true, base_price: R(20) });
    const s = shop.ok<any>(shop.cashier, "sales.create", bill(p, 500, R(20), { customer_id: c.id }));
    expect(s.grand_total).toBe(R(10000));
    expect(checkBooks(shop)).toEqual([]);
  });

  it("asks for the price at billing when the product has none", () => {
    const shop = newShop(), c = customer(shop);
    const p = product(shop, { name: "Sample cup", tax_rate_bp: 500, price_includes_tax: true });
    expect(shop.fail(shop.owner, "sales.create", bill(p, 1, 0, { customer_id: c.id })).message).toMatch(/no selling rate per pcs yet. Type the rate, or set it in Products\./);
    expect(shop.ok<any>(shop.owner, "sales.create", bill(p, 1, R(20), { customer_id: c.id, approved: ["price"] })).grand_total).toBe(R(20));
  });

  it("takes a supplier's bill without an expiry date, even for products that used to need one", () => {
    const shop = newShop(), p = cup(shop, { track_expiry: true }), s = supplier(shop);
    const buy = { client_ref: ref(), supplier_id: s.id, bill_date: "2026-11-16", items: [{ product_id: p.id, unit_id: p.carton, qty_m: Q(1), rate: R(900) }] };
    expect(shop.ok<any>(shop.owner, "purchases.create", buy).grand_total).toBe(R(1062));
    countStock(shop);
    expect(shop.fail(shop.owner, "purchases.create", { ...buy, client_ref: ref() }).message).toMatch(/enter the expiry date/);
  });

  it("cancels a supplier's bill after some of it was sold, and old batches, returns and cancelled bills still add up", () => {
    const shop = newShop(), p = cup(shop), s = supplier(shop), c = customer(shop);
    const first = shop.ok<any>(shop.owner, "sales.create", bill(p, 30, R(10), { customer_id: c.id }));            // sold before anything was bought
    const buy = shop.ok<any>(shop.owner, "purchases.create", { client_ref: ref(), supplier_id: s.id, bill_date: "2026-11-16", items: [{ product_id: p.id, unit_id: p.carton, qty_m: Q(1), rate: R(900) }] });
    const second = shop.ok<any>(shop.owner, "sales.create", bill(p, 50, R(10), { customer_id: c.id }));
    expect(shop.ok<any>(shop.owner, "purchases.cancel", { id: buy.id, reason: "Entered twice" }).status).toBe("cancelled");
    expect(shop.sql("select balance from suppliers")[0].balance).toBe(0);
    expect(checkBooks(shop)).toEqual([]);
    const items = second.items;
    shop.ok(shop.owner, "sales.return", { client_ref: ref(), sale_id: second.id, refund_method: "cash", items: [{ sale_item_id: items[0].id, base_qty_m: Q(20), disposition: "restock" }] });
    shop.ok(shop.owner, "sales.cancel", { id: first.id, reason: "Wrong customer" });
    expect(checkBooks(shop)).toEqual([]);
  });

  it("keeps the stock already on record, so that counting can be turned on again", () => {
    const shop = countStock(newShop()), p = cup(shop, { track_expiry: true, low_stock_m: Q(5) }), c = customer(shop);
    addStock(shop, p.id, 100, { expiry_date: "2027-03-01", cost4: C4(8), batch_no: "OLD" });
    shop.core.db.run("update settings set track_stock = 0");
    shop.ok(shop.owner, "sales.create", bill(p, 40, R(10), { customer_id: c.id }));
    const now = shop.ok<any[]>(shop.owner, "products.list")[0];
    shop.ok(shop.owner, "products.save", { ...now, name: "New name", base_price: R(11), units: now.units.filter((u: any) => !u.is_base) });
    countStock(shop);
    expect(shop.ok<any[]>(shop.owner, "products.list")[0]).toMatchObject({ on_hand_m: Q(60), track_expiry: 1, low_stock_m: Q(5) });
    expect(shop.ok<any[]>(shop.owner, "stock.batches", { product_id: p.id })).toMatchObject([{ batch_no: "OLD", expiry_date: "2027-03-01", qty_m: Q(60) }]);
  });

  it("says when sales have no cost on record, so sales are not read as profit", () => {
    const shop = newShop(), c = customer(shop);
    shop.ok(shop.owner, "sales.create", bill(product(shop, { name: "A", base_price: R(10) }), 1, R(10), { customer_id: c.id }));
    shop.ok(shop.owner, "sales.create", bill(cup(shop), 1, R(10), { customer_id: c.id }));
    expect(shop.ok<any>(shop.owner, "reports.summary", { from: "2026-11-01", to: "2026-11-30" }).uncosted).toBe(1);
  });
});
