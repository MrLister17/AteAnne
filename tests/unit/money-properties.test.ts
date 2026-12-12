/**
 * Property-style checks of the money rules on thousands of seeded random
 * receipts and events. Every run uses the same seeds, so a failure always
 * reproduces: the message names the seed and case number.
 *
 * Invariants (docs/financial-rules.md):
 *  - every line, discount and charge is split exactly (Σ shares = amount);
 *  - Σ member totals = payable, and nobody's share is negative;
 *  - a line share is within one centavo of the exact rational share;
 *  - an equal receipt gives everyone payable ÷ n, ±1 centavo;
 *  - converting to the settle-up currency keeps Σ funding = Σ cost;
 *  - the settlement plan zeroes every balance, only debtor → creditor, at most n − 1 edges;
 *  - confirmed transfers are applied once, and a correction keeps confirmed money;
 *  - everything is deterministic.
 */
import { describe, expect, it } from "vitest";
import { LargestRemainderAllocator } from "@/domain/allocation/LargestRemainderAllocator";
import { Fraction } from "@/domain/money/Fraction";
import { ReceiptCalculator } from "@/domain/receipt/ReceiptCalculator";
import { ReceiptConverter } from "@/domain/receipt/ReceiptConverter";
import { EventLedger } from "@/domain/event/EventLedger";
import { SettlementPlanner } from "@/domain/settlement/SettlementPlanner";
import { CorrectionLedger, type ConfirmedTransfer } from "@/domain/settlement/CorrectionLedger";
import { PaymentLedger, type LedgerReport } from "@/domain/payments/PaymentLedger";
import { ForeignPayment } from "@/domain/payments/ForeignPayment";
import { Decimal, ExchangeRate } from "@/domain/fx/ExchangeRate";
import { EqualReceiptSplit } from "@/domain/receipt/EqualReceiptSplit";
import type { AdjustmentInput, LineInput, MemberReceiptShare, ReceiptInput } from "@/domain/receipt/types";

/** mulberry32: small, fast, seeded. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const big = (lo: bigint, hi: bigint) => lo + BigInt(Math.floor(next() * Number(hi - lo + 1n)));
  const pick = <T,>(xs: readonly T[]) => xs[int(0, xs.length - 1)];
  const chance = (p: number) => next() < p;
  return { next, int, big, pick, chance };
}
type Rng = ReturnType<typeof rng>;

const sumMap = (m: ReadonlyMap<string, bigint>) => [...m.values()].reduce((a, b) => a + b, 0n);
const abs = (x: Fraction) => (x.isNegative() ? new Fraction(-x.num, x.den) : x);
const ONE = new Fraction(1n);
const members = (n: number) => Array.from({ length: n }, (_, i) => `m${String(i).padStart(2, "0")}`);

/** A line amount from one of several regimes: tiny, ordinary, or huge. */
function amount(r: Rng): bigint {
  const regime = r.int(0, 9);
  if (regime === 0) return r.big(0n, 5n);
  if (regime === 1) return r.big(1_000_000n, 20_000_000n);
  return r.big(1n, 500_000n);
}

/**
 * A random, valid, fully claimed receipt. Some members opt out of everything;
 * at least one claims each positive line.
 */
function randomReceipt(r: Rng, roster: string[], id = "r1"): ReceiptInput {
  const eaters = roster.filter(() => r.chance(0.8));
  if (!eaters.length) eaters.push(r.pick(roster));
  const lines: LineInput[] = Array.from({ length: r.int(1, 8) }, (_, i) => {
    const units = r.chance(0.35);
    const quantity = units ? r.int(1, 6) : 1;
    const claims: { memberId: string; units: number }[] = [];
    if (units) {
      for (let u = 0; u < quantity; u++) {
        const m = r.pick(eaters);
        const c = claims.find((x) => x.memberId === m);
        if (c) c.units++;
        else claims.push({ memberId: m, units: 1 });
      }
    } else {
      for (const m of eaters) if (r.chance(0.6)) claims.push({ memberId: m, units: 1 });
      if (!claims.length) claims.push({ memberId: r.pick(eaters), units: 1 });
    }
    return { id: `${id}l${i}`, position: i, label: `L${i}`, quantity, amount: amount(r), mode: units ? "UNITS" : "SHARED", claims };
  });
  const gross = lines.reduce((a, l) => a + l.amount, 0n);
  const adjustments: AdjustmentInput[] = [];
  const scope = (): "ALL" | string[] => (r.chance(0.5) ? "ALL" : lines.filter(() => r.chance(0.5)).map((l) => l.id));
  const scopeValue = (s: "ALL" | string[]) => (s === "ALL" ? gross : lines.filter((l) => s.includes(l.id)).reduce((a, l) => a + l.amount, 0n));
  // At most one discount so the remaining base is always enough; up to 50% of its scope.
  if (r.chance(0.5)) {
    const s = scope();
    const base = scopeValue(s);
    if (base > 0n) adjustments.push({ id: `${id}d`, position: 0, kind: "DISCOUNT", label: "Disc", amount: r.big(0n, base / 2n), eligibleLineIds: s });
  }
  for (const kind of ["SERVICE", "CHARGE"] as const) {
    if (!r.chance(0.5)) continue;
    const s = scope();
    // Charges need positive post-discount spending; keep it simple by charging ALL lines when the discount could zero a scope.
    const safe = adjustments.length ? "ALL" : s;
    if (scopeValue(safe) === 0n) continue;
    adjustments.push({ id: `${id}${kind[0]}`, position: adjustments.length, kind, label: kind, amount: r.big(0n, 2_000_000n), eligibleLineIds: safe });
  }
  const discounts = adjustments.filter((a) => a.kind === "DISCOUNT").reduce((a, x) => a + x.amount, 0n);
  const charges = adjustments.filter((a) => a.kind !== "DISCOUNT").reduce((a, x) => a + x.amount, 0n);
  return { id, label: id, payerId: r.pick(roster), payable: gross - discounts + charges, lines, adjustments };
}

/** Assert every component conserves and no share is negative; return the shares. */
function checkReceipt(receipt: ReceiptInput, roster: string[], where: string): Map<string, MemberReceiptShare> {
  const result = new ReceiptCalculator().calculate(receipt, roster);
  if (!result.ok) throw new Error(`${where}: ${result.issues.map((i) => i.code).join(",")}`);
  const shares = [...result.shares.values()];
  let total = 0n;
  for (const s of shares) {
    expect(s.total, where).toBeGreaterThanOrEqual(0n);
    expect(s.itemsGross - s.discountTotal + s.chargeTotal, where).toBe(s.total);
    for (const v of [...s.lineShares.values(), ...s.discountShares.values(), ...s.chargeShares.values()]) expect(v, where).toBeGreaterThanOrEqual(0n);
    total += s.total;
  }
  expect(total, where).toBe(receipt.payable);
  for (const line of receipt.lines) {
    expect(shares.reduce((a, s) => a + (s.lineShares.get(line.id) ?? 0n), 0n), where).toBe(line.amount);
  }
  for (const adj of receipt.adjustments) {
    const got = shares.reduce((a, s) => a + (adj.kind === "DISCOUNT" ? s.discountShares.get(adj.id) ?? 0n : s.chargeShares.get(adj.id) ?? 0n), 0n);
    expect(got, where).toBe(adj.amount);
  }
  return result.shares;
}

describe("largest remainder allocation (properties)", () => {
  const alloc = new LargestRemainderAllocator();

  it("conserves, stays within one centavo of exact, and is deterministic (1,200 cases)", () => {
    const r = rng(1);
    for (let n = 0; n < 1200; n++) {
      const where = `seed 1 case ${n}`;
      const total = n % 10 === 0 ? r.big(0n, 3n) : n % 10 === 1 ? 10n ** BigInt(r.int(12, 30)) + r.big(0n, 999n) : r.big(0n, 100_000_000n);
      const k = r.int(1, 50);
      const entries = Array.from({ length: k }, (_, i) => ({
        key: `k${i}`,
        weight: r.chance(0.2) ? new Fraction(BigInt(r.int(0, 7)), BigInt(r.int(1, 9))) : BigInt(r.chance(0.2) ? 0 : r.int(1, 1000)),
      }));
      if (entries.every((e) => Fraction.from(e.weight).isZero())) entries[0].weight = 1n;
      const out = alloc.allocate(total, entries);
      expect(sumMap(out), where).toBe(total);
      const basis = entries.reduce((a, e) => a.plus(Fraction.from(e.weight)), Fraction.ZERO);
      for (const e of entries) {
        const got = out.get(e.key)!;
        expect(got >= 0n, where).toBe(true);
        const exact = new Fraction(total).times(Fraction.from(e.weight)).dividedBy(basis);
        expect(abs(new Fraction(got).minus(exact)).compare(ONE), where).toBeLessThan(0);
        if (Fraction.from(e.weight).isZero()) expect(got, where).toBe(0n);
      }
      expect([...alloc.allocate(total, entries)], where).toEqual([...out]);
    }
  });

  it("equal weights: earlier entries get the extra centavos, never a later one", () => {
    const r = rng(2);
    for (let n = 0; n < 500; n++) {
      const k = r.int(1, 50);
      const total = r.big(0n, 10_000n);
      const out = [...alloc.allocate(total, members(k).map((key) => ({ key, weight: 1 }))).values()];
      for (let i = 1; i < k; i++) expect(out[i - 1] >= out[i]).toBe(true);
      expect(out[0] - out[k - 1] <= 1n).toBe(true);
    }
  });

  it("scaling every weight by the same factor changes nothing", () => {
    const r = rng(3);
    for (let n = 0; n < 500; n++) {
      const entries = members(r.int(1, 12)).map((key) => ({ key, weight: BigInt(r.int(1, 99)) }));
      const factor = BigInt(r.int(2, 1000));
      const total = r.big(0n, 1_000_000n);
      expect([...alloc.allocate(total, entries.map((e) => ({ key: e.key, weight: e.weight * factor })))]).toEqual([...alloc.allocate(total, entries)]);
    }
  });

  it("rejects bad input instead of guessing", () => {
    expect(() => alloc.allocate(1n, [{ key: "a", weight: 0 }])).toThrow(/zero basis/);
    expect(() => alloc.allocate(-1n, [{ key: "a", weight: 1 }])).toThrow();
    expect(() => alloc.allocate(1n, [{ key: "a", weight: 0.5 }])).toThrow();
    expect(() => alloc.allocate(1n, [{ key: "a", weight: -1 }])).toThrow();
    expect(() => alloc.allocate(1n, [{ key: "a", weight: 1 }, { key: "a", weight: 1 }])).toThrow(/Duplicate/);
    expect(() => alloc.allocate(1 as unknown as bigint, [{ key: "a", weight: 1 }])).toThrow();
    expect([...alloc.allocate(0n, [{ key: "a", weight: 0 }])]).toEqual([["a", 0n]]);
    expect([...alloc.allocate(0n, [])]).toEqual([]);
  });
});

describe("receipts (properties)", () => {
  it("random receipts conserve every component and never go negative (800 cases)", () => {
    const r = rng(10);
    for (let n = 0; n < 800; n++) {
      const roster = members(n % 50 === 0 ? 50 : r.int(1, 12));
      const receipt = randomReceipt(r, roster);
      const shares = checkReceipt(receipt, roster, `seed 10 case ${n}`);
      // Line shares are a single largest-remainder step: within one centavo of exact.
      for (const line of receipt.lines) {
        const W = line.claims.reduce((a, c) => a + BigInt(line.mode === "SHARED" ? 1 : c.units), 0n);
        for (const c of line.claims) {
          const exact = new Fraction(line.amount * BigInt(line.mode === "SHARED" ? 1 : c.units), W);
          const got = shares.get(c.memberId)!.lineShares.get(line.id)!;
          expect(abs(new Fraction(got).minus(exact)).compare(ONE), `seed 10 case ${n}`).toBeLessThan(0);
        }
      }
      // Someone who claimed nothing pays nothing.
      const claimed = new Set(receipt.lines.flatMap((l) => l.claims.map((c) => c.memberId)));
      for (const m of roster) if (!claimed.has(m)) expect(shares.get(m)!.total).toBe(0n);
    }
  });

  it("is deterministic and independent of the order lines and adjustments are listed in", () => {
    const r = rng(11);
    const calc = new ReceiptCalculator();
    for (let n = 0; n < 300; n++) {
      const roster = members(r.int(2, 9));
      const receipt = randomReceipt(r, roster);
      const a = calc.calculate(receipt, roster);
      const shuffled: ReceiptInput = { ...receipt, lines: [...receipt.lines].reverse(), adjustments: [...receipt.adjustments].reverse() };
      const b = calc.calculate(shuffled, roster);
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) for (const m of roster) expect(b.shares.get(m)!.total, `case ${n}`).toBe(a.shares.get(m)!.total);
    }
  });

  it("equal receipts give everyone payable ÷ n (±1 centavo) and conserve every component (400 cases)", () => {
    const r = rng(12);
    for (let n = 0; n < 400; n++) {
      const roster = members(r.int(1, 20));
      const base = randomReceipt(r, roster);
      const lines = base.lines.map((l) => ({ ...l, mode: "SHARED" as const, quantity: 1, claims: roster.map((memberId) => ({ memberId, units: 1 })) }));
      const receipt: ReceiptInput = { ...base, lines, equalSplit: { memberIds: roster } };
      const shares = checkReceipt(receipt, roster, `seed 12 case ${n}`);
      const totals = roster.map((m) => shares.get(m)!.total);
      const floor = receipt.payable / BigInt(roster.length);
      for (const t of totals) expect(t === floor || t === floor + 1n, `seed 12 case ${n}`).toBe(true);
      // Equal totals match the plain equal split exactly.
      expect(totals).toEqual([...new EqualReceiptSplit().totals(receipt.payable, roster).values()]);
    }
  });

  it("extreme receipts: one person, 50 people, one centavo, and the PHP 1,000,000 bound", () => {
    const one = members(1);
    const fifty = members(50);
    const shared = (id: string, amt: bigint, who: string[]): LineInput => ({ id, position: 0, label: id, quantity: 1, amount: amt, mode: "SHARED", claims: who.map((memberId) => ({ memberId, units: 1 })) });
    // One person pays everything, including a service charge.
    checkReceipt({ id: "a", label: "a", payerId: one[0], payable: 110n, lines: [shared("l", 100n, one)], adjustments: [{ id: "s", position: 0, kind: "SERVICE", label: "s", amount: 10n, eligibleLineIds: "ALL" }] }, one, "solo");
    // One centavo among 50: the first person in join order pays it.
    const cent = checkReceipt({ id: "b", label: "b", payerId: fifty[3], payable: 1n, lines: [shared("l", 1n, fifty)], adjustments: [] }, fifty, "cent");
    expect(cent.get(fifty[0])!.total).toBe(1n);
    expect(fifty.slice(1).every((m) => cent.get(m)!.total === 0n)).toBe(true);
    // The bound: PHP 1,000,000.00 with a one-centavo discount and service on 50 people.
    const max = checkReceipt({
      id: "c", label: "c", payerId: fifty[0], payable: 100_000_000n,
      lines: [shared("l1", 99_999_000n, fifty), { ...shared("l2", 1n, fifty.slice(0, 7)), position: 1 }],
      adjustments: [
        { id: "d", position: 0, kind: "DISCOUNT", label: "d", amount: 1n, eligibleLineIds: "ALL" },
        { id: "s", position: 1, kind: "SERVICE", label: "s", amount: 1000n, eligibleLineIds: ["l1"] },
      ],
    }, fifty, "bound");
    expect(sumMap(new Map([...max].map(([k, v]) => [k, v.total])))).toBe(100_000_000n);
    // Far beyond the bound, bigint math stays exact (no float, no overflow).
    const huge = 10n ** 25n + 7n;
    const h = checkReceipt({ id: "h", label: "h", payerId: fifty[0], payable: huge, lines: [shared("l", huge, fifty)], adjustments: [] }, fifty, "huge");
    expect(h.get(fifty[0])!.total - h.get(fifty[49])!.total <= 1n).toBe(true);
  });

  it("reports problems as issues instead of throwing", () => {
    const roster = members(3);
    const calc = new ReceiptCalculator();
    const line = (claims: string[]): LineInput => ({ id: "l", position: 0, label: "l", quantity: 1, amount: 300n, mode: "SHARED", claims: claims.map((memberId) => ({ memberId, units: 1 })) });
    const codes = (rec: ReceiptInput) => {
      const res = calc.calculate(rec, roster);
      return res.ok ? [] : res.issues.map((i) => i.code);
    };
    // Everyone opted out of a positive line.
    expect(codes({ id: "r", label: "r", payerId: "m00", payable: 300n, lines: [line([])], adjustments: [] })).toContain("LINE_UNALLOCATED");
    // Two discounts that together exceed the items they apply to.
    expect(codes({
      id: "r", label: "r", payerId: "m00", payable: 0n, lines: [line(["m00"])],
      adjustments: [
        { id: "d1", position: 0, kind: "DISCOUNT", label: "d1", amount: 200n, eligibleLineIds: "ALL" },
        { id: "d2", position: 1, kind: "DISCOUNT", label: "d2", amount: 200n, eligibleLineIds: ["l"] },
      ],
    })).toEqual(expect.arrayContaining(["RECONCILIATION_MISMATCH"]));
    const twoDiscounts = calc.calculate({
      id: "r", label: "r", payerId: "m00", payable: -100n, lines: [line(["m00"])],
      adjustments: [
        { id: "d1", position: 0, kind: "DISCOUNT", label: "d1", amount: 200n, eligibleLineIds: "ALL" },
        { id: "d2", position: 1, kind: "DISCOUNT", label: "d2", amount: 200n, eligibleLineIds: ["l"] },
      ],
    }, roster);
    expect(twoDiscounts.ok ? [] : twoDiscounts.issues.map((i) => i.code)).toEqual(["DISCOUNT_EXCEEDS_BASE"]);
    // A charge on items that a discount brought to zero.
    const zeroed = calc.calculate({
      id: "r", label: "r", payerId: "m00", payable: 50n, lines: [line(["m00"])],
      adjustments: [
        { id: "d", position: 0, kind: "DISCOUNT", label: "d", amount: 300n, eligibleLineIds: "ALL" },
        { id: "s", position: 1, kind: "SERVICE", label: "s", amount: 50n, eligibleLineIds: "ALL" },
      ],
    }, roster);
    expect(zeroed.ok ? [] : zeroed.issues.map((i) => i.code)).toEqual(["ZERO_BASIS_CHARGE"]);
    // Units over and under the quantity.
    const units = (n: number): ReceiptInput => ({ id: "r", label: "r", payerId: "m00", payable: 300n, lines: [{ id: "l", position: 0, label: "l", quantity: 2, amount: 300n, mode: "UNITS", claims: [{ memberId: "m00", units: n }] }], adjustments: [] });
    expect(codes(units(3))).toEqual(["UNITS_OVER_ALLOCATED"]);
    expect(codes(units(1))).toEqual(["UNITS_UNDER_ALLOCATED"]);
    // A free item nobody claimed is fine.
    expect(calc.calculate({ id: "r", label: "r", payerId: "m00", payable: 0n, lines: [{ ...line([]), amount: 0n }], adjustments: [] }, roster).ok).toBe(true);
  });
});

describe("events, conversion and settlement (properties)", () => {
  const fakeRates = [
    new ExchangeRate("THB", "PHP", Decimal.parse("1.625"), "2026-11-01"),
    new ExchangeRate("JPY", "PHP", Decimal.parse("0.38745"), "2026-11-01"),
    new ExchangeRate("USD", "PHP", Decimal.parse("58.123457"), "2026-11-01"),
    new ExchangeRate("IDR", "PHP", Decimal.parse("0.0035123"), "2026-11-01"),
    new ExchangeRate("KRW", "PHP", Decimal.parse("0.04"), "2026-11-01"),
  ];

  it("multi-receipt, mixed-currency events: Σ net = 0 and the plan zeroes every balance (500 cases)", () => {
    const r = rng(20);
    const ledger = new EventLedger();
    for (let n = 0; n < 500; n++) {
      const where = `seed 20 case ${n}`;
      const roster = members(r.int(1, 15));
      const receipts = Array.from({ length: r.int(1, 6) }, (_, i) => {
        const rec = randomReceipt(r, roster, `r${i}`);
        if (r.chance(0.3)) {
          const rate = r.pick(fakeRates);
          return { ...rec, conversion: { currency: rate.base, day: "2026-11-01", rate } };
        }
        return rec;
      });
      const calc = ledger.calculate(receipts, roster);
      if (!calc.ok) throw new Error(`${where}: ${calc.issues.map((i) => i.code)}`);
      expect(calc.positions.reduce((a, p) => a + p.net, 0n), where).toBe(0n);
      for (const st of calc.receipts) {
        expect(sumMap(st.settleShares), where).toBe(st.settlePayable);
        for (const v of st.settleShares.values()) expect(v >= 0n, where).toBe(true);
        if (st.rate) expect(st.settlePayable, where).toBe(st.rate.convert(st.payable));
        else expect(st.settlePayable, where).toBe(st.payable);
      }
      // Apply the plan: everyone ends at zero, edges are positive and debtor → creditor.
      const bal = new Map(calc.positions.map((p) => [p.memberId, p.net]));
      const nets = new Map(bal);
      expect(calc.edges.length, where).toBeLessThanOrEqual(Math.max(0, roster.length - 1));
      for (const e of calc.edges) {
        expect(e.amount > 0n, where).toBe(true);
        expect(nets.get(e.from)! < 0n && nets.get(e.to)! > 0n, where).toBe(true);
        bal.set(e.from, bal.get(e.from)! + e.amount);
        bal.set(e.to, bal.get(e.to)! - e.amount);
      }
      for (const v of bal.values()) expect(v, where).toBe(0n);
      expect(ledger.calculate(receipts, roster), where).toEqual(calc);
    }
  });

  it("converted shares stay within one minor unit of the exact converted share", () => {
    const r = rng(21);
    const conv = new ReceiptConverter();
    for (let n = 0; n < 500; n++) {
      const roster = members(r.int(1, 10));
      const receipt = randomReceipt(r, roster);
      const shares = checkReceipt(receipt, roster, `seed 21 case ${n}`);
      const rate = r.pick(fakeRates);
      const out = conv.convert(receipt.payable, shares, roster, rate);
      expect(sumMap(out.shares)).toBe(out.payable);
      if (receipt.payable === 0n) continue;
      for (const m of roster) {
        const exact = new Fraction(out.payable * shares.get(m)!.total, receipt.payable);
        expect(abs(new Fraction(out.shares.get(m)!).minus(exact)).compare(ONE), `seed 21 case ${n}`).toBeLessThan(0);
      }
    }
  });

  it("paying every edge in random partial payments leaves every balance at zero; pending and rejected count for nothing", () => {
    const r = rng(22);
    for (let n = 0; n < 500; n++) {
      const roster = members(r.int(2, 12));
      const nets = roster.map(() => r.big(-1_000_000n, 1_000_000n));
      nets[nets.length - 1] -= nets.reduce((a, b) => a + b, 0n);
      const balances = roster.map((m, i) => [m, nets[i]] as const);
      const edges = new SettlementPlanner().plan(balances).map((e, i) => ({ ...e, id: `e${i}` }));
      const reports: LedgerReport[] = [];
      let seq = 0;
      for (const e of edges) {
        let left = e.amount;
        while (left > 0n) {
          const part = r.chance(0.5) ? left : r.big(1n, left);
          // Noise that must not count: a pending report, a rejected one, a reversed confirmation.
          if (r.chance(0.2)) reports.push({ id: `x${seq++}`, edgeId: e.id, amount: part, status: "REJECTED", reversed: false });
          if (r.chance(0.2)) reports.push({ id: `x${seq++}`, edgeId: e.id, amount: part, status: "VERIFIED", reversed: true });
          reports.push({ id: `p${seq++}`, edgeId: e.id, amount: part, status: "VERIFIED", reversed: false });
          left -= part;
        }
      }
      const ledger = new PaymentLedger(edges, reports);
      expect(ledger.completionBlockers()).toEqual([]);
      for (const v of ledger.remainingNets(new Map(balances)).values()) expect(v).toBe(0n);
      // One extra pending report on a settled edge: capacity is zero, so it is refused.
      if (edges.length) expect(() => ledger.assertCanReport(edges[0].id, edges[0].from, 1n)).toThrow(/At most/);
    }
  });

  it("a correction keeps confirmed money: new remaining = corrected nets + confirmed transfers, applied once", () => {
    const r = rng(23);
    const ledger = new EventLedger();
    const correction = new CorrectionLedger();
    for (let n = 0; n < 400; n++) {
      const where = `seed 23 case ${n}`;
      const roster = members(r.int(2, 10));
      const first = ledger.calculate([randomReceipt(r, roster, "a"), randomReceipt(r, roster, "b")], roster);
      if (!first.ok) throw new Error(where);
      // Some of the first plan was paid and confirmed (partly), plus some cash between random people.
      const transfers: ConfirmedTransfer[] = first.edges.filter(() => r.chance(0.6)).map((e) => ({ from: e.from, to: e.to, amount: r.big(1n, e.amount) }));
      for (let i = 0; i < r.int(0, 3); i++) {
        const from = r.pick(roster);
        const to = r.pick(roster.filter((m) => m !== from));
        transfers.push({ from, to, amount: r.big(1n, 500_000n) });
      }
      // The bill is corrected: different receipts entirely.
      const corrected = ledger.calculate([randomReceipt(r, roster, "c")], roster);
      if (!corrected.ok) throw new Error(where);
      const raw = corrected.positions.map((p) => [p.memberId, p.net] as const);
      const remaining = correction.remaining(raw, transfers);
      expect([...remaining.values()].reduce((a, b) => a + b, 0n), where).toBe(0n);
      for (const [m, net] of raw) {
        const sent = transfers.filter((t) => t.from === m).reduce((a, t) => a + t.amount, 0n);
        const got = transfers.filter((t) => t.to === m).reduce((a, t) => a + t.amount, 0n);
        expect(remaining.get(m), where).toBe(net + sent - got);
      }
      // Paying the new plan settles everyone exactly.
      const bal = new Map(remaining);
      for (const e of correction.plan(raw, transfers)) {
        bal.set(e.from, bal.get(e.from)! + e.amount);
        bal.set(e.to, bal.get(e.to)! - e.amount);
      }
      for (const v of bal.values()) expect(v, where).toBe(0n);
    }
    expect(() => correction.remaining([["a", 0n]], [{ from: "a", to: "zz", amount: 1n }])).toThrow(/outside the roster/);
    expect(() => correction.remaining([["a", 0n], ["b", 0n]], [{ from: "a", to: "b", amount: 0n }])).toThrow(/positive/);
  });

  it("the planner refuses balances that do not sum to zero and ignores people already at zero", () => {
    const planner = new SettlementPlanner();
    expect(() => planner.plan([["a", 1n], ["b", 0n]])).toThrow(/sum to 1/);
    expect(planner.plan([["a", 0n], ["b", 0n]])).toEqual([]);
    expect(planner.plan([])).toEqual([]);
    expect(planner.plan([["a", -5n], ["z", 0n], ["b", 5n]])).toEqual([{ from: "a", to: "b", amount: 5n }]);
  });
});

describe("foreign payments (properties)", () => {
  it("credit never exceeds the capacity, sending the full amount clears it exactly, and more is refused", () => {
    const r = rng(30);
    const rates = [
      ["THB", "PHP", "1.625"], ["JPY", "PHP", "0.38745"], ["USD", "PHP", "58.123457"], ["IDR", "PHP", "0.0035123"],
      ["PHP", "JPY", "2.5809782"], ["PHP", "KRW", "25"], ["EUR", "IDR", "18123.457"],
    ] as const;
    for (let n = 0; n < 2000; n++) {
      const [base, quote, text] = r.pick(rates);
      const fx = new ForeignPayment(new ExchangeRate(base, quote, Decimal.parse(text), "2026-11-01"));
      const capacity = n % 7 === 0 ? r.big(1n, 5n) : r.big(1n, 100_000_000n);
      const full = fx.toSend(capacity);
      if (full === 0n) {
        expect(() => fx.creditFor(1n, capacity)).toThrow();
        continue;
      }
      expect(fx.creditFor(full, capacity)).toBe(capacity);
      expect(() => fx.creditFor(full + 1n, capacity)).toThrow(/At most/);
      const sent = r.big(1n, full);
      let credit: bigint | null = null;
      try {
        credit = fx.creditFor(sent, capacity);
      } catch (e) {
        expect((e as Error).message).toMatch(/too small/);
      }
      if (credit !== null) {
        expect(credit > 0n && credit <= capacity, `case ${n}`).toBe(true);
        // Sending more never credits less.
        if (sent < full) expect(fx.creditFor(sent + 1n, capacity) >= credit, `case ${n}`).toBe(true);
      }
    }
  });

  it("refuses non-positive amounts and an already paid transfer", () => {
    const fx = new ForeignPayment(new ExchangeRate("THB", "PHP", Decimal.parse("1.625"), "2026-11-01"));
    expect(() => fx.creditFor(0n, 100n)).toThrow(/positive/);
    expect(() => fx.creditFor(-1n, 100n)).toThrow(/positive/);
    expect(() => fx.creditFor(1n, 0n)).toThrow(/Nothing is left/);
  });
});
