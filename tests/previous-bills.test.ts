import { describe, expect, it } from "vitest";
import { Q, R, addStock, checkBooks, cup, customer, newShop, ref, stockOf } from "./helpers";

const line = (p: any, unit: number, qty: number, price: number) => ({ product_id: p.id, unit_id: unit, qty_m: Q(qty), unit_price: R(price) });

describe("previous pending bills", () => {
  it("add to the customer's balance and ledger without touching stock or GST", () => {
    const shop = newShop();
    const p = cup(shop);
    addStock(shop, p.id, 600);
    const c = customer(shop);
    const b = shop.ok<any>(shop.manager, "previousBills.add", { client_ref: ref(), customer_id: c.id, bill_no: "142", bill_date: "2026-09-12", amount: R(4500), note: "Paper bill book 3" });
    expect(b).toMatchObject({ bill_no: "142", amount: R(4500), due: R(4500) });
    expect(shop.sql("select balance from customers where id = ?", c.id)[0].balance).toBe(R(4500));
    expect(stockOf(shop, p.id)).toBe(600);
    expect(shop.sql("select count(*) as n from sales")[0].n).toBe(0);
    const gst = shop.ok<any>(shop.owner, "reports.gst", { from: "2026-01-01", to: "2026-12-31" });
    expect(gst.by_rate).toEqual([]);
    const ledger = shop.ok<any>(shop.owner, "customers.ledger", { customer_id: c.id });
    expect(ledger.entries[0]).toMatchObject({ date: "2026-09-12", type: "Previous bill", ref: "142", debit: R(4500) });
    expect(checkBooks(shop)).toEqual([]);
  });

  it("are settled oldest first, together with invoices, and a paid bill cannot be removed", () => {
    const shop = newShop();
    const p = cup(shop);
    addStock(shop, p.id, 600);
    const c = customer(shop);
    shop.ok(shop.manager, "previousBills.add", { client_ref: ref(), customer_id: c.id, bill_no: "150", bill_date: "2026-10-05", amount: R(1000) });
    const old = shop.ok<any>(shop.manager, "previousBills.add", { client_ref: ref(), customer_id: c.id, bill_no: "142", bill_date: "2026-09-12", amount: R(2000) });
    const inv = shop.ok<any>(shop.cashier, "sales.create", { client_ref: ref(), customer_id: c.id, items: [line(p, p.carton, 1, 1080)], payments: [] }); // 1,274 on 16 Nov
    shop.ok(shop.cashier, "customers.collect", { client_ref: ref(), customer_id: c.id, amount: R(2500), method: "cash" });
    expect(shop.sql("select bill_no, due from previous_bills order by bill_date")).toEqual([{ bill_no: "142", due: 0 }, { bill_no: "150", due: R(500) }]);
    expect(shop.sql("select due_amount from sales where id = ?", inv.id)[0].due_amount).toBe(R(1274));
    expect(shop.fail(shop.manager, "previousBills.delete", { id: old.id }).message).toMatch(/payment has already been recorded/);
    const ledger = shop.ok<any>(shop.owner, "customers.ledger", { customer_id: c.id });
    expect(ledger.entries.filter((e: any) => e.type === "Payment received").map((e: any) => e.ref.split(" · ")[0])).toEqual(["142", "150"]);
    expect(ledger.closing).toBe(R(500 + 1274));
    expect(checkBooks(shop)).toEqual([]);
  });

  it("are checked, are for owner/manager, and an unpaid one can be removed", () => {
    const shop = newShop();
    const c = customer(shop);
    const add = (over: object) => ({ client_ref: ref(), customer_id: c.id, bill_no: "9", bill_date: "2026-10-01", amount: R(100), ...over });
    expect(shop.fail(shop.cashier, "previousBills.add", add({})).code).toBe("forbidden");
    expect(shop.fail(shop.manager, "previousBills.add", add({ bill_date: "2027-01-01" })).message).toMatch(/future/);
    expect(shop.fail(shop.manager, "previousBills.add", add({ amount: 0 })).message).toMatch(/amount/);
    const first = add({});
    const b = shop.ok<any>(shop.manager, "previousBills.add", first);
    expect(shop.ok<any>(shop.manager, "previousBills.add", first).id).toBe(b.id);            // double click: one bill
    expect(shop.fail(shop.manager, "previousBills.add", add({})).message).toMatch(/already entered/);
    expect(shop.fail(shop.manager, "customers.delete", { id: c.id }).code).toBe("conflict");   // a customer with a bill on record stays
    shop.ok(shop.manager, "previousBills.delete", { id: b.id });
    expect(shop.sql("select balance from customers")[0].balance).toBe(0);
    shop.ok(shop.manager, "customers.delete", { id: c.id });                                     // nothing left referring to them
  });
});

describe("invoice with an earlier date", () => {
  it("is dated, numbered, paid and deducted on that date; the entry is audited", () => {
    const shop = newShop(undefined, "2026-11-16T10:00:00");
    const p = cup(shop);
    addStock(shop, p.id, 600);
    const s = shop.ok<any>(shop.manager, "sales.create", { client_ref: ref(), sold_on: "2026-11-10", items: [line(p, p.box, 2, 95)], payments: [{ method: "cash", amount: R(224) }] });
    expect(s).toMatchObject({ sold_on: "2026-11-10", invoice_no: "INV/26-27/1" });
    expect(shop.sql("select paid_on from payments")[0].paid_on).toBe("2026-11-10");
    expect(shop.sql("select moved_on from stock_movements where reason = 'sale'")[0].moved_on).toBe("2026-11-10");
    expect(shop.sql("select details from audit_log where action = 'sale.backdated'")[0].details).toMatch(/"sold_on":"2026-11-10"/);
    const st = shop.ok<any>(shop.owner, "stock.statement", { from: "2026-11-10", to: "2026-11-10" });
    expect(st.lines[0].sale).toBe(-20000);
  });
  it("in a previous financial year uses that year's number series", () => {
    const shop = newShop(undefined, "2027-04-05T10:00:00");
    const p = cup(shop);
    addStock(shop, p.id, 600);
    const now = shop.ok<any>(shop.manager, "sales.create", { client_ref: ref(), items: [line(p, p.pcs, 1, 10)], payments: [{ method: "cash", amount: R(12) }] });
    const late = shop.ok<any>(shop.manager, "sales.create", { client_ref: ref(), sold_on: "2027-03-28", items: [line(p, p.pcs, 1, 10)], payments: [{ method: "cash", amount: R(12) }] });
    expect([now.invoice_no, late.invoice_no]).toEqual(["INV/27-28/1", "INV/26-27/1"]);
  });
  it("is refused for cashiers, in the future, or more than two years back", () => {
    const shop = newShop();
    const p = cup(shop);
    addStock(shop, p.id, 600);
    const sale = (by: string, sold_on: string) => shop.fail(by, "sales.create", { client_ref: ref(), sold_on, items: [line(p, p.pcs, 1, 10)], payments: [{ method: "cash", amount: R(12) }] });
    expect(sale(shop.cashier, "2026-11-10").message).toMatch(/Only an owner or manager/);
    expect(sale(shop.manager, "2026-11-17").message).toMatch(/future/);
    expect(sale(shop.manager, "2024-01-01").message).toMatch(/two years/);
    // a cashier billing today is unaffected
    expect(shop.ok<any>(shop.cashier, "sales.create", { client_ref: ref(), sold_on: "2026-11-16", items: [line(p, p.pcs, 1, 10)], payments: [{ method: "cash", amount: R(12) }] }).sold_on).toBe("2026-11-16");
  });
});

describe("upgrading an existing 1.1.0 database", () => {
  it("keeps all data, adds previous bills, and takes a backup first", async () => {
    const { MIGRATIONS } = await import("../desktop/core/migrations");
    const { createCore } = await import("../desktop/core");
    const { readdirSync } = await import("node:fs");
    const path = await import("node:path");
    const v2 = MIGRATIONS.splice(1);                           // pretend this is version 1.1.0
    let shop;
    try {
      shop = newShop();
      // written straight into the old tables: today's product form saves columns 1.1.0 did not have
      const db = shop.core.db;
      const id = db.run("insert into products (name, hsn_code, tax_rate_bp, base_unit, cost4, created_at, updated_at) values ('Vanilla Cup', '2105', 1800, 'pcs', 70000, '2026-11-01', '2026-11-01')").id;
      db.run("insert into product_units (product_id, name, factor_m, sale_price, is_base) values (?, 'pcs', 1000, 1000, 1)", id);
      const carton = db.run("insert into product_units (product_id, name, factor_m, sale_price) values (?, 'Carton', 120000, 108000)", id).id;
      addStock(shop, id, 600);
      const columns = [["sale_items", "mrp integer"], ["customers", "pan text"], ["sales", "customer_pan text"]];
      for (const [t, c] of columns) db.exec(`alter table ${t} add column ${c}`);                       // only so today's code can write the bill…
      const c = customer(shop);
      shop.ok(shop.cashier, "sales.create", { client_ref: ref(), customer_id: c.id, items: [line({ id }, carton, 1, 1080)], payments: [] });
      for (const [t, c] of columns) db.exec(`alter table ${t} drop column ${c.split(" ")[0]}`);         // …the 1.1.0 file did not have them
      expect(shop.core.db.version).toBe(1);
      shop.core.close();
    } finally {
      MIGRATIONS.push(...v2);                                  // now install 1.2.0
    }
    const core = createCore({ dataDir: shop.dir, clock: () => new Date("2026-11-16T12:00:00") });
    expect(core.db.version).toBe(MIGRATIONS.length);
    expect(readdirSync(path.join(shop.dir, "backups")).some((f) => f.includes("pre-upgrade"))).toBe(true);
    expect(core.db.get<any>("select count(*) as n from sales")!.n).toBe(1);
    expect(core.db.get<any>("select balance from customers")!.balance).toBe(R(1274));
    expect(core.db.get<any>("select tax_rate_bp, gst_pending, mrp from products")).toEqual({ tax_rate_bp: 1800, gst_pending: 0, mrp: null }); // products already in the shop stay billable
    const token = (core.call("auth.login", { username: "yogesh", password: "owner-pass" }, null) as any).data.token;
    const r = core.call("previousBills.add", { client_ref: ref(), customer_id: 1, bill_no: "77", bill_date: "2026-08-01", amount: R(300) }, token);
    expect(r.ok).toBe(true);
    expect(core.db.get<any>("select balance from customers")!.balance).toBe(R(1574));
    core.close();
  });
});
