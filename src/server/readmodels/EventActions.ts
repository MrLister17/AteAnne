import { NextActions } from "@/domain/event/NextAction";
import type { EventAggregate, Gate } from "../aggregate/EventAggregate";

export function eventActionGates(agg: EventAggregate) {
  const open = agg.phase === "COLLECTING" || agg.phase === "ALLOCATING" || agg.phase === "REVIEWING";
  return {
    freeze: open ? agg.freezeGate() : null,
    autoFreeze: agg.record.snapshots.length === 0,
    done: agg.phase === "SETTLING" ? agg.doneGate() : null,
  };
}

function paid(report: { paidCurrency: string | null; paidMinor: bigint | null; rate: string | null; rateDate: Date | null }) {
  return report.paidCurrency && report.paidMinor !== null && report.rate && report.rateDate
    ? { currency: report.paidCurrency, amount: report.paidMinor }
    : null;
}

/** Shared event task facts, without projecting audit history or payment instructions. */
export function eventActions(
  agg: EventAggregate,
  withPaymentDetails: string[],
  gates: { freeze: Gate | null; autoFreeze: boolean; done: Gate | null },
) {
  const event = agg.record;
  const snapshot = agg.activeSnapshot();
  const edgeStates = agg.paymentLedger(snapshot)?.edgeStates() ?? [];
  const returns = snapshot ? agg.returnEdgeIds(snapshot) : null;
  // What the organizer can mark settled outside Hatian right now (D77).
  const markable = agg.markableTransfers();
  return new NextActions({
    phase: event.phase,
    cancelled: event.cancelled,
    rosterLocked: Boolean(event.rosterLockedAt),
    autoFreeze: gates.autoFreeze,
    freezeReady: Boolean(gates.freeze?.ready),
    doneReady: Boolean(gates.done?.ready),
    ownerId: event.ownerMemberId,
    members: event.members.map((m) => ({ id: m.id, active: m.active, entryComplete: m.entryComplete })),
    receipts: event.receipts.map((r) => ({
      id: r.id,
      label: r.label,
      authorId: r.authorMemberId,
      payerId: r.payerMemberId,
      payable: r.payableCentavos,
      currency: r.currency,
      equalSplit: r.equalSplit,
      participantMemberIds: r.participantMemberIds.length ? r.participantMemberIds : null,
      fundingAcknowledged: agg.fundingAcknowledged(r),
      reconciled: agg.reconciliation(r).reconciled,
      answers: r.receiptAcks.map((a) => ({ memberId: a.memberId, kind: a.kind, stale: a.receiptVersion !== r.version })),
    })),
    transfers: edgeStates.map((state) => {
      const edge = snapshot!.edges.find((candidate) => candidate.id === state.edge.id)!;
      return {
        id: edge.id,
        from: edge.fromMemberId,
        to: edge.toMemberId,
        amount: edge.amountCentavos,
        returning: returns?.has(edge.id),
        verified: state.verified,
        pending: state.pending,
        capacity: state.capacity,
        settled: state.settled,
        disputed: state.disputed,
        dispute: edge.disputes.find((d) => d.status !== "RESOLVED") ?? null,
        pendingReports: edge.reports
          .filter((r) => r.status === "REPORTED")
          .map((r) => ({ id: r.id, version: r.version, amount: r.amountCentavos, paid: paid(r) })),
        markable: markable.get(edge.id)?.blockers.length === 0,
      };
    }),
    cash: event.cashReports
      .filter((r) => r.status === "REPORTED" || (r.dispute && r.dispute.status !== "RESOLVED"))
      .map((r) => ({ id: r.id, from: r.senderMemberId, to: r.recipientMemberId, amount: r.amountCentavos, paid: paid(r), status: r.status, version: r.version, dispute: r.dispute })),
    withPaymentDetails,
    freezeBlockers: gates.freeze?.blockers ?? [],
    payBlockers: agg.phase === "SETTLING" ? agg.deactivatedTransferNotes().map((n) => n.note) : [],
  });
}
