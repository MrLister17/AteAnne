/**
 * The organizer marks money owed by or to someone deactivated as settled
 * outside Hatian (D77): who may, which transfers, what must happen first, and
 * the reserved key that tells such a record apart from a phone's report.
 */
import { describe, expect, it } from "vitest";
import { ConflictError, PermissionError, type DomainError } from "@/domain/errors";
import type { RosterMember } from "@/domain/event/GuestPolicy";
import { MarkSettledPolicy, type MarkableTransfer, type MarkingEvent } from "@/domain/payments/MarkSettledPolicy";

const m = (id: string, patch: Partial<RosterMember> = {}): RosterMember => ({ id, active: true, managed: false, isAdmin: false, ...patch });
const policy = new MarkSettledPolicy("owner");

/** Ana owes Juan PHP 500.00 and Juan was deactivated. */
function transfer(patch: Partial<MarkableTransfer> = {}): MarkableTransfer {
  return { from: { name: "Ana", active: true }, to: { name: "Juan", active: false }, outstanding: 50_000n, pending: 0n, disputed: false, ...patch };
}
const paying: MarkingEvent = { phase: "SETTLING", cancelled: false, cashWaiting: false };

function thrown(fn: () => void): DomainError {
  try {
    fn();
  } catch (e) {
    expect(e instanceof ConflictError || e instanceof PermissionError).toBe(true);
    const err = e as DomainError;
    // One sentence, no trailing period (D66).
    expect(err.message).not.toMatch(/\.\s*$/);
    return err;
  }
  throw new Error("Expected it to throw");
}

describe("who may mark a payment settled", () => {
  it("only the organizer, acting as themselves", () => {
    expect(policy.canMark(m("owner"))).toBe(true);
    expect(policy.canMark(m("admin", { isAdmin: true }))).toBe(false);
    expect(policy.canMark(m("friend"))).toBe(false);
    expect(policy.canMark(m("guest", { managed: true }))).toBe(false);
    // An organizer row that is somehow managed or inactive never qualifies.
    expect(policy.canMark(m("owner", { managed: true }))).toBe(false);
    expect(policy.canMark(m("owner", { active: false }))).toBe(false);
    expect(new MarkSettledPolicy(null).canMark(m("owner"))).toBe(false);
  });

  it("anyone else is refused with a clear reason", () => {
    for (const who of [m("admin", { isAdmin: true }), m("friend"), m("guest", { managed: true })]) {
      const e = thrown(() => policy.assertMarker(who));
      expect(e).toBeInstanceOf(PermissionError);
      expect([e.code, e.message]).toEqual(["owner_only", "Only the organizer can mark a payment settled"]);
    }
    expect(() => policy.assertMarker(m("owner"))).not.toThrow();
  });
});

describe("which transfers", () => {
  it("one with someone deactivated in it, either side, and money left on it", () => {
    expect(policy.applies(transfer())).toBe(true);
    expect(policy.applies(transfer({ from: { name: "Ana", active: false }, to: { name: "Juan", active: true } }))).toBe(true);
    expect(policy.applies(transfer({ from: { name: "Ana", active: false }, to: { name: "Juan", active: false } }))).toBe(true);
    expect(policy.applies(transfer({ to: { name: "Juan", active: true } }))).toBe(false);
    expect(policy.applies(transfer({ outstanding: 0n }))).toBe(false);
  });

  it("refuses a transfer between two people still on the roster, or one already settled", () => {
    expect(thrown(() => policy.assertCanMark(transfer({ to: { name: "Juan", active: true } }), paying, 50_000n)).code).toBe("not_deactivated");
    const settled = thrown(() => policy.assertCanMark(transfer({ outstanding: 0n }), paying, 0n));
    expect([settled.code, settled.message]).toEqual(["already_settled", "This payment is already settled"]);
  });

  it("only the remaining amount, exactly as the organizer saw it", () => {
    expect(() => policy.assertCanMark(transfer(), paying, 50_000n)).not.toThrow();
    for (const amount of [49_999n, 50_001n, 0n]) {
      const e = thrown(() => policy.assertCanMark(transfer(), paying, amount));
      expect([e.code, e.message, e.details]).toEqual(["amount_changed", "PHP 500.00 is left on this payment now, so check it again", { outstanding: "50000" }]);
    }
    // After part of it was confirmed earlier, only the rest can be marked.
    expect(() => policy.assertCanMark(transfer({ outstanding: 20_000n }), paying, 20_000n)).not.toThrow();
    const yen = new MarkSettledPolicy("owner", "JPY");
    expect(() => yen.assertCanMark(transfer({ outstanding: 500n }), paying, 400n)).toThrow("JPY 500 is left on this payment now");
  });
});

describe("what must happen first", () => {
  it("nothing, normally", () => {
    expect(policy.blockers(transfer(), paying)).toEqual([]);
  });

  it("a payment on it waiting for a decision, a dispute on it, or any cash payment waiting", () => {
    expect(policy.blockers(transfer({ pending: 20_000n }), paying)).toEqual(["Ana’s payment to Juan is waiting to be confirmed"]);
    expect(policy.blockers(transfer({ disputed: true }), paying)).toEqual(["Ana and Juan still need to sort out a payment"]);
    expect(policy.blockers(transfer(), { cashWaiting: true })).toEqual(["Payments are paused until the waiting cash payment is confirmed or sorted out"]);
    expect(policy.blockers(transfer({ pending: 1n, disputed: true }), { cashWaiting: true })).toHaveLength(3);
  });

  it("refuses with every reason in the error", () => {
    const e = thrown(() => policy.assertCanMark(transfer({ disputed: true }), { ...paying, cashWaiting: true }, 50_000n));
    expect([e.code, e.message]).toEqual(["settle_blocked", "This payment can’t be marked settled yet"]);
    expect(e.details?.blockers).toEqual(["Ana and Juan still need to sort out a payment", "Payments are paused until the waiting cash payment is confirmed or sorted out"]);
  });
});

describe("only while people pay", () => {
  it("never in a finished or cancelled event, or before the bill is frozen", () => {
    expect([thrown(() => policy.assertEvent({ ...paying, phase: "DONE" })).code, thrown(() => policy.assertEvent({ ...paying, phase: "DONE", cancelled: true })).code]).toEqual(["event_done", "event_done"]);
    const cancelled = thrown(() => policy.assertCanMark(transfer(), { ...paying, cancelled: true }, 50_000n));
    expect([cancelled.code, cancelled.message]).toEqual(["event_cancelled", "This event was cancelled, so nothing can be marked settled"]);
    for (const phase of ["COLLECTING", "ALLOCATING", "REVIEWING"] as const) expect(thrown(() => policy.assertEvent({ ...paying, phase })).code).toBe("not_settling");
    expect(() => policy.assertEvent(paying)).not.toThrow();
  });
});

describe("the reserved key", () => {
  it("marks a record as the organizer's and can never come from a phone", () => {
    const key = MarkSettledPolicy.key("cm1transfer000000000000000", 1);
    expect(key).toBe("settled:cm1transfer000000000000000:1");
    expect(MarkSettledPolicy.isMark(key)).toBe(true);
    expect(MarkSettledPolicy.key("t", 2)).not.toBe(MarkSettledPolicy.key("t", 1));
    // A phone's key is 8 to 64 letters, digits, "-" or "_" (see validation.ts), so it never contains ":".
    expect(MarkSettledPolicy.isMark("settled-cm1transfer")).toBe(false);
    expect(MarkSettledPolicy.isMark("a1b2c3d4e5f6")).toBe(false);
    expect(key.length).toBeLessThanOrEqual(64);
  });
});
