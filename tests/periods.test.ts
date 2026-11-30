import { describe, expect, it } from "vitest";
import { C4, Q, R, addStock, checkBooks, cup, customer, newShop, ref, supplier } from "./helpers";

const line = (p: any, unit: number, qty: number, price: number) => ({ product_id: p.id, unit_id: unit, qty_m: Q(qty), unit_price: R(price) });

/** A month of trading on known dates, so every figure can be worked out by hand. */
function month() {
  const shop = newShop(undefined, "2026-11-01T09:00:00");
  const p = cup(shop, { cost4: C4(7) });
  const s = supplier(shop);
  const c = customer(shop, { name: "Sharma Kirana" });
  addStock(shop, p.id, 600);                                                     // 1 Nov: opening 600 pcs
  shop.setDate("2026-11-05T11:00:00");
  const sale1 = shop.ok<any>(shop.cashier, "sales.create", { client_ref: ref(), items: [line(p, p.pcs, 120, 10)], payments: [{ method: "cash", amount: R(1416) }] }); // 120 pcs, 1,416 incl. 18%
  shop.setDate("2026-11-10T16:00:00");
  shop.ok(shop.manager, "stock.adjust", { product_id: p.id, mode: "remove", qty_m: Q(10), reason: "melted", note: "Freezer tripped" });
  shop.setDate("2026-11-12T10:00:00");
  shop.ok(shop.manager, "purchases.create", { client_ref: ref(), supplier_id: s.id, bill_date: "2026-11-12", items: [{ product_id: p.id, unit_id: p.carton, qty_m: Q(5), rate: R(900) }] }); // +600 pcs, unpaid
  shop.ok(shop.manager, "suppliers.pay", { client_ref: ref(), supplier_id: s.id, amount: R(300), method: "bank" });
  shop.setDate("2026-11-13T12:00:00");
  shop.ok(shop.manager, "expenses.save", { amount: R(200), method: "cash", spent_on: "2026-11-13", note: "Power" });
  shop.setDate("2026-11-20T11:00:00");
  shop.ok(shop.cashier, "sales.create", { client_ref: ref(), customer_id: c.id, items: [line(p, p.pcs, 60, 10)], payments: [] });   // 60 pcs on credit, 708 incl. GST
  shop.ok(shop.cashier, "customers.collect", { client_ref: ref(), customer_id: c.id, amount: R(500), method: "upi", reference: "UTR9" });
  return { shop, p, s, c, sale1 };
}

describe("stock statement for a period", () => {
  it("opening + movements in the period = closing, per product and in every reason", () => {
    const { shop, p } = month();
    const st = shop.ok<any>(shop.owner, "stock.statement", { from: "2026-11-05", to: "2026-11-15" });
    const row = st.lines.find((l: any) => l.id === p.id);
    expect(row).toMatchObject({ opening: 600000, sale: -120000, melted: -10000, purchase: 600000, closing: 1070000 });
    expect(row.opening + row.sale + row.melted + row.purchase).toBe(row.closing);
    expect(checkBooks(shop)).toEqual([]);
  });
  it("a period that starts later opens with what was on hand at that moment", () => {
    const { shop, p } = month();
    const st = shop.ok<any>(shop.owner, "stock.statement", { from: "2026-11-13", to: "2026-11-30" });
    const row = st.lines.find((l: any) => l.id === p.id);
    expect(row.opening).toBe(1070000);                 // after the melt and purchase
    expect(row.sale).toBe(-60000);
    expect(row.closing).toBe(1010000);
  });
  it("is limited to managers and refuses a reversed range", () => {
    const { shop } = month();
    expect(shop.fail(shop.cashier, "stock.statement", { from: "2026-11-01", to: "2026-11-30" }).code).toBe("forbidden");
    expect(shop.fail(shop.owner, "stock.statement", { from: "2026-11-30", to: "2026-11-01" }).message).toMatch(/start date is after/);
  });
});

describe("receipts and payments", () => {
  it("money in and money out for the period, with the method and a running balance", () => {
    const { shop } = month();
    const cb = shop.ok<any>(shop.owner, "cashbook.list", { from: "2026-11-01", to: "2026-11-30" });
    expect(cb.receipts).toBe(R(1416) + R(500));                  // invoice paid in cash + dues collected by UPI
    expect(cb.payments).toBe(R(300) + R(200));                   // supplier paid + expense
    expect(cb.net).toBe(R(1416 + 500 - 300 - 200));
    expect(cb.by_method).toEqual(expect.arrayContaining([
      { method: "cash", receipts: R(1416), payments: R(200) },
      { method: "upi", receipts: R(500), payments: 0 },
      { method: "bank", receipts: 0, payments: R(300) },
    ]));
    expect(cb.entries.map((e: any) => e.type)).toEqual(["Paid on invoice", "Paid to supplier", "Expense", "Dues collected"]);
    expect(cb.entries.at(-1).running).toBe(cb.net);
  });
  it("includes refunds on cancelled invoices as money out, and supplier refunds as money in", () => {
    const { shop, sale1 } = month();
    shop.ok(shop.manager, "sales.cancel", { id: sale1.id, reason: "Wrong order" });
    const cb = shop.ok<any>(shop.owner, "cashbook.list", { from: "2026-11-01", to: "2026-11-30" });
    expect(cb.entries.some((e: any) => e.type === "Refund to customer" && e.direction === "payment" && e.amount === R(1416))).toBe(true);
    expect(cb.payments).toBe(R(300) + R(200) + R(1416));
  });
  it("is for managers only", () => {
    const { shop } = month();
    expect(shop.fail(shop.cashier, "cashbook.list", { from: "2026-11-01", to: "2026-11-30" }).code).toBe("forbidden");
  });
});

describe("sales summary", () => {
  it("totals agree with the invoices, by day, by product and by customer", () => {
    const { shop } = month();
    const s = shop.ok<any>(shop.cashier, "sales.summary", { from: "2026-11-01", to: "2026-11-30" });
    // 708 on credit, of which 500 was collected later, so 208 is still owed
    expect(s.totals).toMatchObject({ invoices: 2, billed: R(1416 + 708), received: R(1416 + 500), outstanding: R(208) });
    expect(s.by_day.map((d: any) => [d.day, d.invoices])).toEqual([["2026-11-05", 1], ["2026-11-20", 1]]);
    expect(s.by_product[0]).toMatchObject({ name: "Vanilla Cup 100 ml", sold_base_m: 180000 });
    expect(s.by_customer.map((c: any) => [c.name, c.billed])).toEqual([["Cash sales", R(1416)], ["Sharma Kirana", R(708)]]);
  });
  it("cashiers see sales but not cost", () => {
    const { shop } = month();
    const s = shop.ok<any>(shop.cashier, "sales.summary", { from: "2026-11-01", to: "2026-11-30" });
    expect(s.can_see_cost).toBe(false);
    expect(s.totals.cost).toBeNull();
    expect(s.by_product[0].cost).toBeNull();
    const m = shop.ok<any>(shop.owner, "sales.summary", { from: "2026-11-01", to: "2026-11-30" });
    expect(m.totals.cost).toBeGreaterThan(0);
  });
});
