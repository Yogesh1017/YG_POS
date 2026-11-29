"use client";
import { Download } from "lucide-react";
import { useState } from "react";
import { PeriodPicker, type Period, presets } from "@/components/period-picker";

import { productLabel } from "@/components/pickers";
import { Button, Card, EmptyState, ErrorNote, Spinner, td, th } from "@/components/ui";
import { downloadCsv, useApi } from "@/lib/api";
import type { Product } from "@/lib/types";
import { formatQtyM, formatStock } from "@/lib/units";

interface Line {
  id: number; name: string; base_unit: string; opening: number; closing: number; movements: number;
  purchase: number; opening_stock: number; purchase_cancel: number; sale: number; sale_cancel: number; sale_return: number;
  adjustment: number; damaged: number; melted: number; expired: number;
}
interface Statement { from: string; to: string; lines: Line[]; totals: Record<string, number> }

const COLUMNS: { key: keyof Line; label: string; hint?: string }[] = [
  { key: "opening", label: "Opening" },
  { key: "purchase", label: "Purchased" },
  { key: "opening_stock", label: "Opening stock added" },
  { key: "sale", label: "Sold" },
  { key: "sale_cancel", label: "Invoices cancelled" },
  { key: "sale_return", label: "Returned to stock" },
  { key: "purchase_cancel", label: "Purchases cancelled" },
  { key: "adjustment", label: "Counted / corrected" },
  { key: "damaged", label: "Damaged" },
  { key: "melted", label: "Melted" },
  { key: "expired", label: "Expired" },
  { key: "closing", label: "Closing" },
];

/** Stock movement statement: what was on hand at the start, what happened, and what is on hand at the end. */
export function StockPeriod({ products }: { products: Product[] }) {
  const [period, setPeriod] = useState<Period>(presets()[2]);
  const st = useApi<Statement>("stock.statement", period);
  const packing = (id: number) => products.find((p) => p.id === id)?.units ?? [];
  const fmt = (line: Line, value: number) => {
    const p = products.find((x) => x.id === line.id);
    if (!p) return formatQtyM(value);
    return value === 0 ? "" : formatStock(value, line.base_unit, packing(line.id));
  };
  const exportCsv = () => {
    if (!st.data) return;
    downloadCsv(`stock_${st.data.from}_to_${st.data.to}.csv`, [
      ["Product", ...COLUMNS.map((c) => c.label)],
      ...st.data.lines.map((l) => [l.name, ...COLUMNS.map((c) => (Number(l[c.key]) / 1000))]),
    ]);
  };
  return (
    <div>
      <PeriodPicker value={period} onChange={setPeriod} />
      {st.error ? <ErrorNote onRetry={st.reload}>{st.error}</ErrorNote> : !st.data ? <Spinner /> : (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-sm">
            <span>Stock movement from <b>{st.data.from}</b> to <b>{st.data.to}</b>. Quantities are shown in packing; the opening is the stock at the start of the period.</span>
            <Button size="sm" onClick={exportCsv} disabled={st.data.lines.length === 0}><Download className="size-4" /> Export CSV</Button>
          </div>
          {st.data.lines.length === 0 ? <EmptyState title="No stock movement in this period" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-2/60"><tr>
                  <th className={th}>Product</th>
                  {COLUMNS.map((c) => <th key={c.key} className={`${th} text-right`}>{c.label}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-border">
                  {st.data.lines.map((l) => {
                    const product = products.find((x) => x.id === l.id);
                    return (
                      <tr key={l.id}>
                        <td className={td}>{product ? productLabel(product) : l.name}</td>
                        {COLUMNS.map((c) => {
                          const v = Number(l[c.key]);
                          const negative = v < 0;
                          return <td key={c.key} className={`${td} num whitespace-nowrap text-right ${c.key === "closing" ? "font-semibold" : ""} ${negative ? "text-danger" : ""}`}>{fmt(l, v)}</td>;
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-border px-4 py-2.5 text-xs text-muted">Each row adds up: opening plus every movement in the period equals closing. Red figures are reductions.</p>
        </Card>
      )}
    </div>
  );
}
