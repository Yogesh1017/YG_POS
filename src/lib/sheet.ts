// Reads the first sheet of an Excel (.xlsx) or CSV file into rows of text. Nothing is run: formulas
// are ignored and only the values Excel saved are used. No library is needed; an .xlsx file is a zip
// of XML files, and the browser can unpack those itself.
const MAX_FILE = 5 * 1024 * 1024, MAX_UNPACKED = 40 * 1024 * 1024, MAX_COLUMNS = 100, MAX_ROWS = 5000;

const damaged = () => new Error("This file could not be read. Open it in Excel, save it again as .xlsx, and try once more.");

/** Unpack one zip entry, stopping as soon as it grows past what a product list could need. */
async function inflate(data: Uint8Array<ArrayBuffer>, budget: { left: number }): Promise<string> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + decoder.decode();
    budget.left -= value.length;
    if (budget.left < 0) { void reader.cancel(); throw new Error("This file is too large to be a product list."); }
    out += decoder.decode(value, { stream: true });
  }
}

/** Files inside a zip, by name. Each is unpacked only when it is asked for. */
function openZip(bytes: Uint8Array<ArrayBuffer>): (name: string) => Promise<string | null> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw damaged();
  const entries = new Map<string, { method: number; size: number; at: number }>();
  let p = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    if (v.getUint32(p, true) !== 0x02014b50) throw damaged();
    const nameLen = v.getUint16(p + 28, true);
    entries.set(new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen)), { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  const budget = { left: MAX_UNPACKED };
  return async (name) => {
    const e = entries.get(name);
    if (!e) return null;
    if (v.getUint32(e.at, true) !== 0x04034b50) throw damaged();
    const from = e.at + 30 + v.getUint16(e.at + 26, true) + v.getUint16(e.at + 28, true);
    const data = bytes.slice(from, from + e.size);
    if (e.method === 0) return new TextDecoder().decode(data);
    if (e.method === 8) return inflate(data, budget);
    throw damaged();
  };
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string): string => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex: string, dec: string, name: string) => {
  if (name) return NAMED[name] ?? all;
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? decode(m[2] ?? m[3] ?? "") : null;
};
/** The text of a cell or shared string: every <t>, without the pronunciation hints (<rPh>) some files carry. */
const textOf = (xml: string): string => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "").matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => decode(m[1])).join("");
/** Excel stores 8901234567890 as 8.90123456789E12 and 10.1 as 10.1000000000000001. */
const numberText = (s: string): string => {
  const n = Number(s);
  if (s.trim() === "" || !Number.isFinite(n)) return s;
  return Number.isInteger(n) && Math.abs(n) < 1e15 ? n.toFixed(0) : String(Number(n.toPrecision(12)));
};
const columnOf = (ref: string): number => [...(/^[A-Z]+/.exec(ref)?.[0] ?? "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readXlsx(bytes: Uint8Array<ArrayBuffer>): Promise<string[][]> {
  const file = openZip(bytes);
  const book = await file("xl/workbook.xml"), rels = await file("xl/_rels/workbook.xml.rels");
  if (!book || !rels) throw damaged();
  // The first sheet that is not hidden.
  const sheet = [...book.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map((m) => m[0]).find((t) => !/hidden/i.test(attr(t, "state") ?? ""));
  const id = sheet && /\s\w+:id\s*=\s*["']([^"']+)["']/.exec(sheet)?.[1];
  const rel = [...rels.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)].map((m) => m[0]).find((t) => attr(t, "Id") === id);
  const target = rel && attr(rel, "Target");
  if (!target) throw damaged();
  const xml = await file(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  if (xml === null) throw damaged();
  const shared = [...((await file("xl/sharedStrings.xml")) ?? "").matchAll(/<(?:\w+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => textOf(m[1]));

  const rows: string[][] = [];
  for (const r of xml.matchAll(/<(?:\w+:)?row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const at = Number(attr(r[1] ?? "", "r") ?? rows.length + 1) - 1;
    if (!(at >= 0) || at >= MAX_ROWS) throw new Error(`This sheet has more than ${MAX_ROWS} rows. Keep only the products in it.`);
    while (rows.length < at) rows.push([]);
    const cells: string[] = [];
    for (const c of (r[2] ?? "").matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = attr(c[1] ?? "", "r"), type = attr(c[1] ?? "", "t"), inner = c[2] ?? "";
      const col = ref ? columnOf(ref) : cells.length;
      if (col < 0 || col >= MAX_COLUMNS) continue;
      const raw = decode(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1] ?? "");
      while (cells.length < col) cells.push("");
      cells[col] = (type === "s" ? shared[Number(raw)] ?? "" : type === "inlineStr" ? textOf(inner) : type === "str" || type === "e" ? raw : type === "b" ? (raw === "1" ? "yes" : "no") : numberText(raw)).trim();
    }
    rows[at] = cells;
  }
  return rows;
}

/** CSV with commas, semicolons or tabs, quoted fields, and any line ending. */
export function readCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, "");
  const first = s.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const endRow = () => {
    row.push(cell.trim()); rows.push(row); row = []; cell = "";
    if (rows.length > MAX_ROWS) throw new Error(`This file has more than ${MAX_ROWS} rows. Keep only the products in it.`);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (c === sep) { row.push(cell.trim()); cell = ""; }
    else if (c === "\n") endRow();
    else if (c !== "\r") cell += c;
  }
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

export async function readSheet(data: ArrayBuffer): Promise<string[][]> {
  if (data.byteLength > MAX_FILE) throw new Error("This file is larger than 5 MB. Keep only the product list in it.");
  const bytes = new Uint8Array(data);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("This is an old .xls file, or it has a password. In Excel use Save As, choose Excel Workbook (.xlsx) without a password, and pick that file.");
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try { return await readXlsx(bytes); }
    catch (e) { throw e instanceof RangeError || e instanceof TypeError ? damaged() : e; }
  }
  if (bytes.subarray(0, 1000).includes(0)) throw damaged();
  try { return readCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch (e) { if (e instanceof TypeError) return readCsv(new TextDecoder("windows-1252").decode(bytes)); throw e; }
}
