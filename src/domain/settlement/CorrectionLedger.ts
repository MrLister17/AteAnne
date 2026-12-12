import { SettlementPlanner } from "./SettlementPlanner";

export interface ConfirmedTransfer {
  from: string;
  to: string;
  amount: bigint;
}

/** Carry actual confirmed money into a revised bill, without rewriting its history. */
export class CorrectionLedger {
  remaining(balances: ReadonlyArray<readonly [string, bigint]>, transfers: readonly ConfirmedTransfer[]): Map<string, bigint> {
    const remaining = new Map(balances);
    for (const transfer of transfers) {
      if (!remaining.has(transfer.from) || !remaining.has(transfer.to)) throw new Error("Confirmed payment references someone outside the roster");
      if (transfer.amount <= 0n) throw new Error("Confirmed payment amount must be positive");
      remaining.set(transfer.from, remaining.get(transfer.from)! + transfer.amount);
      remaining.set(transfer.to, remaining.get(transfer.to)! - transfer.amount);
    }
    if ([...remaining.values()].reduce((a, n) => a + n, 0n) !== 0n) throw new Error("Corrected balances must conserve money");
    return remaining;
  }

  /**
   * Wording only: the entire transfer has to be covered by money previously
   * confirmed in the other direction. Mixed debts, cash advances and payments
   * routed to a third person must not look like a refund from that person.
   */
  isReturn(
    edge: ConfirmedTransfer,
    raw: ReadonlyMap<string, bigint>,
    carried: readonly (ConfirmedTransfer & { source: "edge" | "cash" })[],
  ): boolean {
    if ((raw.get(edge.from) ?? -1n) < 0n || (raw.get(edge.to) ?? 1n) > 0n) return false;
    let back = 0n;
    for (const payment of carried) {
      if (payment.source === "cash" && [payment.from, payment.to].some((id) => id === edge.from || id === edge.to)) return false;
      if (payment.from === edge.to && payment.to === edge.from) back += payment.amount;
      if (payment.from === edge.from && payment.to === edge.to) back -= payment.amount;
    }
    return edge.amount > 0n && back >= edge.amount;
  }

  plan(balances: ReadonlyArray<readonly [string, bigint]>, transfers: readonly ConfirmedTransfer[]) {
    return new SettlementPlanner().plan([...this.remaining(balances, transfers)]);
  }
}
