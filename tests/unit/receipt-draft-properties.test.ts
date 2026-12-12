/**
 * Seeded checks of the scanned-receipt normalizer: a clean reading is never
 * changed, and a single look-alike digit misread (in both the unit price and
 * the line total, so only the printed subtotal can tell) is either repaired to
 * exactly the printed value or left unreconciled for the person to fix. It is
 * never "repaired" into a different wrong number that happens to add up.
 */
import { describe, expect, it } from "vitest";
import { ReceiptDraftNormalizer, type RawReceiptReading } from "@/domain/receipt/ReceiptDraftNormalizer";

function rng(seed: number) {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  return { int: (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), next };
}
const fmt = (c: bigint) => `${(c / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${(c % 100n).toString().padStart(2, "0")}`;
const LOOKALIKE: Record<string, string> = { "0": "86", "1": "7", "3": "85", "5": "638", "6": "580", "7": "1", "8": "3605" };

function cleanReceipt(r: ReturnType<typeof rng>) {
  const lines = Array.from({ length: r.int(1, 10) }, (_, k) => {
    const quantity = r.int(1, 4);
    const unit = BigInt(r.int(1000, 99_999));
    return { label: `Item ${k}`, quantity, unit, total: unit * BigInt(quantity) };
  });
  const gross = lines.reduce((a, l) => a + l.total, 0n);
  const discount = r.next() < 0.3 ? BigInt(r.int(0, Number(gross / 5n))) : 0n;
  const service = r.next() < 0.5 ? (gross - discount) / 10n : 0n;
  const reading: RawReceiptReading = {
    isReceipt: true, merchant: "Kainan", itemsSubtotal: fmt(gross), unreadableNotes: [], otherCharges: [],
    lines: lines.map((l) => ({ label: l.label, quantity: l.quantity, unitPrice: fmt(l.unit), lineTotal: fmt(l.total) })),
    discounts: discount ? [{ label: "Promo", amount: fmt(discount), base: "gross" }] : [],
    serviceCharge: service ? fmt(service) : null,
    totalDue: fmt(gross - discount + service),
  };
  return { lines, reading };
}

describe("scanned receipt normalizer (properties)", () => {
  const normalizer = new ReceiptDraftNormalizer();

  it("leaves 1,000 clean readings exactly as printed", () => {
    const r = rng(41);
    for (let n = 0; n < 1000; n++) {
      const { lines, reading } = cleanReceipt(r);
      const d = normalizer.normalize(reading);
      expect(d.reconciled, `case ${n}`).toBe(true);
      expect(d.warnings, `case ${n}`).toEqual([]);
      expect(d.lines.map((l) => l.amount), `case ${n}`).toEqual(lines.map((l) => l.total));
    }
  });

  it("repairs one look-alike digit to the printed value or leaves it for the person, never a different wrong value", () => {
    const r = rng(42);
    let repaired = 0;
    let left = 0;
    for (let n = 0; n < 1500; n++) {
      const { lines, reading } = cleanReceipt(r);
      const k = r.int(0, lines.length - 1);
      const digits = lines[k].unit.toString();
      const pos = r.int(0, digits.length - 1);
      const options = LOOKALIKE[digits[pos]];
      if (!options) continue;
      const swap = options[r.int(0, options.length - 1)];
      if (pos === 0 && swap === "0") continue;
      const misread = BigInt(digits.slice(0, pos) + swap + digits.slice(pos + 1));
      const corrupted = { ...reading, lines: reading.lines.map((l, j) => (j === k ? { ...l, unitPrice: fmt(misread), lineTotal: fmt(misread * BigInt(lines[k].quantity)) } : l)) };
      const d = normalizer.normalize(corrupted);
      if (d.reconciled) {
        expect(d.lines.map((l) => l.amount), `case ${n}`).toEqual(lines.map((l) => l.total));
        expect(d.warnings.join(" "), `case ${n}`).toMatch(/look-alike digit/);
        repaired++;
      } else {
        expect(d.warnings.join(" "), `case ${n}`).toMatch(/printed subtotal/);
        left++;
      }
    }
    // Both paths are exercised.
    expect(repaired).toBeGreaterThan(100);
    expect(left).toBeGreaterThan(50);
  });
});
