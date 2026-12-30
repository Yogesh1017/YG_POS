// Bill arithmetic, used by the billing screen and by the core that saves the bill.
//
//   gross    = round(qty * unit_price)                      (paise, half up)
//   net      = gross - discount
//   same state:  CGST and SGST are the same amount, always. For each GST rate on the bill, each is
//                round(half the rate on the value of all its lines), shared out over those lines.
//       inclusive price:  taxable = net - cgst - sgst        exclusive price:  taxable = net
//   other state: IGST per line
//       inclusive price:  taxable = round(net * 100 / (100 + rate)),  igst = net - taxable
//       exclusive price:  taxable = net,                             igst = round(net * rate / 100)
//   bill total = sum(net + GST of the line), optionally rounded to the nearest rupee.
//   A paisa left over from making the halves equal goes into the taxable amount when prices include
//   GST, and into the round-off when they do not, so the bill total never depends on the split.
import { divRound } from "./money";

export interface LineInput {
  qtyMilli: number;
  unitPricePaise: number;
  discountPaise: number;
  /** percent * 100, e.g. 18% = 1800. Pass 0 for a business not registered for GST. */
  taxRateBp: number;
  priceIncludesTax: boolean;
}

export interface LineAmounts {
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  total: number;
}

export interface SaleTotals {
  lines: LineAmounts[];
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  roundOff: number;
  grand: number;
}

export function lineGross(qtyMilli: number, unitPricePaise: number): number {
  return divRound(BigInt(qtyMilli) * BigInt(unitPricePaise), 1000n);
}

/** The line on its own, with its GST in one amount. */
export function computeLine(line: LineInput, interstate: boolean): LineAmounts {
  if (!interstate) return computeSale([line], { interstate, roundOff: false }).lines[0];
  const gross = lineGross(line.qtyMilli, line.unitPricePaise);
  const discount = Math.min(Math.max(line.discountPaise, 0), gross);
  const net = gross - discount;
  let taxable: number;
  let tax: number;
  if (line.priceIncludesTax) {
    taxable = divRound(BigInt(net) * 10000n, BigInt(10000 + line.taxRateBp));
    tax = net - taxable;
  } else {
    taxable = net;
    tax = divRound(BigInt(net) * BigInt(line.taxRateBp), 10000n);
  }
  return { gross, discount, taxable, cgst: 0, sgst: 0, igst: tax, tax, total: taxable + tax };
}

/** Turns the GST of each line into equal CGST and SGST. Lines with the same rate and kind of price are worked out together. */
function splitInHalves(lines: LineInput[], computed: LineAmounts[]): void {
  const groups = new Map<string, number[]>();
  lines.forEach((l, i) => {
    const key = `${l.taxRateBp}/${l.priceIncludesTax}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  for (const group of groups.values()) {
    const { taxRateBp, priceIncludesTax } = lines[group[0]];
    // half the GST of a net amount = net * rate / per
    const rate = BigInt(taxRateBp), per = 2n * BigInt(priceIncludesTax ? 10000 + taxRateBp : 10000);
    const nets = group.map((i) => BigInt(computed[i].gross - computed[i].discount));
    const halves = nets.map((net) => Number((net * rate) / per));
    let left = divRound(nets.reduce((a, net) => a + net, 0n) * rate, per) - halves.reduce((a, h) => a + h, 0);
    const byRemainder = nets.map((net, g) => ({ g, rem: (net * rate) % per })).sort((a, b) => (a.rem === b.rem ? a.g - b.g : a.rem > b.rem ? -1 : 1));
    for (const { g } of byRemainder) {
      if (left <= 0) break;
      if (priceIncludesTax && nets[g] < BigInt(2 * (halves[g] + 1))) continue;   // a line of a paisa or two cannot hold it
      halves[g] += 1;
      left -= 1;
    }
    group.forEach((i, g) => {
      const l = computed[i], net = Number(nets[g]), tax = 2 * halves[g];
      l.taxable = priceIncludesTax ? net - tax : net;
      l.cgst = l.sgst = halves[g];
      l.igst = 0;
      l.tax = tax;
      l.total = l.taxable + tax;
    });
  }
}

export function computeSale(lines: LineInput[], opts: { interstate: boolean; roundOff: boolean }): SaleTotals {
  const computed = lines.map((l) => computeLine(l, true));
  const sum = (k: keyof LineAmounts) => computed.reduce((a, l) => a + l[k], 0);
  // The bill total comes from each line with its GST in one amount, before that is split in two.
  const billed = sum("total");
  if (!opts.interstate) splitInHalves(lines, computed);
  // nearest rupee, half up (totals are never negative)
  const grand = opts.roundOff ? Math.floor((billed + 50) / 100) * 100 : billed;
  return {
    lines: computed,
    gross: sum("gross"),
    discount: sum("discount"),
    taxable: sum("taxable"),
    cgst: sum("cgst"),
    sgst: sum("sgst"),
    igst: sum("igst"),
    tax: sum("tax"),
    roundOff: grand - sum("total"),
    grand,
  };
}

/**
 * Spread a bill-level discount across lines in proportion to each line's
 * remaining value, so tax is charged on the discounted value of every item.
 * Uses largest-remainder so the parts always add up to exactly the discount.
 */
export function distributeDiscount(lineValues: number[], discount: number): number[] {
  const total = lineValues.reduce((a, v) => a + v, 0);
  const d = Math.min(Math.max(discount, 0), total);
  if (total === 0 || d === 0) return lineValues.map(() => 0);
  const exact = lineValues.map((v) => (BigInt(v) * BigInt(d)) / BigInt(total));
  const parts = exact.map(Number);
  let left = d - parts.reduce((a, v) => a + v, 0);
  const order = lineValues
    .map((v, i) => ({ i, rem: (BigInt(v) * BigInt(d)) % BigInt(total) }))
    .sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const { i } of order) {
    if (left <= 0) break;
    if (parts[i] < lineValues[i]) {
      parts[i] += 1;
      left -= 1;
    }
  }
  return parts;
}
