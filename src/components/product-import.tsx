"use client";
import { FileSpreadsheet } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Checkbox, Dialog, td, th } from "@/components/ui";
import { api, downloadCsv, errorText } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { readProducts, TEMPLATE_HEADINGS, type ImportLine, type ImportProduct } from "@/lib/product-import";
import { useShop } from "@/lib/session";
import { readSheet } from "@/lib/sheet";
import { formatQtyM } from "@/lib/units";

interface Result { index: number; status: "ok" | "duplicate" | "error"; message: string | null; warnings: string[] }
interface Checked extends ImportLine { status: Result["status"]; message: string | null; warnings: string[] }

/** Read a sheet of products, show what each row will do, and add the ticked ones. Nothing is saved before that. */
export function ProductImportDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { gst, settings } = useShop();
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState("");
  const [includesTax, setIncludesTax] = useState(!!settings.prices_include_tax);
  const [list, setList] = useState<Checked[] | null>(null);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const open = async (file: File | undefined) => {
    if (!file) return;
    setError(""); setList(null); setSkip(new Set()); setFileName(file.name);
    try { setRows(await readSheet(await file.arrayBuffer())); }
    catch (e) { setRows(null); setError(errorText(e)); }
  };

  // Every row goes through the same saving rules as the product form, without being kept.
  useEffect(() => {
    if (!rows) return;
    let stale = false;
    void (async () => {
      try {
        const sheet = readProducts(rows, { gst, includesTax });
        const good = sheet.lines.filter((l) => l.product);
        const results = good.length ? (await api<{ results: Result[] }>("products.import", { rows: good.map((l) => l.product), dry_run: true })).results : [];
        if (stale) return;
        const byRow = new Map(good.map((l, i) => [l.row, results[i]]));
        // "row 3 of this list" counts products; say the number Excel shows instead.
        const say = (m: string | null) => m?.replace(/row (\d+) of this list/, (_, n: string) => `row ${good[Number(n) - 1].row}`) ?? null;
        setIgnored(sheet.ignored);
        setList(sheet.lines.map((l) => {
          const r = byRow.get(l.row);
          return r ? { ...l, status: r.status, message: say(r.message), warnings: r.warnings.map((w) => say(w)!) } : { ...l, status: "error", message: l.error, warnings: [] };
        }));
      } catch (e) { if (!stale) { setList(null); setError(errorText(e)); } }
    })();
    return () => { stale = true; };
  }, [rows, gst, includesTax]);

  const ready = (list ?? []).filter((l) => l.status === "ok"), chosen = ready.filter((l) => !skip.has(l.row));
  const count = (s: Result["status"]) => (list ?? []).filter((l) => l.status === s).length;
  const missing = (w: string) => chosen.filter((l) => l.warnings.includes(w)).length, noPrice = missing("No selling price yet"), noGst = missing("No GST rate yet");
  const save = async () => {
    setBusy(true); setError("");
    try {
      const r = await api<{ saved: number }>("products.import", { rows: chosen.map((l) => l.product), dry_run: false });
      toast.success(`${r.saved} product${r.saved === 1 ? "" : "s"} added`);
      onSaved();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const rates = (p: ImportProduct) => [{ name: p.base_unit, factor_m: 1000, sale_price: p.base_price }, ...p.units];

  return (
    <Dialog open onClose={busy ? () => {} : onClose} wide title="Add products from Excel" footer={list ? <>
      <Button onClick={() => picker.current?.click()} disabled={busy}>Choose another file</Button>
      <Button variant="primary" loading={busy} disabled={chosen.length === 0} onClick={() => void save()}>Add {chosen.length} product{chosen.length === 1 ? "" : "s"}</Button>
    </> : undefined}>
      <input ref={picker} type="file" accept=".xlsx,.csv" className="sr-only" tabIndex={-1} aria-label="Product sheet" onChange={(e) => { void open(e.target.files?.[0]); e.target.value = ""; }} />
      <div className="space-y-4 text-sm">
        {!list && <>
          <p>Choose an Excel sheet (.xlsx) or CSV with one product per row. You see the whole list before anything is saved.</p>
          <p className="text-muted">Headings it reads: {TEMPLATE_HEADINGS.join(", ")}. Only the product name is a must; leave anything else empty.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => picker.current?.click()}><FileSpreadsheet className="size-4" /> Choose file</Button>
            <Button onClick={() => downloadCsv("product-list.csv", [TEMPLATE_HEADINGS])}>Get an empty sheet</Button>
          </div>
        </>}
        {list && <>
          <p><b className="break-all">{fileName}</b>: {ready.length} ready to add{count("duplicate") > 0 && <>, {count("duplicate")} duplicate{count("duplicate") > 1 && "s"} skipped</>}{count("error") > 0 && <>, <span className="text-danger">{count("error")} to correct in the sheet</span></>}.</p>
          {noPrice > 0 && <p className="rounded-md bg-surface-2 px-3 py-2">{noPrice} of these {noPrice === 1 ? "has" : "have"} no selling price yet. You can add {noPrice === 1 ? "it" : "them"} now. Until the price is filled in, billing asks for it.</p>}
          {noGst > 0 && <p className="rounded-md bg-warn-soft px-3 py-2 text-warn">{noGst} of these {noGst === 1 ? "has" : "have"} no GST rate yet, and cannot be billed until it is filled in.</p>}
          {gst && <Checkbox label="Selling prices in this sheet include GST" checked={includesTax} onChange={(e) => setIncludesTax(e.target.checked)} />}
          {ignored.length > 0 && <p className="text-xs text-muted">Not used from the sheet: {ignored.join(", ")}.</p>}
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-surface-2/60"><tr><th className={th}>Row</th><th className={th}>Product</th><th className={`${th} text-right`}>MRP</th><th className={th}>Selling price</th>{gst && <th className={`${th} text-right`}>GST</th>}<th className={th}>Check</th></tr></thead>
              <tbody className="divide-y divide-border">
                {list.map((l) => (
                  <tr key={l.row} className={l.status !== "ok" || skip.has(l.row) ? "opacity-70" : ""}>
                    <td className={`${td} whitespace-nowrap`}>
                      <label className="num flex items-center gap-2"><input type="checkbox" className="size-4 accent-(--primary)" aria-label={`Add ${l.label}`} disabled={l.status !== "ok"} checked={l.status === "ok" && !skip.has(l.row)}
                        onChange={(e) => setSkip((s) => { const n = new Set(s); if (e.target.checked) n.delete(l.row); else n.add(l.row); return n; })} /> {l.row}</label>
                    </td>
                    <td className={`${td} min-w-40`}><div className="font-medium">{l.label}</div><div className="num text-xs text-muted">{[l.product?.flavour, l.product?.hsn_code && `HSN ${l.product.hsn_code}`].filter(Boolean).join(" · ")}</div></td>
                    <td className={`${td} num text-right`}>{l.product?.mrp ? formatINR(l.product.mrp) : ""}</td>
                    <td className={`${td} num whitespace-nowrap text-xs`}>{l.product && rates(l.product).map((u) => <div key={u.name}>{u.name}{u.factor_m !== 1000 && ` = ${formatQtyM(u.factor_m)}`} · {u.sale_price > 0 ? formatINR(u.sale_price) : <span className="text-muted">no price yet</span>}</div>)}</td>
                    {gst && <td className={`${td} num text-right`}>{l.product && (l.product.gst_pending ? <span className="text-warn">not set</span> : `${l.product.tax_rate_bp / 100}%`)}</td>}
                    <td className={`${td} min-w-40`}>
                      {l.status === "ok" ? l.warnings.length === 0 ? <Badge tone="success">Ready</Badge> : <span className="text-xs text-warn">{l.warnings.join(". ")}</span>
                        : <><Badge tone={l.status === "duplicate" ? "neutral" : "danger"}>{l.status === "duplicate" ? "Duplicate" : "Correct this"}</Badge><div className="mt-1 text-xs text-muted">{l.message}</div></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}
