/**
 * Deactivating someone who has money in an event (D76, FR-18, AT-19): who may,
 * what must be finished first, and which receipts stay as they are afterwards.
 */
import { describe, expect, it } from "vitest";
import { DeactivationPolicy, type DeactivationReceipt } from "@/domain/event/DeactivationPolicy";
import type { RosterMember } from "@/domain/event/GuestPolicy";
import { EqualReceiptSplit } from "@/domain/receipt/EqualReceiptSplit";
import { ConflictError, PermissionError } from "@/domain/errors";

const m = (id: string, patch: Partial<RosterMember> = {}): RosterMember => ({ id, active: true, managed: false, isAdmin: false, ...patch });
const owner = m("owner");
const admin = m("admin", { isAdmin: true });
const friend = m("friend");
const guest = m("guest", { managed: true });
const policy = new DeactivationPolicy("owner");

function receipt(patch: Partial<DeactivationReceipt> = {}): DeactivationReceipt {
  return {
    label: "Dinner",
    pays: false,
    fundingConfirmed: true,
    reconciled: true,
    equalSplit: false,
    included: true,
    answer: "FINISHED",
    currentClaims: true,
    staleClaims: false,
    ...patch,
  };
}
const blockers = (receipts: DeactivationReceipt[], payments: Parameters<DeactivationPolicy["blockers"]>[0]["payments"] = []) =>
  policy.blockers({ name: "Lola", receipts, payments });

describe("who may deactivate whom", () => {
  it("the organizer may deactivate anyone but themselves; an admin only guests", () => {
    expect(policy.canDeactivate(owner, friend)).toBe(true);
    expect(policy.canDeactivate(owner, guest)).toBe(true);
    expect(policy.canDeactivate(owner, admin)).toBe(true);
    expect(policy.canDeactivate(owner, owner)).toBe(false);
    expect(policy.canDeactivate(admin, guest)).toBe(true);
    expect(policy.canDeactivate(admin, friend)).toBe(false);
    expect(policy.canDeactivate(admin, owner)).toBe(false);
    expect(policy.canDeactivate(friend, guest)).toBe(false);
    // Someone deactivated, or a guest being acted for, has no such power.
    expect(policy.canDeactivate(m("admin2", { isAdmin: true, active: false }), guest)).toBe(false);
    expect(policy.canDeactivate(m("g", { managed: true, isAdmin: true }), guest)).toBe(false);
  });

  it("refuses with the reason, and the same answers as canDeactivate", () => {
    expect(() => policy.assertCanDeactivate(friend, guest)).toThrow(PermissionError);
    expect(() => policy.assertCanDeactivate(friend, guest)).toThrow(/Only the organizer or an admin/);
    expect(() => policy.assertCanDeactivate(owner, owner)).toThrow(ConflictError);
    expect(() => policy.assertCanDeactivate(admin, owner)).toThrow(/organizer can’t be deactivated/);
    expect(() => policy.assertCanDeactivate(admin, friend)).toThrow(/uses their own phone/);
    expect(() => policy.assertCanDeactivate(owner, friend)).not.toThrow();
    expect(() => policy.assertCanDeactivate(admin, guest)).not.toThrow();
    for (const by of [owner, admin, friend, guest]) {
      for (const target of [owner, admin, friend, guest]) {
        let allowed = true;
        try {
          policy.assertCanDeactivate(by, target);
        } catch {
          allowed = false;
        }
        expect(allowed, `${by.id} → ${target.id}`).toBe(policy.canDeactivate(by, target));
      }
    }
  });

  it("works in every step except a finished event", () => {
    for (const phase of ["COLLECTING", "ALLOCATING", "REVIEWING", "SETTLING"] as const) expect(() => policy.assertPhase(phase)).not.toThrow();
    expect(() => policy.assertPhase("DONE")).toThrow(/read-only/);
  });
});

describe("what must be finished first", () => {
  it("nothing waits on someone whose answers are in", () => {
    expect(blockers([receipt(), receipt({ label: "Lunch", answer: "NONE", currentClaims: false })])).toEqual([]);
  });

  it("an item receipt they never answered doesn't wait: nothing on it is theirs", () => {
    expect(blockers([receipt({ answer: null, currentClaims: false })])).toEqual([]);
  });

  it("a receipt they paid must be confirmed first", () => {
    expect(blockers([receipt({ pays: true, fundingConfirmed: false })])).toEqual(["Lola hasn’t confirmed paying for “Dinner” yet"]);
  });

  it("an equal split they're in must be accepted, and a disagreement settled", () => {
    const equal = receipt({ equalSplit: true, answer: null, currentClaims: false });
    expect(blockers([equal])).toEqual(["Lola hasn’t accepted their equal share of “Dinner” yet"]);
    expect(blockers([{ ...equal, answer: "NONE" }])).toEqual(["Lola disagreed with the equal split of “Dinner”"]);
    expect(blockers([{ ...equal, answer: "FINISHED", currentClaims: true }])).toEqual([]);
    // Not in that split: nothing to accept.
    expect(blockers([{ ...equal, included: false }])).toEqual([]);
  });

  it("claims must be finished, and re-checked after the receipt changed", () => {
    expect(blockers([receipt({ answer: null })])).toEqual(["Lola hasn’t finished claiming from “Dinner” yet"]);
    expect(blockers([receipt({ answer: null, currentClaims: false, staleClaims: true })])).toEqual(["Lola hasn’t re-checked “Dinner” since it changed"]);
  });

  it("a receipt holding their money must add up, since it can't be edited afterwards", () => {
    expect(blockers([receipt({ reconciled: false })])).toEqual(["“Dinner” doesn’t add up yet, so fix it first"]);
    expect(blockers([receipt({ reconciled: false, currentClaims: false, answer: "NONE" })])).toEqual([]);
    expect(blockers([receipt({ pays: true, reconciled: false, currentClaims: false, answer: null })])).toEqual(["“Dinner” doesn’t add up yet, so fix it first"]);
  });

  it("a payment waiting for a decision comes first, named by who sent it", () => {
    expect(blockers([], [
      { from: "Lola", to: "Mark", state: "pending" },
      { from: "Ben", to: "Lola", state: "disputed" },
      { from: "Lola", to: "Mark", state: "pending" },
    ])).toEqual(["Lola’s payment to Mark is waiting to be confirmed", "Ben and Lola still need to sort out a payment"]);
  });
});

describe("receipts that hold a deactivated person's money", () => {
  it("are the ones they paid for or claimed from on the current version", () => {
    const inactive = new Set(["lola", "tito"]);
    expect(policy.holders({ payerId: "lola", currentClaimantIds: ["mark", "lola"] }, inactive)).toEqual(["lola"]);
    expect(policy.holders({ payerId: "mark", currentClaimantIds: ["tito", "ben", "lola"] }, inactive)).toEqual(["tito", "lola"]);
    expect(policy.holders({ payerId: "mark", currentClaimantIds: ["ben"] }, inactive)).toEqual([]);
  });

  it("can't be changed or deleted, naming who keeps them as they are", () => {
    expect(() => policy.assertReceiptChangeable("Dinner", [])).not.toThrow();
    expect(() => policy.assertReceiptChangeable("Dinner", ["Lola"])).toThrow("Lola was deactivated, so “Dinner” can’t be changed or deleted");
    expect(() => policy.assertReceiptChangeable("Dinner", ["Lola", "Tito"])).toThrow("Lola and Tito were deactivated");
    expect(() => policy.assertReceiptChangeable("Dinner", ["Lola", "Tito", "Ben"])).toThrow("Lola, Tito and Ben were deactivated");
    expect(() => policy.assertReceiptChangeable("Dinner", ["Lola"])).toThrow(ConflictError);
  });
});

describe("an equal split after someone is deactivated", () => {
  const split = new EqualReceiptSplit();

  it("keeps the share of someone who accepted, so nobody else's share moves", () => {
    const before = split.totals(1_000n, ["mark", "lola", "ana"]);
    const sharers = split.sharers([
      { id: "mark", active: true, accepted: true },
      { id: "lola", active: false, accepted: true },
      { id: "ana", active: true, accepted: false },
    ]);
    expect(sharers).toEqual(["mark", "lola", "ana"]);
    expect(split.totals(1_000n, sharers)).toEqual(before);
  });

  it("leaves out someone deactivated who never accepted (deactivation waits for that, so only old data has it)", () => {
    expect(split.sharers([
      { id: "mark", active: true, accepted: false },
      { id: "lola", active: false, accepted: false },
    ])).toEqual(["mark"]);
  });
});
