"use client";
import { FileDown, Printer } from "lucide-react";
import { useCallback, useState } from "react";
import { BillPage, InvoiceA4, PrintJob, ReceiptThermal, type PrintRequest } from "@/components/documents";
import { Button } from "@/components/ui";
import { useApi } from "@/lib/api";
import { useShop } from "@/lib/session";
import type { Sale } from "@/lib/types";

export type PrintConfig = Partial<Record<"a4_printer" | "thermal_printer" | "thermal_width" | "default_paper" | "silent_print" | "bill_title" | "bill_tagline" | "bill_address", string>>;

/** Runs one print/PDF job at a time. Returns the hidden job element to render, and a function to start a job. */
export function usePrinter() {
  const { data: config } = useApi<PrintConfig>("config.get");
  const [job, setJob] = useState<PrintRequest | null>(null);
  const done = useCallback(() => setJob(null), []);
  const start = useCallback((j: Omit<PrintRequest, "printer" | "silent">) => {
    const printer = j.paper === "a4" ? config?.a4_printer : config?.thermal_printer;
    setJob({ ...j, printer: printer || undefined, silent: config?.silent_print === "1" && !!printer });
  }, [config]);
  return { element: job ? <PrintJob job={job} onDone={done} /> : null, start, busy: !!job, config: config ?? {} };
}

/**
 * Print A4 / thermal / save PDF for an invoice. A short bill prints twice on one A4 sheet: the original and a duplicate.
 * Only the first print of a bill just made has an original. A PDF, made for sending, holds the bill once.
 */
export function SalePrintButtons({ sale, autoFocus, justMade }: { sale: Sale; autoFocus?: boolean; justMade?: boolean }) {
  const { settings } = useShop();
  const printer = usePrinter();
  const [printed, setPrinted] = useState(!justMade);
  const bill = { sale, settings, wording: printer.config }, first = printed ? "Duplicate" : "Original";
  const width = printer.config.thermal_width === "58mm" ? "58mm" : "80mm";
  const file = `${sale.invoice_no.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`;
  return (
    <>
      <Button variant="primary" autoFocus={autoFocus} disabled={printer.busy} onClick={() => { printer.start({ paper: "a4", mode: "print", content: <BillPage {...bill} copies={[first, "Duplicate"]} /> }); setPrinted(true); }}><Printer className="size-4" /> Print A4</Button>
      <Button disabled={printer.busy} onClick={() => printer.start({ paper: width, mode: "print", content: <ReceiptThermal sale={sale} settings={settings} width={width} /> })}><Printer className="size-4" /> Thermal</Button>
      <Button disabled={printer.busy} onClick={() => printer.start({ paper: "a4", mode: "pdf", filename: file, content: <InvoiceA4 {...bill} copy={first} /> })}><FileDown className="size-4" /> Save PDF</Button>
      {printer.element}
    </>
  );
}
