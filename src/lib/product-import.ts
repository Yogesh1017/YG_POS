// Turns the rows of a product sheet into products ready to be checked and saved by the core.
import { ICE_CREAM_GST_BP, ICE_CREAM_HSN } from "./gst";
import { parseQty, parseRupees } from "./money";

const COLUMNS = {
  brand: ["brand", "brandname", "company"],
  name: ["productname", "product", "name", "item", "itemname", "description"],
  pack_size: ["packsize", "packingsize", "packing", "size", "pack"],
  hsn: ["hsncode", "hsn", "hsnsac", "hsnsaccode"],
  mrp: ["mrp", "maximumretailprice"],
  price: ["sellingprice", "sellingrate", "rate", "price", "saleprice", "salerate"],
  gst: ["gst", "gstrate", "gstpercent", "tax", "taxrate"],
  category: ["category"], flavour: ["flavour", "flavor"], sku: ["sku", "itemcode", "skuitemcode", "code"], barcode: ["barcode", "ean"],
  unit: ["smallestunit", "unit", "baseunit"],
  box_holds: ["piecesinbox", "pcsinbox", "boxholds"], box_price: ["boxprice", "boxrate"],
  carton_holds: ["piecesincarton", "pcsincarton", "cartonholds"], carton_price: ["cartonprice", "cartonrate"],
} as const;
type Column = keyof typeof COLUMNS;
export const TEMPLATE_HEADINGS = ["Brand", "Product name", "Pack size", "HSN code", "MRP", "Selling price", "GST %", "Pieces in box", "Box price", "Pieces in carton", "Carton price"];

export interface ImportProduct {
  name: string; brand: string; category: string; flavour: string; pack_size: string; sku: string; barcode: string; hsn_code: string;
  tax_rate_bp: number; gst_pending: boolean; mrp: number | null; price_includes_tax: boolean; base_unit: string; qty_decimals: 0; track_expiry: boolean;
  low_stock_m: 0; description: string; is_active: true; base_price: number;
  units: { name: string; factor_m: number; sale_price: number }[]; default_sale_unit: null; default_purchase_unit: null;
}
export interface ImportLine { /** Row number as Excel shows it. */ row: number; label: string; product: ImportProduct | null; error: string | null }
export interface ImportSheet { lines: ImportLine[]; /** Headings that are not used. */ ignored: string[] }

const heading = (s: string): string => s.toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z]/g, "");
const columnFor = (s: string): Column | undefined => (Object.keys(COLUMNS) as Column[]).find((c) => (COLUMNS[c] as readonly string[]).includes(heading(s)));
/** "18", "18%", "18.0 %" -> 1800. Null when it is not a GST rate. */
function parseGst(s: string): number | null {
  const m = /^(\d{1,2}(?:\.\d{1,2})?|100)\s*%?$/.exec(s);
  return m ? Math.round(Number(m[1]) * 100) : null;
}

export function readProducts(rows: string[][], opts: { gst: boolean; includesTax: boolean }): ImportSheet {
  const at = rows.slice(0, 20).findIndex((r) => r.filter((c) => columnFor(c)).length >= 2 && r.some((c) => columnFor(c) === "name"));
  if (at < 0) throw new Error('No headings were found. The sheet needs a row with headings such as "Brand", "Product name", "Pack size", "HSN code", "MRP", "Selling price" and "GST %".');
  const where = new Map<Column, number>(), ignored: string[] = [];
  rows[at].forEach((h, i) => {
    const c = columnFor(h);
    if (c && !where.has(c)) where.set(c, i);
    else if (h) ignored.push(h);
  });

  const lines: ImportLine[] = [];
  for (let i = at + 1; i < rows.length; i++) {
    const get = (c: Column): string => { const j = where.get(c); return j === undefined ? "" : (rows[i][j] ?? "").replace(/\s+/g, " ").trim(); };
    if ([...where.keys()].every((c) => get(c) === "")) continue;
    const errors: string[] = [];
    const money = (c: Column, what: string): number => {
      const t = get(c).replace(/^rs\.?\s*/i, "").replace(/\/-$/, "");
      if (t === "") return 0;
      const v = parseRupees(t);
      if (v === null) errors.push(`${what} "${get(c)}" is not an amount in rupees`);
      return v ?? 0;
    };
    const mrp = money("mrp", "MRP"), price = money("price", "Selling price"), units: ImportProduct["units"] = [];
    for (const [name, holds, rate] of [["Box", "box_holds", "box_price"], ["Carton", "carton_holds", "carton_price"]] as const) {
      const sale_price = money(rate, `${name} price`);
      if (get(holds) === "") { if (get(rate) !== "") errors.push(`Enter how many pieces are in one ${name.toLowerCase()}`); continue; }
      const factor = parseQty(get(holds));
      if (factor === null) errors.push(`Pieces in ${name.toLowerCase()} "${get(holds)}" is not a number`);
      else units.push({ name, factor_m: factor, sale_price });
    }
    const name = get("name"), hsn = get("hsn").replace(/[\s.]/g, ""), gstText = get("gst"), gst = gstText === "" ? null : parseGst(gstText);
    const hsnCode = hsn || ICE_CREAM_HSN, rateBp = gst ?? (gstText === "" && hsnCode.startsWith("2105") ? ICE_CREAM_GST_BP : null);
    if (name === "") errors.push("There is no product name");
    if (hsn !== "" && !/^\d{4,8}$/.test(hsn)) errors.push(`HSN code "${get("hsn")}" should be 4 to 8 digits`);
    if (gstText !== "" && gst === null) errors.push(`GST "${gstText}" is not a percentage`);
    // A cell formatted as a percentage in Excel holds 0.18 for 18%.
    else if (gst !== null && gst > 0 && gst < 100 && !gstText.includes("%")) errors.push(`GST reads as ${gstText}%. Type ${Number((Number(gstText) * 100).toFixed(2))} if you mean ${Number((Number(gstText) * 100).toFixed(2))}%`);
    lines.push({
      row: i + 1, label: [get("brand"), name, get("pack_size")].filter(Boolean).join(" ") || "(no name)", error: errors.length ? errors.join(". ") : null,
      product: errors.length ? null : {
        name, brand: get("brand"), category: get("category"), flavour: get("flavour"), pack_size: get("pack_size"), sku: get("sku"), barcode: get("barcode"), hsn_code: hsnCode,
        tax_rate_bp: rateBp ?? 0, gst_pending: opts.gst && rateBp === null, mrp: mrp || null, price_includes_tax: opts.includesTax, base_unit: get("unit") || "pcs", qty_decimals: 0,
        // A list never carries stock or expiry dates.
        track_expiry: false, low_stock_m: 0, description: "", is_active: true, base_price: price, units, default_sale_unit: null, default_purchase_unit: null,
      },
    });
  }
  if (lines.length === 0) throw new Error("There are no products under the headings.");
  if (lines.length > 1000) throw new Error("Add at most 1,000 products at a time.");
  return { lines, ignored };
}
