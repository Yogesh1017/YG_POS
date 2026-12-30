"use client";
// Printable documents: the shop's bill (A4), thermal receipt, credit note, account statement.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { formatDate, formatDateTime } from "@/lib/api";
import { stateName } from "@/lib/gst";
import { formatPaise } from "@/lib/money";
import { desktop, type Paper } from "@/lib/print";
import { METHOD_LABELS, type Ledger, type Sale, type Settings } from "@/lib/types";
import { formatQtyM } from "@/lib/units";

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const below100 = (n: number): string => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? " " + ONES[n % 10] : ""}`);
const below1000 = (n: number): string => (n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? " and " + below100(n % 100) : ""}` : below100(n));
/** 12345650 paise -> "Rupees One Lakh Twenty Three Thousand Four Hundred and Fifty Six and Fifty Paise Only" */
export function amountInWords(paise: number): string {
  let rupees = Math.floor(Math.abs(paise) / 100);
  const p = Math.abs(paise) % 100;
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10000000); rupees %= 10000000;
  const lakh = Math.floor(rupees / 100000); rupees %= 100000;
  const thousand = Math.floor(rupees / 1000); rupees %= 1000;
  if (crore) parts.push(`${below1000(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rupees) parts.push(below1000(rupees));
  const main = parts.length ? parts.join(" ") : "Zero";
  return `Rupees ${main}${p ? ` and ${below100(p)} Paise` : ""} Only`;
}

function gstSummary(sale: Sale) {
  const by = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of sale.items) {
    const r = by.get(l.tax_rate_bp) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += l.taxable; r.cgst += l.cgst; r.sgst += l.sgst; r.igst += l.igst;
    by.set(l.tax_rate_bp, r);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([bp, v]) => ({ rate: bp / 100, ...v }));
}
const qtyText = (qtyM: number, unit: string) => `${formatQtyM(qtyM)} ${unit}`;

function Letterhead({ s, align = "left" }: { s: Settings; align?: "left" | "center" }) {
  return (
    <div style={{ textAlign: align }}>
      <div style={{ fontWeight: 700, fontSize: "1.35em" }}>{s.business_name}</div>
      {s.legal_name && s.legal_name !== s.business_name && <div>{s.legal_name}</div>}
      {(s.address || s.city) && <div>{[s.address, s.city, s.pincode].filter(Boolean).join(", ")}</div>}
      {(s.phone || s.email) && <div>{[s.phone && `Ph: ${s.phone}`, s.email].filter(Boolean).join(" · ")}</div>}
      {!!s.gst_registered && s.gstin && <div>GSTIN: <b>{s.gstin}</b>{s.state_code && ` · State: ${stateName(s.state_code)} (${s.state_code})`}</div>}
    </div>
  );
}

const cell = { border: "1px solid #888", padding: "3px 6px", verticalAlign: "top" } as const;
const right = { ...cell, textAlign: "right", whiteSpace: "nowrap" } as const;
const center = { ...cell, textAlign: "center" } as const;
const sheet = { fontFamily: "'IBM Plex Sans', sans-serif", fontSize: "9.5pt", color: "#000", lineHeight: 1.35 } as const;

/** Lines of the printed bill that the shop words itself (Settings → Printing). */
export interface BillWording { bill_title?: string; bill_tagline?: string; bill_address?: string }

// The shop's paper bill: small plain type, a ruled table that runs down the page, totals in a box under it.
const bill = { fontFamily: "Arial, 'Liberation Sans', Helvetica, sans-serif", fontSize: "9pt", color: "#000", lineHeight: 1.15, textRendering: "geometricPrecision" } as const;   // same line breaks on paper as measured on screen
const line = "0.6pt solid #000";
const bold = { fontWeight: 700 } as const;
const BILL_COLUMNS = [["Sno", 4.1], ["Product Details", 29.4], ["HSN Code", 9.1], ["MRP", 8.1], ["Qty", 7.2], ["Free", 6.2], ["Rate", 8.4], ["Scheme", 8.7], ["Tax%", 5.2], ["Amount (Rs.)", 13.6]] as const;
const rules = BILL_COLUMNS.slice(0, -1).map((_, i) => BILL_COLUMNS.slice(0, i + 1).reduce((a, [, w]) => a + w, 0));
const dmy = (ymd: string): string => ymd.slice(0, 10).split("-").reverse().join("/");
const money = (paise: number): string => (paise < 0 ? "-" : "") + formatPaise(Math.abs(paise));

// An A4 sheet less its 7 mm margins is 283 mm: two halves with a strip between them for cutting, 1 mm to spare.
const HALF_MM = 137.5, CUT_MM = 7;
/** Kept free when deciding whether a bill fits: about one line of the table. */
const SPARE_MM = 4;
const PAGE_WIDTH_MM = 196;

interface BillProps { sale: Sale; settings: Settings; wording?: BillWording }

/** One bill. Normally as tall as a page; `half`: at least half a page, taller if its products need it. */
export function InvoiceA4({ sale, settings: s, wording = {}, copy, half }: BillProps & { /** "Original", "Duplicate": printed at the right */ copy?: string; half?: boolean }) {
  const gst = !!s.gst_registered;
  const placeOfSupply = sale.place_of_supply ? stateName(sale.place_of_supply) : "";
  const address = wording.bill_address?.trim() || [s.address, [s.city, s.pincode].filter(Boolean).join("-")].filter(Boolean).join(", ").toUpperCase();
  // Rates that already include GST make the Amount column add up to the bill. Rates before GST need the GST added.
  const amounts = sale.items.map((l) => l.gross - l.discount);
  const amount = amounts.reduce((a, b) => a + b, 0), added = sale.grand_total - sale.round_off - amount;
  const qty = sale.items.reduce((a, l) => a + l.qty_m, 0);
  const body = (i: number, align: "left" | "right" | "center" = "right") => ({ padding: align === "left" ? "0 0.7mm" : "0 1.1mm", textAlign: align, verticalAlign: "top", overflowWrap: "anywhere", paddingTop: i === 0 ? "1.8mm" : 0 }) as const;
  const table = { width: "100%", borderCollapse: "collapse" } as const;
  const third = { padding: 0, verticalAlign: "top" } as const, field = { ...third, whiteSpace: "nowrap" } as const;
  const part = { display: "inline-block", minWidth: "24.8%", paddingRight: "3mm", boxSizing: "border-box" } as const;
  return (
    <div style={half ? { ...bill, display: "flex", flexDirection: "column", minHeight: `${HALF_MM}mm`, breakInside: "avoid" } : bill} data-doc="invoice-a4">
      <table style={{ ...table, ...bold, fontSize: "9.3pt" }}><tbody><tr>
        <td style={{ ...third, width: "32%" }}>{gst && s.gstin ? `GSTIN: ${s.gstin}` : ""}</td>
        <td style={{ ...third, textAlign: "center", paddingTop: "1.6mm" }}>{s.state_code ? `STATE: ${stateName(s.state_code)}, CODE: ${s.state_code}` : ""}</td>
        <td style={{ ...third, width: "32%", textAlign: "right" }}>{s.phone ? `Tel.: ${s.phone}` : ""}</td>
      </tr></tbody></table>
      <div style={{ ...bold, textAlign: "center", fontSize: "9.8pt" }}>
        <div style={{ fontSize: "16.5pt" }}>{s.business_name}</div>
        {wording.bill_tagline && <div>{wording.bill_tagline}</div>}
        {address && <div>{address}</div>}
      </div>
      <table style={{ ...table, ...bold, fontSize: "9.5pt", margin: "0.6mm 0 2mm" }}><tbody><tr>
        <td style={{ ...third, width: "25%" }} />
        <td style={{ ...third, textAlign: "center" }}>{wording.bill_title || "CASH BILL"}{sale.status === "cancelled" && " (CANCELLED)"}</td>
        <td style={{ ...third, width: "25%", textAlign: "right", paddingRight: "2mm" }}>{copy}</td>
      </tr></tbody></table>
      {/* Party and address run on under the date, where the paper bill is empty. */}
      <table style={{ ...table, tableLayout: "fixed", fontSize: "9.8pt", marginBottom: "1mm" }}>
        <colgroup>{["10.8%", "3%", "18%", "31.4%", "15.6%", "3.1%", "18.1%"].map((width, i) => <col key={i} style={{ width }} />)}</colgroup>
        <tbody>
          <tr><td style={field}>Bill No.</td><td style={field}>:</td><td style={field}>{sale.invoice_no}</td><td style={field}>Dated: {dmy(sale.sold_on)}</td><td style={field}>GSTIN</td><td style={field}>:</td><td style={field}>{sale.customer_gstin}</td></tr>
          <tr><td style={field}>Party</td><td style={field}>:</td><td style={third} colSpan={2}>{sale.customer_name ?? "Cash"}</td><td style={field}>Aadhar</td><td style={field}>:</td><td /></tr>
          <tr><td style={field}>Address</td><td style={field}>:</td><td style={third} colSpan={2}>{sale.customer_address}</td><td style={field}>PAN</td><td style={field}>:</td><td style={field}>{sale.customer_pan ?? sale.customer_gstin?.slice(2, 12)}</td></tr>
          <tr><td style={field}>State</td><td style={field}>:</td><td style={third}>{placeOfSupply}</td><td style={{ ...field, paddingLeft: "24mm" }}>State Code: {sale.place_of_supply}</td><td style={field}>Place of Supply</td><td style={field}>:</td><td style={third}>{placeOfSupply}</td></tr>
        </tbody>
      </table>

      {/* The columns are ruled down to the totals however few products there are. */}
      <div style={{ position: "relative", border: line, ...(half ? { flex: "1 0 auto" } : { minHeight: "172mm" }) }}>
      {rules.map((at) => <div key={at} style={{ position: "absolute", top: 0, bottom: 0, left: `${at}%`, borderLeft: line }} />)}
      <table style={{ ...table, tableLayout: "fixed" }}>
        <colgroup>{BILL_COLUMNS.map(([name, width]) => <col key={name} style={{ width: `${width}%` }} />)}</colgroup>
        <thead><tr style={{ height: "7mm" }}>{BILL_COLUMNS.map(([name]) => <th key={name} style={{ ...bold, borderBottom: line, padding: 0, textAlign: "center", whiteSpace: "nowrap" }}>{name}</th>)}</tr></thead>
        <tbody>
          {sale.items.map((l, i) => (
            <tr key={l.id} style={{ breakInside: "avoid" }}>
              <td style={{ ...body(i), paddingLeft: 0 }}>{l.line_no}.</td><td style={{ ...body(i, "left"), overflowWrap: "break-word" }}>{l.name}</td><td style={body(i, "left")}>{l.hsn_code ?? ""}</td>
              <td style={body(i)}>{l.mrp ? formatPaise(l.mrp) : ""}</td>
              <td style={{ ...body(i), whiteSpace: "nowrap", overflowWrap: "normal" }}>{formatQtyM(l.qty_m)} {l.unit_name === "pcs" ? "Nos" : l.unit_name}</td>
              <td style={body(i)}>0</td><td style={body(i)}>{formatPaise(l.unit_price)}</td><td style={body(i)}>{formatPaise(l.discount)}</td><td style={body(i)}>{gst ? l.tax_rate_bp / 100 : ""}</td><td style={body(i)}>{formatPaise(amounts[i])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div style={{ breakInside: "avoid" }}>
        <table style={{ ...table, ...bold, border: line, borderTop: 0, fontSize: "11pt" }}><tbody><tr style={{ height: "8mm" }}>
          <td style={{ padding: "0 1.4mm" }}>Qty: {formatQtyM(qty)}&ensp;Amount: {money(amount)}{added !== 0 && <>&ensp;GST: {money(added)}</>}&ensp;RoundOff: {money(sale.round_off)}</td>
          <td style={{ padding: "0 1.4mm", textAlign: "right", whiteSpace: "nowrap" }}>Bill Amount:</td>
          <td style={{ width: "13.6%", borderLeft: line, padding: "0 1.4mm", textAlign: "right" }}>{formatPaise(sale.grand_total)}</td>
        </tr></tbody></table>
        <div style={{ ...bold, fontSize: "9.2pt", marginTop: "1.4mm", lineHeight: 1.25 }}>
          {gst && gstSummary(sale).map((r) => (
            <div key={r.rate} style={{ whiteSpace: "pre" }}>
              <span style={part}>{`${String(r.rate).padStart(2, "0")}% Amount: ${formatPaise(r.taxable)}`}</span>
              {sale.is_interstate ? `IGST Tax @  ${r.rate}%: ${formatPaise(r.igst)}` : <><span style={part}>{`CGST Tax @  ${r.rate / 2}%: ${formatPaise(r.cgst)}`}</span>{`SGST Tax @  ${r.rate / 2}%: ${formatPaise(r.sgst)}`}</>}
            </div>
          ))}
          <table style={table}><tbody>
            <tr><td colSpan={2} style={third}>{amountInWords(sale.grand_total)}</td><td style={{ ...third, textAlign: "right", whiteSpace: "nowrap" }}>for {s.business_name}</td></tr>
            <tr>
              <td style={{ ...third, width: "50%" }}>
                <div style={{ fontSize: "7.3pt", whiteSpace: "nowrap" }}>Terms &amp; Conditions (E. &amp; O.E.{s.city ? ` Subject to ${s.city.toUpperCase()} Jurisdiction` : ""})</div>
                {s.invoice_terms && <div style={{ whiteSpace: "pre-wrap" }}>{s.invoice_terms}</div>}
                {sale.note && <div>Note: {sale.note}</div>}
                {s.bank_details && <div style={{ whiteSpace: "pre-wrap", fontWeight: 400 }}>{s.bank_details}</div>}
              </td>
              <td style={{ ...third, verticalAlign: "bottom" }}>Customer Signature</td>
              <td style={{ ...third, verticalAlign: "bottom", textAlign: "right" }}>Authorised Signatory</td>
            </tr>
          </tbody></table>
        </div>
      </div>
    </div>
  );
}

/** The height a bill needs, in mm. Measured on a copy, because what is about to be printed is hidden on the screen. */
function neededHeight(el: HTMLElement): number {
  const host = document.createElement("div"), copy = el.cloneNode(true) as HTMLElement;
  host.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;width:${PAGE_WIDTH_MM}mm`;
  copy.style.minHeight = "0";
  host.appendChild(copy);
  document.body.appendChild(host);
  try { return (copy.getBoundingClientRect().height * PAGE_WIDTH_MM) / host.getBoundingClientRect().width; } finally { host.remove(); }
}

/** Two half-page bills on one sheet, with a line to cut along. */
export function TwoOnAPage({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  return <>{top}<div style={{ height: `${CUT_MM}mm`, display: "flex", alignItems: "center" }} data-cut><div style={{ flex: 1, borderTop: "0.6pt dashed #999" }} /></div>{bottom}</>;
}

/** The sheet that "Print A4" prints: the bill twice when it fits on half a page, otherwise once on a full page. */
export function BillPage({ copies, ...bill }: BillProps & { /** What the two copies say. A full-page bill says the first. */ copies: readonly [string, string] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const el = ref.current?.firstElementChild;
    if (fits !== null || !(el instanceof HTMLElement)) return;
    const mm = neededHeight(el);
    setFits(mm > 0 && mm <= HALF_MM - SPARE_MM);
  }, [fits]);
  if (fits === null) return <div ref={ref}><InvoiceA4 {...bill} copy={copies[0]} half /></div>;
  if (!fits) return <InvoiceA4 {...bill} copy={copies[0]} />;
  return <TwoOnAPage top={<InvoiceA4 {...bill} copy={copies[0]} half />} bottom={<InvoiceA4 {...bill} copy={copies[1]} half />} />;
}

export function ReceiptThermal({ sale, settings, width }: { sale: Sale; settings: Settings; width: "80mm" | "58mm" }) {
  const row = { display: "flex", justifyContent: "space-between", gap: "0.5em" } as const;
  const rule = { borderTop: "1px dashed #000", margin: "0.4em 0" } as const;
  const gst = !!settings.gst_registered;
  return (
    <div data-doc="receipt-thermal" style={{ width: width === "58mm" ? "48mm" : "72mm", padding: "2mm", fontFamily: "'IBM Plex Mono', monospace", fontSize: width === "58mm" ? "8.5pt" : "9.5pt", lineHeight: 1.3, color: "#000" }}>
      <Letterhead s={settings} align="center" />
      <div style={rule} />
      <div style={{ textAlign: "center", fontWeight: 700 }}>{gst ? "TAX INVOICE" : "INVOICE"}{sale.status === "cancelled" ? " — CANCELLED" : ""}</div>
      <div style={rule} />
      <div>No: {sale.invoice_no}</div>
      <div>{sale.sold_at.slice(0, 10) === sale.sold_on ? formatDateTime(sale.sold_at) : formatDate(sale.sold_on)}</div>
      <div>To: {sale.customer_name ?? "Cash sale"}</div>
      {sale.customer_gstin && <div>GSTIN: {sale.customer_gstin}</div>}
      <div style={rule} />
      {sale.items.map((l) => (
        <div key={l.id} style={{ marginBottom: "0.25em" }}>
          <div>{l.name}</div>
          <div style={row}><span>{qtyText(l.qty_m, l.unit_name)} x {formatPaise(l.unit_price)}{gst && l.tax_rate_bp ? ` @${l.tax_rate_bp / 100}%` : ""}</span><span>{formatPaise(l.line_total)}</span></div>
          {l.discount > 0 && <div style={{ fontSize: "0.9em" }}>  (less discount {formatPaise(l.discount)})</div>}
        </div>
      ))}
      <div style={rule} />
      {gst && <div style={row}><span>Taxable</span><span>{formatPaise(sale.taxable_total)}</span></div>}
      {gst && (sale.is_interstate ? <div style={row}><span>IGST</span><span>{formatPaise(sale.igst_total)}</span></div>
        : <><div style={row}><span>CGST</span><span>{formatPaise(sale.cgst_total)}</span></div><div style={row}><span>SGST</span><span>{formatPaise(sale.sgst_total)}</span></div></>)}
      {sale.round_off !== 0 && <div style={row}><span>Round off</span><span>{formatPaise(sale.round_off)}</span></div>}
      <div style={{ ...row, fontWeight: 700, fontSize: "1.3em", margin: "0.2em 0" }}><span>TOTAL</span><span>Rs {formatPaise(sale.grand_total)}</span></div>
      {sale.payments.filter((p) => p.kind !== "refund").map((p) => <div key={p.id} style={row}><span>{METHOD_LABELS[p.method]}</span><span>{formatPaise(p.amount)}</span></div>)}
      {sale.due_amount > 0 && <div style={{ ...row, fontWeight: 700 }}><span>BALANCE DUE</span><span>{formatPaise(sale.due_amount)}</span></div>}
      {settings.receipt_footer && <><div style={rule} /><div style={{ textAlign: "center" }}>{settings.receipt_footer}</div></>}
    </div>
  );
}

export interface CreditNoteData {
  credit_note_no: string; returned_on: string; reason: string | null; total: number; taxable_total: number; tax_total: number; due_reduced: number; refund_paid: number;
  items: { id: number; name: string; base_unit: string; base_qty_m: number; disposition: string; taxable: number; tax: number; amount: number; hsn_code: string | null; tax_rate_bp: number }[];
}
export function CreditNoteA4({ note, sale, settings }: { note: CreditNoteData; sale: Sale; settings: Settings }) {
  return (
    <div style={sheet} data-doc="credit-note">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 16, borderBottom: "2px solid #000", paddingBottom: 8 }}>
        <Letterhead s={settings} />
        <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
          <div style={{ fontWeight: 700, fontSize: "1.4em" }}>CREDIT NOTE</div>
          <div>No: <b>{note.credit_note_no}</b></div><div>Date: <b>{formatDate(note.returned_on)}</b></div>
          <div>Against invoice: <b>{sale.invoice_no}</b> ({formatDate(sale.sold_on)})</div>
        </div>
      </div>
      <div style={{ margin: "10px 0" }}><b>{sale.customer_name ?? "Cash sale"}</b>{sale.customer_gstin && <> · GSTIN {sale.customer_gstin}</>}{note.reason && <div>Reason: {note.reason}</div>}</div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr style={{ background: "#eee" }}><th style={{ ...cell, textAlign: "left" }}>Goods returned</th><th style={center}>HSN</th><th style={right}>Quantity</th><th style={right}>Taxable</th><th style={right}>GST %</th><th style={right}>GST</th><th style={right}>Amount</th></tr></thead>
        <tbody>{note.items.map((i) => (
          <tr key={i.id}><td style={cell}>{i.name}</td><td style={center}>{i.hsn_code ?? ""}</td><td style={right}>{qtyText(i.base_qty_m, i.base_unit)}</td><td style={right}>{formatPaise(i.taxable)}</td><td style={right}>{i.tax_rate_bp / 100}</td><td style={right}>{formatPaise(i.tax)}</td><td style={right}>{formatPaise(i.amount)}</td></tr>
        ))}</tbody>
      </table>
      <table style={{ borderCollapse: "collapse", marginTop: 10, marginLeft: "auto", minWidth: "40%" }}><tbody>
        <tr style={{ fontWeight: 700 }}><td style={cell}>Credit note value</td><td style={right}>₹{formatPaise(note.total)}</td></tr>
        {note.due_reduced > 0 && <tr><td style={cell}>Adjusted against balance due</td><td style={right}>{formatPaise(note.due_reduced)}</td></tr>}
        {note.refund_paid > 0 && <tr><td style={cell}>Refunded</td><td style={right}>{formatPaise(note.refund_paid)}</td></tr>}
      </tbody></table>
      <p style={{ marginTop: 32, textAlign: "right" }}>For {settings.legal_name || settings.business_name}<br /><br /><br />Authorised signatory</p>
    </div>
  );
}

export function StatementA4({ title, party, ledger, settings, from, to }: { title: string; party: { name: string; phone?: string | null; gstin?: string | null }; ledger: Ledger; settings: Settings; from?: string; to?: string }) {
  return (
    <div style={sheet} data-doc="statement">
      <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "2px solid #000", paddingBottom: 8 }}>
        <Letterhead s={settings} />
        <div style={{ textAlign: "right" }}><div style={{ fontWeight: 700, fontSize: "1.3em" }}>{title}</div>{from && to && <div>{formatDate(from)} to {formatDate(to)}</div>}</div>
      </div>
      <div style={{ margin: "10px 0" }}><b>{party.name}</b>{party.phone && <> · {party.phone}</>}{party.gstin && <> · GSTIN {party.gstin}</>}</div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr style={{ background: "#eee" }}><th style={{ ...cell, textAlign: "left" }}>Date</th><th style={{ ...cell, textAlign: "left" }}>Particulars</th><th style={right}>Debit</th><th style={right}>Credit</th><th style={right}>Balance</th></tr></thead>
        <tbody>
          {ledger.opening !== 0 && <tr><td style={cell} /><td style={cell}>Balance brought forward</td><td style={right} /><td style={right} /><td style={right}>{formatPaise(ledger.opening)}</td></tr>}
          {ledger.entries.map((e, i) => (
            <tr key={i}><td style={{ ...cell, whiteSpace: "nowrap" }}>{formatDate(e.date)}</td><td style={cell}>{e.type}{e.ref ? ` — ${e.ref}` : ""}</td><td style={right}>{e.debit ? formatPaise(e.debit) : ""}</td><td style={right}>{e.credit ? formatPaise(e.credit) : ""}</td><td style={right}>{formatPaise(e.balance)}</td></tr>
          ))}
          <tr style={{ fontWeight: 700 }}><td style={cell} /><td style={cell}>Closing balance</td><td style={right} /><td style={right} /><td style={right}>₹{formatPaise(ledger.closing)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

export interface PrintRequest { paper: Paper; mode: "print" | "pdf"; filename?: string; printer?: string; silent?: boolean; content: ReactNode }

/**
 * Renders a document into #print-root (hidden on screen, the only thing visible when printing) and
 * sends it to the printer or to a PDF file. One job at a time; `onDone` fires when it has finished.
 */
export function PrintJob({ job, onDone }: { job: PrintRequest; onDone: () => void }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let el = document.getElementById("print-root");
    if (!el) {
      el = document.createElement("div");
      el.id = "print-root";
      document.body.appendChild(el);
    }
    setRoot(el);
  }, []);
  useEffect(() => {
    if (!root) return;
    let cancelled = false;
    const finish = () => { if (!cancelled) { cancelled = true; onDone(); } };
    // Give the document a moment to lay out and load fonts before it is captured.
    const timer = window.setTimeout(async () => {
      const d = desktop();
      try {
        if (d && job.mode === "pdf") {
          const r = await d.savePdf({ paper: job.paper, filename: job.filename ?? "document.pdf" });
          if (r.ok && r.file) toast.success(`Saved ${r.file}`);
          else if (r.error) toast.error(`Could not save the PDF: ${r.error}`);
        } else if (d) {
          const r = await d.print({ paper: job.paper, printer: job.printer, silent: job.silent });
          if (!r.ok && r.error && r.error !== "cancelled") toast.error(`Printing failed: ${r.error}`);
        } else {
          window.addEventListener("afterprint", finish, { once: true });
          window.print();
          return;
        }
      } catch (e) {
        toast.error(`Printing failed: ${e instanceof Error ? e.message : e}`);
      }
      finish();
    }, 120);
    return () => { cancelled = true; window.clearTimeout(timer); window.removeEventListener("afterprint", finish); };
  }, [root, job, onDone]);
  if (!root) return null;
  return createPortal(
    <>
      <style>{job.paper === "a4" ? "@page { size: A4; margin: 7mm; }" : "@page { margin: 0; }"}</style>
      {job.content}
    </>,
    root,
  );
}
