import { describe, expect, it } from "vitest";
import { computeLine, computeSale, distributeDiscount, lineGross } from "@/lib/tax";
import { parseQty, parseRupees, formatINR, divRound } from "@/lib/money";
import { isValidGstin } from "@/lib/gst";

describe("money parsing and formatting", () => {
  it("parses rupees to paise without float error", () => {
    expect(parseRupees("1,250.50")).toBe(125050);
    expect(parseRupees("0.1")).toBe(10);
    expect(parseRupees("19.99")).toBe(1999);
    expect(parseRupees(".5")).toBe(50);
    expect(parseRupees("12.345")).toBeNull();
    expect(parseRupees("-5")).toBeNull();
    expect(parseRupees("abc")).toBeNull();
    expect(parseRupees("")).toBeNull();
  });
  it("parses quantities to thousandths", () => {
    expect(parseQty("1")).toBe(1000);
    expect(parseQty("0.250")).toBe(250);
    expect(parseQty("2.5")).toBe(2500);
    expect(parseQty("0")).toBeNull();
    expect(parseQty("1.2345")).toBeNull();
  });
  it("formats with Indian grouping", () => {
    expect(formatINR(12345650)).toBe("₹1,23,456.50");
    expect(formatINR(-500)).toBe("-₹5.00");
  });
  it("rounds half up", () => {
    expect(divRound(5n, 10n)).toBe(1);
    expect(divRound(4n, 10n)).toBe(0);
    expect(divRound(15n, 10n)).toBe(2);
  });
});

describe("line tax", () => {
  it("GST-inclusive price: ₹118 at 18% is ₹100 + ₹9 CGST + ₹9 SGST", () => {
    const l = computeLine({ qtyMilli: 1000, unitPricePaise: 11800, discountPaise: 0, taxRateBp: 1800, priceIncludesTax: true }, false);
    expect(l).toMatchObject({ gross: 11800, taxable: 10000, cgst: 900, sgst: 900, igst: 0, total: 11800 });
  });
  it("GST-exclusive price: ₹100 at 18% totals ₹118", () => {
    const l = computeLine({ qtyMilli: 1000, unitPricePaise: 10000, discountPaise: 0, taxRateBp: 1800, priceIncludesTax: false }, false);
    expect(l).toMatchObject({ taxable: 10000, tax: 1800, cgst: 900, sgst: 900, total: 11800 });
  });
  it("inter-state supply charges IGST only", () => {
    const l = computeLine({ qtyMilli: 2000, unitPricePaise: 5000, discountPaise: 0, taxRateBp: 1200, priceIncludesTax: false }, true);
    expect(l).toMatchObject({ cgst: 0, sgst: 0, igst: 1200, total: 11200 });
  });
  it("CGST and SGST are equal even when the tax has an odd paisa", () => {
    const l = computeLine({ qtyMilli: 1000, unitPricePaise: 1010, discountPaise: 0, taxRateBp: 500, priceIncludesTax: false }, false);
    expect(l).toMatchObject({ taxable: 1010, cgst: 25, sgst: 25, total: 1060 }); // half of 5% of 10.10 = 25.25 paise
  });
  it("discount reduces the taxable value", () => {
    const l = computeLine({ qtyMilli: 1000, unitPricePaise: 10000, discountPaise: 1000, taxRateBp: 1800, priceIncludesTax: false }, false);
    expect(l).toMatchObject({ gross: 10000, discount: 1000, taxable: 9000, tax: 1620, total: 10620 });
  });
  it("weighed goods: 0.375 kg at ₹249.99", () => {
    expect(lineGross(375, 24999)).toBe(9375); // 93.74625 -> 93.75
  });
  it("zero-rated and non-GST lines carry no tax", () => {
    const l = computeLine({ qtyMilli: 3000, unitPricePaise: 3333, discountPaise: 0, taxRateBp: 0, priceIncludesTax: true }, false);
    expect(l).toMatchObject({ taxable: 9999, tax: 0, total: 9999 });
  });
});

describe("bill totals", () => {
  const lines = [
    { qtyMilli: 1000, unitPricePaise: 4999, discountPaise: 0, taxRateBp: 500, priceIncludesTax: true },
    { qtyMilli: 2000, unitPricePaise: 12050, discountPaise: 0, taxRateBp: 1800, priceIncludesTax: true },
  ];
  it("rounds the bill to the nearest rupee and reports the round-off", () => {
    const t = computeSale(lines, { interstate: false, roundOff: true });
    expect(t.taxable + t.tax).toBe(29099);
    expect(t.grand).toBe(29100);
    expect(t.roundOff).toBe(1);
  });
  it("keeps paise when round-off is disabled", () => {
    const t = computeSale(lines, { interstate: false, roundOff: false });
    expect(t.grand).toBe(29099);
    expect(t.roundOff).toBe(0);
  });
  const inclusive = (rows: number[][], taxRateBp = 500) => rows.map(([q, r]) => ({ qtyMilli: q * 1000, unitPricePaise: Math.round(r * 100), discountPaise: 0, taxRateBp, priceIncludesTax: true }));
  it("long and short bills: GST is worked out on the value of the bill, and both halves are the same", () => {
    const rows = [[1, 40], [3, 60], [5, 75], [2, 80], [4, 120], [1, 82.5], [3, 150], [5, 200], [2, 40], [4, 60], [1, 75], [3, 80], [5, 120], [2, 82.5], [4, 150], [1, 200], [3, 40], [5, 60], [2, 75], [4, 80], [1, 120], [3, 82.5], [5, 150], [2, 200]];
    expect(computeSale(inclusive(rows), { interstate: false, roundOff: true })).toMatchObject({ taxable: 702380, cgst: 17560, sgst: 17560, roundOff: 0, grand: 737500 });
    expect(computeSale(inclusive([[2, 40], [1, 60], [3, 75], [2, 80], [1, 120], [4, 82.5], [1, 150], [2, 200]]), { interstate: false, roundOff: true })).toMatchObject({ taxable: 145238, cgst: 3631, sgst: 3631, roundOff: 0, grand: 152500 });
  });
  it("one line of every value up to ₹1,200, at every GST rate: equal halves, and the parts add up to the bill", () => {
    let wrong = 0;
    for (const taxRateBp of [0, 25, 300, 500, 1200, 1800, 2800, 4000]) for (const priceIncludesTax of [true, false]) for (let paise = 0; paise <= 120000; paise += paise < 3000 ? 1 : 7) {
      const line = { qtyMilli: 1000, unitPricePaise: paise, discountPaise: 0, taxRateBp, priceIncludesTax };
      const t = computeSale([line], { interstate: false, roundOff: true }), i = computeSale([line], { interstate: true, roundOff: true });
      if (t.cgst !== t.sgst || t.taxable < 0 || t.taxable + t.cgst + t.sgst + t.roundOff !== t.grand || t.grand !== i.grand) wrong++;
    }
    expect(wrong).toBe(0);
  });
  it("20,000 random bills: equal on every line, rate and bill; the total is what it was before the split", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const problems: string[] = [];
    for (let n = 0; n < 20000; n++) {
      const same = rnd(3) > 0, inc = rnd(2) === 1;
      const bill = Array.from({ length: 1 + rnd(30) }, () => {
        const l = { qtyMilli: rnd(4) ? (1 + rnd(48)) * 1000 : 1 + rnd(5000), unitPricePaise: rnd(20) ? rnd(200000) : rnd(4), discountPaise: rnd(4) ? 0 : rnd(3000), taxRateBp: same ? 500 : [0, 500, 1200, 1800, 2800][rnd(5)], priceIncludesTax: same ? inc : rnd(2) === 1 };
        return l;
      });
      const roundOff = rnd(4) > 0, t = computeSale(bill, { interstate: false, roundOff });
      const before = bill.reduce((a, l) => a + computeLine(l, true).total, 0), grand = roundOff ? Math.floor((before + 50) / 100) * 100 : before;
      const bad = (what: string) => problems.push(`${what}: ${JSON.stringify(bill)}`);
      if (t.lines.some((l) => l.cgst !== l.sgst || l.taxable < 0 || l.taxable + l.cgst + l.sgst !== l.total)) bad("line");
      if (t.cgst !== t.sgst || t.igst !== 0) bad("halves");
      if (t.taxable + t.cgst + t.sgst + t.roundOff !== t.grand) bad("sum");
      if (t.grand !== grand) bad("total changed");
      if (bill.every((l) => l.priceIncludesTax) && t.roundOff !== grand - before) bad("round-off changed though prices include GST");
      if (Math.abs(t.roundOff) > (roundOff ? 50 : 0) + bill.length) bad("round-off too large");
    }
    expect(problems.slice(0, 3)).toEqual([]);
  });
  it("parts always add up: taxable + cgst + sgst + igst + roundOff = grand", () => {
    const t = computeSale(lines, { interstate: false, roundOff: true });
    expect(t.taxable + t.cgst + t.sgst + t.igst + t.roundOff).toBe(t.grand);
  });
});

describe("bill discount distribution", () => {
  it("splits proportionally and sums exactly", () => {
    const parts = distributeDiscount([10000, 20000, 3333], 1000);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(parts).toEqual([300, 600, 100]);
  });
  it("never discounts more than the bill", () => {
    expect(distributeDiscount([500, 500], 5000)).toEqual([500, 500]);
  });
  it("handles empty and zero bills", () => {
    expect(distributeDiscount([], 100)).toEqual([]);
    expect(distributeDiscount([0, 0], 100)).toEqual([0, 0]);
  });
});

describe("GSTIN validation", () => {
  it("accepts a GSTIN with a correct check digit and rejects a wrong one", () => {
    expect(isValidGstin("27AAPFU0939F1ZV")).toBe(true);
    expect(isValidGstin("27AAPFU0939F1ZA")).toBe(false);
    expect(isValidGstin("27AAPFU0939F1Z")).toBe(false);
  });
});
