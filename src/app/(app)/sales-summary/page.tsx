"use client";
import { Download, ReceiptText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Page } from "@/components/app-shell";
import { PeriodPicker, presets, type Period } from "@/components/period-picker";
import { Button, Card, EmptyState, ErrorNote, PageHeader, Spinner, td, th } from "@/components/ui";
import { downloadCsv, formatDate, useApi } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { useShop } from "@/lib/session";
import { formatQtyM } from "@/lib/units";

interface Summary {
  from: string; to: string; can_see_cost: boolean;
  totals: { invoices: number; billed: number; taxable: number; tax: number; discount: number; received: number; outstanding: number; cost: number | null; cancelled: number; returns: number };
  by_day: { day: string; invoices: number; billed: number; received: number; outstanding: number }[];
  by_product: { product_id: number; name: string; brand_name: string | null; base_unit: string; sold_base_m: number; returned_base_m: number; billed: number; cost: number | null }[];
  by_customer: { name: string; invoices: number; billed: number; outstanding: number }[];
}

/** Sales for a period: totals, day by day, product by product and customer by customer. Invoices themselves are under Invoices. */
export default function SalesSummaryPage() {
  const { gst } = useShop();
  const [period, setPeriod] = useState<Period>(presets()[2]);
  const s = useApi<Summary>("sales.summary", period);
  const d = s.data;
  const exportCsv = () => {
    if (!d) return;
    downloadCsv(`sales_${d.from}_to_${d.to}.csv`, [
      ["Sales", `${d.from} to ${d.to}`], [],
      ["Invoices", d.totals.invoices], ["Billed", d.totals.billed / 100], ["Taxable value", d.totals.taxable / 100], ["GST", d.totals.tax / 100],
      ["Discounts", d.totals.discount / 100], ["Received", d.totals.received / 100], ["Still owed", d.totals.outstanding / 100],
      ...(d.can_see_cost && d.totals.cost !== null ? [["Cost of goods", d.totals.cost / 100], ["Gross profit", (d.totals.taxable - d.totals.cost) / 100]] : []),
      [], ["Date", "Invoices", "Billed", "Received", "Still owed"], ...d.by_day.map((x) => [x.day, x.invoices, x.billed / 100, x.received / 100, x.outstanding / 100]),
      [], ["Product", "Sold", "Returned", "Billed"], ...d.by_product.map((x) => [x.name, formatQtyM(x.sold_base_m) + " " + x.base_unit, formatQtyM(x.returned_base_m), x.billed / 100]),
      [], ["Customer", "Invoices", "Billed", "Still owed"], ...d.by_customer.map((x) => [x.name, x.invoices, x.billed / 100, x.outstanding / 100]),
    ]);
  };
  return (
    <Page>
      <PageHeader title="Sales" description="How much was sold in a period, and to whom. To find or print a particular invoice, use Invoices." actions={
        <><Link href="/sales/"><Button><ReceiptText className="size-4" /> Invoices</Button></Link><Button onClick={exportCsv} disabled={!d}><Download className="size-4" /> Export CSV</Button></>
      } />
      <PeriodPicker value={period} onChange={setPeriod} />
      {s.error ? <ErrorNote onRetry={s.reload}>{s.error}</ErrorNote> : !d ? <Spinner /> : d.totals.invoices === 0 ? <EmptyState icon={<ReceiptText />} title="No sales in this period" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card className="p-4"><div className="text-xs text-muted">Invoices</div><div className="num mt-1 text-xl font-semibold">{d.totals.invoices}</div><div className="text-xs text-muted">{d.totals.cancelled} cancelled</div></Card>
            <Card className="p-4"><div className="text-xs text-muted">Billed (incl. GST)</div><div className="num mt-1 text-xl font-semibold">{formatINR(d.totals.billed)}</div><div className="text-xs text-muted">before returns of {formatINR(d.totals.returns)}</div></Card>
            <Card className="p-4"><div className="text-xs text-muted">Received</div><div className="num mt-1 text-xl font-semibold text-primary">{formatINR(d.totals.received)}</div></Card>
            <Card className="p-4"><div className="text-xs text-muted">Still owed by customers</div><div className={`num mt-1 text-xl font-semibold ${d.totals.outstanding > 0 ? "text-warn" : ""}`}>{formatINR(d.totals.outstanding)}</div></Card>
          </div>
          <p className="text-xs text-muted">
            Taxable value {formatINR(d.totals.taxable)}{gst && <> · GST {formatINR(d.totals.tax)}</>} · discounts given {formatINR(d.totals.discount)}
            {d.can_see_cost && d.totals.cost !== null && <> · cost of goods {formatINR(d.totals.cost)} · gross profit {formatINR(d.totals.taxable - d.totals.cost)}</>}
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="overflow-hidden">
              <h2 className="px-4 pt-4 pb-2 text-sm font-semibold">Day by day</h2>
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-2/60"><tr><th className={th}>Date</th><th className={`${th} text-right`}>Invoices</th><th className={`${th} text-right`}>Billed</th><th className={`${th} text-right`}>Still owed</th></tr></thead>
                <tbody className="divide-y divide-border">{d.by_day.map((x) => (
                  <tr key={x.day}><td className={td}>{formatDate(x.day)}</td><td className={`${td} num text-right`}>{x.invoices}</td><td className={`${td} num text-right font-medium`}>{formatINR(x.billed)}</td><td className={`${td} num text-right`}>{x.outstanding > 0 ? formatINR(x.outstanding) : "—"}</td></tr>
                ))}</tbody>
              </table>
            </Card>
            <Card className="overflow-hidden">
              <h2 className="px-4 pt-4 pb-2 text-sm font-semibold">By customer</h2>
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-2/60"><tr><th className={th}>Customer</th><th className={`${th} text-right`}>Invoices</th><th className={`${th} text-right`}>Billed</th><th className={`${th} text-right`}>Still owed</th></tr></thead>
                <tbody className="divide-y divide-border">{d.by_customer.map((x) => (
                  <tr key={x.name}><td className={td}>{x.name}</td><td className={`${td} num text-right`}>{x.invoices}</td><td className={`${td} num text-right font-medium`}>{formatINR(x.billed)}</td><td className={`${td} num text-right`}>{x.outstanding > 0 ? formatINR(x.outstanding) : "—"}</td></tr>
                ))}</tbody>
              </table>
            </Card>
          </div>
          <Card className="overflow-hidden">
            <h2 className="px-4 pt-4 pb-2 text-sm font-semibold">By product</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-2/60"><tr><th className={th}>Product</th><th className={`${th} text-right`}>Sold</th><th className={`${th} text-right`}>Returned</th><th className={`${th} text-right`}>Value</th>{d.can_see_cost && <th className={`${th} text-right`}>Gross profit</th>}</tr></thead>
                <tbody className="divide-y divide-border">{d.by_product.map((x) => (
                  <tr key={x.product_id}>
                    <td className={td}>{x.name}{x.brand_name && <span className="text-muted"> · {x.brand_name}</span>}</td>
                    <td className={`${td} num text-right`}>{formatQtyM(x.sold_base_m)} {x.base_unit}</td>
                    <td className={`${td} num text-right text-muted`}>{x.returned_base_m ? `${formatQtyM(x.returned_base_m)} ${x.base_unit}` : ""}</td>
                    <td className={`${td} num text-right font-medium`}>{formatINR(x.billed)}</td>
                    {d.can_see_cost && <td className={`${td} num text-right`}>{x.cost !== null ? formatINR(x.billed - x.cost) : ""}</td>}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </Card>
          <p className="text-xs text-muted">Period {formatDate(d.from)} to {formatDate(d.to)}. Totals exclude cancelled invoices. Product values are before each invoice total is rounded to the rupee, so they can differ from the totals by a few paise. Sold quantities include goods later returned, which are shown separately.</p>
        </div>
      )}
    </Page>
  );
}
