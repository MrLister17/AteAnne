import { ConflictError, PermissionError } from "../errors";
import type { RosterMember } from "./GuestPolicy";
import type { Phase } from "./PhaseMachine";

/** One receipt, as far as one person's deactivation is concerned. Plain facts, no ORM types. */
export interface DeactivationReceipt {
  label: string;
  /** The person is its named payer. */
  pays: boolean;
  /** Its payer confirmed paying this exact version and amount. */
  fundingConfirmed: boolean;
  /** Items, discounts and charges add up to the total paid (only read when the person pays or claimed). */
  reconciled: boolean;
  equalSplit: boolean;
  /** The person is in its split: named in it, or it names nobody (the whole roster). */
  included: boolean;
  /** The person's answer for the current version: claimed or accepted, nothing or disagreed, or no answer yet. */
  answer: "FINISHED" | "NONE" | null;
  /** The person has claims for the current version. */
  currentClaims: boolean;
  /** The person has claims left from an older version (the receipt changed after they claimed). */
  staleClaims: boolean;
}

/** A payment that involves the person and still waits for a decision (sender and recipient by name). */
export interface DeactivationPayment {
  from: string;
  to: string;
  state: "pending" | "disputed";
}

export interface DeactivationFacts {
  name: string;
  receipts: DeactivationReceipt[];
  payments: DeactivationPayment[];
}

/** "Lola", "Lola and Tito", "Lola, Tito and Ben". */
function names(list: readonly string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/**
 * Ending someone's access once they have money in an event (D76, FR-18, AT-19).
 *
 * Someone who never touched the money can simply be removed while receipts are
 * collected (D16). Once they paid for something, claimed something, or the bill
 * froze, removing them would erase money, so they are *deactivated* instead:
 * their phone, their recovery key and anyone acting for them lose this event,
 * while every record of theirs stays, keeps its name and keeps counting.
 *
 * Deactivation never changes an amount, so it waits until nothing is waiting on
 * the person: confirming a receipt they paid, accepting an equal share,
 * finishing or re-checking their claims, or a payment decision. Those are theirs
 * to finish (or the organizer's, with "confirm for everyone", D65), and nobody
 * can finish them for someone deactivated. An item receipt they never answered
 * doesn't wait: nothing on it is theirs, and they are simply no longer asked.
 * Afterwards a receipt that holds their money can't be edited or deleted,
 * because that would change their amounts without them.
 */
export class DeactivationPolicy {
  constructor(private readonly ownerId: string | null) {}

  /** The organizer may deactivate anyone but themselves; an admin only people added without a phone (D38). */
  canDeactivate(by: RosterMember, target: RosterMember): boolean {
    if (!by.active || by.managed || target.id === this.ownerId) return false;
    return by.id === this.ownerId || (by.isAdmin && target.managed);
  }

  assertCanDeactivate(by: RosterMember, target: RosterMember): void {
    const owner = by.id === this.ownerId;
    if (!by.active || by.managed || (!owner && !by.isAdmin)) {
      throw new PermissionError("not_manager", "Only the organizer or an admin can deactivate someone");
    }
    if (target.id === this.ownerId) throw new ConflictError("cannot_deactivate_owner", "The organizer can’t be deactivated");
    if (!owner && !target.managed) {
      throw new PermissionError("owner_only", "Only the organizer can deactivate someone who uses their own phone");
    }
  }

  /** A finished event is read-only. */
  assertPhase(phase: Phase): void {
    if (phase === "DONE") throw new ConflictError("event_done", "Done events are read-only");
  }

  /** What still waits on the person, worded for the organizer; deactivation is refused until this is empty. */
  blockers(f: DeactivationFacts): string[] {
    const out: string[] = [];
    for (const r of f.receipts) {
      if (r.pays && !r.fundingConfirmed) out.push(`${f.name} hasn’t confirmed paying for “${r.label}” yet`);
      if (r.equalSplit && r.included) {
        if (r.answer === "NONE") out.push(`${f.name} disagreed with the equal split of “${r.label}”`);
        else if (r.answer !== "FINISHED" || !r.currentClaims) out.push(`${f.name} hasn’t accepted their equal share of “${r.label}” yet`);
      } else if (r.staleClaims) {
        out.push(`${f.name} hasn’t re-checked “${r.label}” since it changed`);
      } else if (r.currentClaims && r.answer === null) {
        // Picked items but never finished: those picks would count without them.
        out.push(`${f.name} hasn’t finished claiming from “${r.label}” yet`);
      }
      // Once they are deactivated nobody can edit this receipt, so it must already add up.
      if ((r.pays || r.currentClaims) && !r.reconciled) out.push(`“${r.label}” doesn’t add up yet, so fix it first`);
    }
    for (const p of f.payments) {
      out.push(p.state === "pending" ? `${p.from}’s payment to ${p.to} is waiting to be confirmed` : `${p.from} and ${p.to} still need to sort out a payment`);
    }
    return [...new Set(out)];
  }

  /**
   * Who keeps a receipt as it is: a deactivated payer (their funding), or
   * deactivated people with claims for its current version (their shares).
   */
  holders(receipt: { payerId: string; currentClaimantIds: readonly string[] }, inactive: ReadonlySet<string>): string[] {
    return [...new Set([receipt.payerId, ...receipt.currentClaimantIds])].filter((id) => inactive.has(id));
  }

  /** Editing or deleting a held receipt would change a deactivated person's amounts without them. */
  assertReceiptChangeable(label: string, holderNames: readonly string[]): void {
    if (!holderNames.length) return;
    const who = holderNames.length === 1 ? `${holderNames[0]} was` : `${names(holderNames)} were`;
    throw new ConflictError("receipt_locked", `${who} deactivated, so “${label}” can’t be changed or deleted`);
  }
}
