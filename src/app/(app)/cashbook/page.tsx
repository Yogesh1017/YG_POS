"use client";
import { Download, Wallet } from "lucide-react";
import { useState } from "react";
import { ManagersOnly, Page } from "@/components/app-shell";
import { PeriodPicker, presets, type Period } from "@/components/period-picker";
import { Badge, Button, Card, EmptyState, ErrorNote, PageHeader, Spinner, td, th } from "@/components/ui";
import { downloadCsv, formatDate, useApi } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { METHOD_LABELS, type Method } from "@/lib/types";

interface Entry { date: string; at: string; direction: "receipt" | "payment"; type: string; party: string | null; ref: string | null; method: Method; amount: number; note: string | null; running: number }
interface Book { from: string; to: string; entries: Entry[]; receipts: number; payments: number; net: number; by_method: { method: Method; receipts: number; payments: number }[] }

export default function CashbookPage() {
  return <ManagersOnly><Cashbook /></ManagersOnly>;
}

/** Money received and paid out for a period. Records only — no money is moved by this software. */
function Cashbook() {
  const [period, setPeriod] = useState<Period>(presets()[2]);
  const book = useApi<Book>("cashbook.list", period);
  const exportCsv = () => {
    if (!book.data) return;
    downloadCsv(`receipts-payments_${book.data.from}_to_${book.data.to}.csv`, [
      ["Date", "Type", "Party", "Reference", "Method", "Money in", "Money out", "Running balance", "Note"],
      ...book.data.entries.map((e) => [e.date, e.type, e.party, e.ref, METHOD_LABELS[e.method],
        e.direction === "receipt" ? e.amount / 100 : null, e.direction === "payment" ? e.amount / 100 : null, e.running / 100, e.note]),
    ]);
  };
  return (
    <Page>
      <PageHeader title="Receipts and payments" description="Money received and paid out in a period, by method. Opening cash is not tracked here, so the running balance starts at zero for the period." />
      <PeriodPicker value={period} onChange={setPeriod} />
      {book.error ? <ErrorNote onRetry={book.reload}>{book.error}</ErrorNote> : !book.data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Card className="p-4"><div className="text-xs text-muted">Money in</div><div className="num mt-1 text-xl font-semibold text-primary">{formatINR(book.data.receipts)}</div></Card>
            <Card className="p-4"><div className="text-xs text-muted">Money out</div><div className="num mt-1 text-xl font-semibold text-danger">{formatINR(book.data.payments)}</div></Card>
            <Card className="p-4"><div className="text-xs text-muted">Net for the period</div><div className={`num mt-1 text-xl font-semibold ${book.data.net < 0 ? "text-danger" : ""}`}>{formatINR(book.data.net)}</div></Card>
          </div>
          {book.data.by_method.length > 0 && (
            <Card className="overflow-hidden">
              <h2 className="px-4 pt-4 pb-2 text-sm font-semibold">By method</h2>
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-2/60"><tr><th className={th}>Method</th><th className={`${th} text-right`}>Money in</th><th className={`${th} text-right`}>Money out</th><th className={`${th} text-right`}>Net</th></tr></thead>
                <tbody className="divide-y divide-border">{book.data.by_method.map((m) => (
                  <tr key={m.method}><td className={td}>{METHOD_LABELS[m.method]}</td><td className={`${td} num text-right`}>{formatINR(m.receipts)}</td><td className={`${td} num text-right`}>{formatINR(m.payments)}</td><td className={`${td} num text-right font-medium`}>{formatINR(m.receipts - m.payments)}</td></tr>
                ))}</tbody>
              </table>
            </Card>
          )}
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
              <h2 className="text-sm font-semibold">Every receipt and payment</h2>
              <Button size="sm" onClick={exportCsv} disabled={book.data.entries.length === 0}><Download className="size-4" /> Export CSV</Button>
            </div>
            {book.data.entries.length === 0 ? <EmptyState icon={<Wallet />} title="Nothing received or paid in this period" /> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border bg-surface-2/60"><tr>
                    <th className={th}>Date</th><th className={th}>Type</th><th className={th}>Party</th><th className={th}>Reference</th><th className={th}>Method</th>
                    <th className={`${th} text-right`}>Money in</th><th className={`${th} text-right`}>Money out</th><th className={`${th} text-right`}>Running</th>
                  </tr></thead>
                  <tbody className="divide-y divide-border">
                    {book.data.entries.map((e, i) => (
                      <tr key={i}>
                        <td className={`${td} whitespace-nowrap text-muted`}>{formatDate(e.date)}</td>
                        <td className={td}><Badge tone={e.direction === "receipt" ? "success" : "danger"}>{e.type}</Badge></td>
                        <td className={td}>{e.party ?? <span className="text-muted">—</span>}</td>
                        <td className={`${td} num text-muted`}>{e.ref}{e.note && <span className="block text-xs">{e.note}</span>}</td>
                        <td className={td}>{METHOD_LABELS[e.method]}</td>
                        <td className={`${td} num text-right`}>{e.direction === "receipt" ? formatINR(e.amount) : ""}</td>
                        <td className={`${td} num text-right`}>{e.direction === "payment" ? formatINR(e.amount) : ""}</td>
                        <td className={`${td} num text-right text-muted`}>{formatINR(e.running)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </Page>
  );
}
