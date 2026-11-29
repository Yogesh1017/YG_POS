// Reports for a chosen period: stock movement statement, receipts and payments book, and sales summary.
// All of them read the existing records (stock movements, payments, invoices), so they cannot
// disagree with the documents themselves.
import { z } from "zod";
import { ANYONE, MANAGERS, define } from "./core";
import { zDate } from "./util";

const zRange = z.object({ from: zDate, to: zDate })
  .refine((r) => r.from <= r.to, "The start date is after the end date")
  .refine((r) => Date.parse(r.to) - Date.parse(r.from) <= 731 * 86400_000, "Choose a period of two years or less");

/** Each stock movement reason, and the name it has in the statement (the reason "opening" is "opening_stock", so it cannot be confused with the opening balance). */
export const STOCK_REASONS: { reason: string; key: string }[] = [
  { reason: "purchase", key: "purchase" },
  { reason: "opening", key: "opening_stock" },
  { reason: "purchase_cancel", key: "purchase_cancel" },
  { reason: "sale", key: "sale" },
  { reason: "sale_cancel", key: "sale_cancel" },
  { reason: "sale_return", key: "sale_return" },
  { reason: "adjustment", key: "adjustment" },
  { reason: "damaged", key: "damaged" },
  { reason: "melted", key: "melted" },
  { reason: "expired", key: "expired" },
];

/**
 * Stock movement statement for a period, per product, in base units.
 * Each row: opening + the movements in the period = closing. This is checked for every row; a mismatch is an error.
 */
define("stock.statement", MANAGERS, zRange, (ctx, a) => {
  const cols = STOCK_REASONS.map((r) => `coalesce(sum(case when m.reason = '${r.reason}' and m.moved_on >= ? and m.moved_on <= ? then m.qty_m end), 0) as "r_${r.key}"`).join(", ");
  const params = STOCK_REASONS.flatMap(() => [a.from, a.to]);
  const rows = ctx.db.all<Record<string, number | string>>(
    `select p.id, p.name, p.base_unit,
        coalesce(sum(case when m.moved_on < ? then m.qty_m end), 0) as open_q,
        ${cols},
        coalesce(sum(case when m.moved_on <= ? then m.qty_m end), 0) as close_q
     from products p left join stock_movements m on m.product_id = p.id
     group by p.id order by p.name collate nocase`,
    a.from, ...params, a.to);
  const lines = rows.map((r) => {
    const moves = Object.fromEntries(STOCK_REASONS.map((x) => [x.key, Number(r[`r_${x.key}`])])) as Record<string, number>;
    const movements = Object.values(moves).reduce((s, v) => s + v, 0);
    const opening = Number(r.open_q), closing = Number(r.close_q);
    if (opening + movements !== closing) throw new Error(`stock statement does not add up for ${r.name}`);
    return { id: Number(r.id), name: String(r.name), base_unit: String(r.base_unit), opening, closing, movements, ...moves };
  }).filter((l) => l.opening !== 0 || l.closing !== 0 || l.movements !== 0);
  const keys = ["opening", ...STOCK_REASONS.map((x) => x.key), "closing", "movements"];
  const totals = Object.fromEntries(keys.map((k) => [k, lines.reduce((s, l) => s + Number(l[k as keyof typeof l]), 0)]));
  return { from: a.from, to: a.to, lines, totals };
});

interface Flow { date: string; at: string; direction: "receipt" | "payment"; type: string; party: string | null; ref: string | null; method: string; amount: number; note: string | null }

/**
 * Receipts and payments for a period: money in and out, with the method used.
 * Money in: payments from customers (at billing, collected later) and refunds from suppliers.
 * Money out: refunds to customers, payments to suppliers (at purchase and later), and expenses.
 * Records only — no money moves through this software.
 */
define("cashbook.list", MANAGERS, zRange, (ctx, a) => {
  const rows = ctx.db.all<Flow>(`
    select p.paid_on as date, p.created_at as at,
      case when p.kind = 'refund' then 'payment' else 'receipt' end as direction,
      case p.kind when 'sale' then 'Paid on invoice' when 'collection' then 'Dues collected' else 'Refund to customer' end as type,
      c.name as party, s.invoice_no as ref, p.method, p.amount, p.reference as note
    from payments p left join customers c on c.id = p.customer_id left join sales s on s.id = p.sale_id
    where p.paid_on between ? and ?
    union all
    select sp.paid_on, sp.created_at,
      case when sp.kind = 'refund' then 'receipt' else 'payment' end,
      case sp.kind when 'purchase' then 'Paid on purchase' when 'payment' then 'Paid to supplier' else 'Refund from supplier' end,
      su.name, pu.bill_no, sp.method, sp.amount, sp.reference
    from supplier_payments sp join suppliers su on su.id = sp.supplier_id left join purchases pu on pu.id = sp.purchase_id
    where sp.paid_on between ? and ?
    union all
    select e.spent_on, e.created_at, 'payment', 'Expense', ec.name, null, e.method, e.amount, e.note
    from expenses e left join expense_categories ec on ec.id = e.category_id
    where e.spent_on between ? and ?
    order by date, at`, a.from, a.to, a.from, a.to, a.from, a.to);
  let balance = 0;
  const entries = rows.map((r) => {
    balance += r.direction === "receipt" ? r.amount : -r.amount;
    return { ...r, running: balance };
  });
  const sum = (dir: "receipt" | "payment", method?: string) =>
    rows.filter((r) => r.direction === dir && (!method || r.method === method)).reduce((s, r) => s + r.amount, 0);
  const methods = [...new Set(rows.map((r) => r.method))].sort();
  return {
    from: a.from, to: a.to, entries,
    receipts: sum("receipt"), payments: sum("payment"), net: sum("receipt") - sum("payment"),
    by_method: methods.map((m) => ({ method: m, receipts: sum("receipt", m), payments: sum("payment", m) })),
  };
});

/** Sales summary for a period. Cashiers see sales and amounts; cost and profit are for managers only. */
define("sales.summary", ANYONE, zRange, (ctx, a) => {
  const canSeeCost = ctx.user.role !== "cashier";
  const totals = ctx.db.get<Record<string, number>>(
    `select count(*) as invoices, coalesce(sum(grand_total), 0) as billed, coalesce(sum(taxable_total), 0) as taxable,
            coalesce(sum(tax_total), 0) as tax, coalesce(sum(discount_total), 0) as discount,
            coalesce(sum(paid_total), 0) as received, coalesce(sum(due_amount), 0) as outstanding,
            coalesce(sum(cost_total), 0) as cost
     from sales where status = 'completed' and sold_on between ? and ?`, a.from, a.to)!;
  const cancelled = ctx.db.get<{ n: number }>("select count(*) as n from sales where status = 'cancelled' and sold_on between ? and ?", a.from, a.to)!.n;
  const returns = ctx.db.get<{ total: number }>("select coalesce(sum(total), 0) as total from sale_returns where returned_on between ? and ?", a.from, a.to)!.total;
  const byDay = ctx.db.all(`select sold_on as day, count(*) as invoices, sum(grand_total) as billed, sum(paid_total) as received, sum(due_amount) as outstanding
                            from sales where status = 'completed' and sold_on between ? and ? group by sold_on order by sold_on`, a.from, a.to);
  const byProduct = ctx.db.all(`select i.product_id, i.name, p.base_unit, b.name as brand_name,
                                  sum(i.base_qty_m) as sold_base_m, sum(i.returned_base_m) as returned_base_m, sum(i.line_total) as billed,
                                  sum(i.cost_total) as cost
                                from sale_items i join sales s on s.id = i.sale_id join products p on p.id = i.product_id left join brands b on b.id = p.brand_id
                                where s.status = 'completed' and s.sold_on between ? and ? group by i.product_id order by billed desc`, a.from, a.to)
    .map((r) => ({ ...r, cost: canSeeCost ? (r as { cost: number }).cost : null }));
  const byCustomer = ctx.db.all(`select coalesce(c.name, 'Cash sales') as name, count(*) as invoices, sum(s.grand_total) as billed, sum(s.due_amount) as outstanding
                                 from sales s left join customers c on c.id = s.customer_id
                                 where s.status = 'completed' and s.sold_on between ? and ? group by s.customer_id order by billed desc`, a.from, a.to);
  return {
    from: a.from, to: a.to, can_see_cost: canSeeCost,
    totals: { ...totals, cost: canSeeCost ? totals.cost : null, cancelled, returns },
    by_day: byDay, by_product: byProduct, by_customer: byCustomer,
  };
});
