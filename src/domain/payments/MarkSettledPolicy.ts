import { ConflictError, PermissionError } from "../errors";
import type { RosterMember } from "../event/GuestPolicy";
import type { Phase } from "../event/PhaseMachine";
import { formatMinor } from "../money/Currency";

/** One transfer on the active statement, as plain facts: names for wording, who is still on the roster, and its ledger state. */
export interface MarkableTransfer {
  from: { name: string; active: boolean };
  to: { name: string; active: boolean };
  /** Still owed: the transfer amount less recipient-confirmed payments. */
  outstanding: bigint;
  /** Reported by the payer and waiting for the recipient. */
  pending: bigint;
  /** A payment on it was rejected and is still being sorted out. */
  disputed: boolean;
}

export interface MarkingEvent {
  phase: Phase;
  cancelled: boolean;
  /** A cash payment waits for a decision (D64): confirming it re-plans who pays whom, with new transfers. */
  cashWaiting: boolean;
}

/** Reserved request-key prefix. A phone's key is letters, digits, "-" and "_" only, so it can never start with this. */
const KEY_PREFIX = "settled:";

/**
 * The organizer marks money owed by or to someone deactivated as settled
 * outside Hatian (D77, closing D76's open question).
 *
 * Once someone is deactivated, nobody can pay or confirm a transfer with them
 * in Hatian (D76), so the event could never reach Done. The organizer, acting
 * as themselves, may record the transfer's remaining amount as settled outside
 * the app. It is an ordinary confirmed payment on that transfer, appended to
 * the history and credited to the organizer, so no amount, share or statement
 * changes and the event can then close like any other.
 *
 * Only the organizer: admins look after guests (D38), and declaring that money
 * changed hands without the recipient is a decision for the one person who
 * runs the bill. Only the remaining amount, all of it, exactly as the
 * organizer saw it. Never while a payment on it waits for a decision, while it
 * is disputed, or while a cash payment could re-plan the transfers.
 */
export class MarkSettledPolicy {
  constructor(
    private readonly ownerId: string | null,
    /** The settle-up currency; amounts are its minor units. Used only in messages. */
    private readonly currency = "PHP",
  ) {}

  /** The request key a mark is stored under: unique per transfer and mark, and impossible for a phone to send. */
  static key(transferId: string, n: number): string {
    return `${KEY_PREFIX}${transferId}:${n}`;
  }

  /** A payment record the organizer marked settled outside Hatian. */
  static isMark(idempotencyKey: string): boolean {
    return idempotencyKey.startsWith(KEY_PREFIX);
  }

  /** The organizer, as themselves. */
  canMark(by: RosterMember): boolean {
    return by.active && !by.managed && by.id === this.ownerId;
  }

  assertMarker(by: RosterMember): void {
    if (!this.canMark(by)) throw new PermissionError("owner_only", "Only the organizer can mark a payment settled");
  }

  /** Only while people pay: a finished event is read-only and a cancelled one settles nothing. */
  assertEvent(e: MarkingEvent): void {
    if (e.phase === "DONE") throw new ConflictError("event_done", "Done events are read-only");
    if (e.cancelled) throw new ConflictError("event_cancelled", "This event was cancelled, so nothing can be marked settled");
    if (e.phase !== "SETTLING") throw new ConflictError("not_settling", "Payments can only be marked settled while people are paying");
  }

  /** Someone in it was deactivated and money is left on it: nobody can pay or confirm that in Hatian anymore (D76). */
  applies(t: MarkableTransfer): boolean {
    return (!t.from.active || !t.to.active) && t.outstanding > 0n;
  }

  /** What must happen first, worded for the organizer; empty when it can be marked now. */
  blockers(t: MarkableTransfer, e: Pick<MarkingEvent, "cashWaiting">): string[] {
    const out: string[] = [];
    if (t.pending > 0n) out.push(`${t.from.name}’s payment to ${t.to.name} is waiting to be confirmed`);
    if (t.disputed) out.push(`${t.from.name} and ${t.to.name} still need to sort out a payment`);
    if (e.cashWaiting) out.push("Payments are paused until the waiting cash payment is confirmed or sorted out");
    return out;
  }

  /** Every rule, in order, checked under the event lock; `amount` is the remaining amount the organizer saw and confirmed. */
  assertCanMark(t: MarkableTransfer, e: MarkingEvent, amount: bigint): void {
    this.assertEvent(e);
    if (t.from.active && t.to.active) {
      throw new ConflictError("not_deactivated", "Nobody in this payment was deactivated, so it’s paid and confirmed as usual");
    }
    if (t.outstanding <= 0n) throw new ConflictError("already_settled", "This payment is already settled");
    const blockers = this.blockers(t, e);
    if (blockers.length) throw new ConflictError("settle_blocked", "This payment can’t be marked settled yet", { blockers });
    if (amount !== t.outstanding) {
      throw new ConflictError("amount_changed", `${formatMinor(t.outstanding, this.currency)} is left on this payment now, so check it again`, {
        outstanding: t.outstanding.toString(),
      });
    }
  }
}
