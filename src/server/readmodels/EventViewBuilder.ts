import type { EventAggregate, MemberRecord, SnapshotRecord } from "../aggregate/EventAggregate";
import type { Db } from "../db";
import { JoinCodeCodec } from "../security/Crypto";
import type { EventService } from "../services/EventService";
import { RetentionPolicy } from "@/domain/event/RetentionPolicy";
import { SettlementPlanner } from "@/domain/settlement/SettlementPlanner";
import { MarkSettledPolicy } from "@/domain/payments/MarkSettledPolicy";
import { toWire } from "@/domain/event/NextAction";
import { eventActionGates, eventActions } from "./EventActions";
import { RateService } from "../fx/RateService";

/** Payment sent in another currency, as stored on a report. */
function paidView(r: { paidCurrency: string | null; paidMinor: bigint | null; rate: string | null; rateDate: Date | null; rateSource: string | null }) {
  if (!r.paidCurrency || r.paidMinor === null || !r.rate || !r.rateDate) return null;
  return { currency: r.paidCurrency, amount: r.paidMinor.toString(), rate: r.rate, rateDate: r.rateDate.toISOString().slice(0, 10), source: r.rateSource ?? "ecb" };
}

const s = (v: bigint) => v.toString();

/**
 * Safe, member-scoped projection of an event for the UI. Never returns raw
 * ORM rows, credential hashes or storage keys; all money is decimal-string
 * centavos; all totals are server-computed.
 */
export class EventViewBuilder {
  constructor(
    private readonly db: Db,
    private readonly events: EventService,
    private readonly retention = new RetentionPolicy(),
    private readonly features: { receiptScan: boolean } = { receiptScan: false },
    private readonly rates: RateService | null = null,
  ) {}

  /** True when any money here is not in pesos: only then do rates matter (totals switch, Pay in, conversions). */
  static usesRates(agg: EventAggregate): boolean {
    return agg.currenciesUsed().some((c) => c !== "PHP");
  }

  /** `me` is whose view this is; `by` is the signed-in person (differs only when acting for a guest). */
  async build(agg: EventAggregate, me: MemberRecord, by: MemberRecord = me) {
    const view = await this.base(agg, me, by);
    // One source of "what's next" for every screen (D53). Built from this same view, so it can never disagree with it.
    const next = eventActions(agg, Object.keys(view.instructions), view.gates);
    return {
      ...view,
      /** The one thing to show the viewer first. */
      next: toWire(next.nextFor(me.id)),
      /** Every active person's tasks, in roster order; `reasons` when nobody in particular is holding things up. */
      group: { members: toWire(next.group()), reasons: next.unattributed() },
    };
  }

  private async base(agg: EventAggregate, me: MemberRecord, by: MemberRecord) {
    const e = agg.record;
    const isOwner = agg.isOwner(me.id);
    const acting = by.id !== me.id;
    const order = new Map(agg.memberOrder().map((id, i) => [id, i]));
    const activeSnap = agg.activeSnapshot();

    const instructions = await this.db.paymentInstruction.findMany({ where: { member: { eventId: e.id }, current: true } });
    const qrVisibleFor = (ownerId: string) =>
      ownerId === me.id || Boolean(activeSnap?.edges.some((edge) => edge.fromMemberId === me.id && edge.toMemberId === ownerId));

    const calc = agg.calculation();
    const remaining = calc.ok ? agg.remainingNets(calc.positions.map((p) => [p.memberId, p.net] as const)) : new Map<string, bigint>();
    const joinCode = isOwner ? this.events.revealCode(e) : null;
    const today = this.rates?.today() ?? null;
    const todayRates = today && EventViewBuilder.usesRates(agg) ? ((await RateService.load(this.db, [today])).get(today) ?? null) : null;

    return {
      features: this.features,
      canConfirmSplit: isOwner && !acting && !e.cancelled && agg.machine.canMoveTo("SETTLING")
        && e.receipts.length > 0 && agg.hasPendingSplitConfirmations(),
      /** Multi-currency support (D58–D62). */
      fx: {
        /** Settle-up currency first, then every receipt currency used here. */
        used: agg.currenciesUsed(),
        /** Today's cached ECB table (per euro), for "Show totals in" and paying in another currency; null when unavailable. */
        today: todayRates,
        /** Today in Manila (the day a payment's rate is for). */
        day: today,
        source: this.rates?.source ?? "off",
      },
      me: {
        memberId: me.id,
        isOwner,
        isAdmin: me.isAdmin,
        isGuest: me.managed,
        /** Organizer or admin, and not currently acting for someone. */
        canManageGuests: !acting && agg.canManageGuests(me.id),
        displayName: me.displayName,
        intent: me.intent,
        entryComplete: me.entryComplete,
        claimVersion: me.claimVersion,
      },
      /** Set while a manager is acting for a guest: who is really holding the phone. */
      actingFor: acting ? { byMemberId: by.id, byName: by.displayName } : null,
      event: {
        id: e.id,
        title: e.title,
        note: e.note,
        /** Settle-up currency: positions and transfers are in it. */
        currency: e.currency,
        phase: e.phase,
        cancelled: e.cancelled,
        financialVersion: e.financialVersion,
        structuralVersion: e.structuralVersion,
        joinCode: joinCode ? JoinCodeCodec.format(joinCode) : null,
        joinCodeExpiresAt: isOwner && joinCode ? e.joinCodeExpiresAt?.toISOString() ?? null : null,
        joinsOpen: Boolean(e.joinCodeHash) && e.phase === "COLLECTING" && !e.cancelled,
        rosterLockedAt: e.rosterLockedAt?.toISOString() ?? null,
        completedAt: e.completedAt?.toISOString() ?? null,
        createdAt: e.createdAt.toISOString(),
        deletesAt: this.retention.deletesAt(e.createdAt).toISOString(),
        retentionDays: this.retention.days,
        daysUntilDeletion: this.retention.daysLeft(e.createdAt),
      },
      members: e.members.map((m) => ({
        id: m.id,
        seq: m.seq,
        displayName: m.displayName,
        intent: m.intent,
        active: m.active,
        entryComplete: m.entryComplete,
        isOwner: agg.isOwner(m.id),
        isAdmin: m.isAdmin,
        /** Added without a phone; the organizer or an admin acts for them. */
        isGuest: m.managed,
        isMe: m.id === me.id,
        referenced: agg.memberReferenced(m.id),
        /**
         * For the organizer (anyone) or an admin (guests), not while acting for
         * someone: what still has to happen before this person can be
         * deactivated (D76); empty when it can happen now. Null for everyone else.
         */
        deactivationBlockers: !acting && m.active && e.phase !== "DONE" && agg.deactivation.canDeactivate(me, m) ? agg.deactivationBlockers(m.id) : null,
      })),
      receipts: e.receipts.map((r) => {
        const rec = agg.reconciliation(r);
        const rate = agg.receiptRate(r);
        const foreign = r.currency !== e.currency;
        const lockedBy = agg.inactiveHolders(r).map((m) => m.id);
        return {
          id: r.id,
          label: r.label,
          payerId: r.payerMemberId,
          authorId: r.authorMemberId,
          /** The receipt's own currency; every amount on this receipt is in it. */
          currency: r.currency,
          purchasedOn: agg.receiptDay(r),
          /** Purchase-day rate to the settle-up currency (D61); null when already in it or not cached yet. */
          rate: rate ? rate.toWire() : null,
          rateMissing: foreign && !rate,
          /** Payable in the settle-up currency, when convertible. */
          settlePayable: rate ? s(rate.convert(r.payableCentavos)) : foreign ? null : s(r.payableCentavos),
          payable: s(r.payableCentavos),
          equalSplit: r.equalSplit,
          participantMemberIds: r.participantMemberIds.length ? r.participantMemberIds : null,
          /** Equal split only: who shares it, which keeps a deactivated person who accepted (D76). */
          splitMemberIds: r.equalSplit ? agg.equalSplitMembers(r) : null,
          /** Deactivated people whose money is on this receipt; while any are, it can't be edited or deleted (D76). */
          lockedBy,
          version: r.version,
          imageAssetId: r.imageAssetId,
          canEdit: e.phase === "COLLECTING" && !e.cancelled && (r.authorMemberId === me.id || isOwner) && lockedBy.length === 0,
          fundingAcknowledged: agg.fundingAcknowledged(r),
          reconciliation: {
            grossItems: s(rec.grossItems),
            discounts: s(rec.discounts),
            charges: s(rec.charges),
            computedPayable: s(rec.computedPayable),
            difference: s(rec.difference),
            reconciled: rec.reconciled,
            issues: rec.issues.map((i) => i.message),
          },
          lines: r.lines.map((l) => {
            const current = l.claims.filter((c) => c.receiptVersion === r.version);
            return {
              id: l.id,
              position: l.position,
              label: l.label,
              quantity: l.quantity,
              amount: s(l.amountCentavos),
              unitPrice: l.unitPriceCentavos === null ? null : s(l.unitPriceCentavos),
              unitPriceMismatch: l.unitPriceCentavos !== null && l.unitPriceCentavos * BigInt(l.quantity) !== l.amountCentavos,
              mode: l.mode,
              claimedUnits: current.reduce((a, c) => a + c.units, 0),
              claims: l.claims
                .map((c) => ({ memberId: c.memberId, units: c.units, stale: c.receiptVersion !== r.version }))
                .sort((a, b) => (order.get(a.memberId) ?? 0) - (order.get(b.memberId) ?? 0)),
            };
          }),
          adjustments: r.adjustments.map((a) => ({
            id: a.id,
            kind: a.kind,
            label: a.label,
            amount: s(a.amountCentavos),
            scopeAll: a.scopeAll,
            eligibleLineIds: a.eligibleLineIds,
          })),
          acks: e.members.map((m) => {
            const ack = r.receiptAcks.find((x) => x.memberId === m.id);
            return { memberId: m.id, kind: ack?.kind ?? null, stale: Boolean(ack && ack.receiptVersion !== r.version) };
          }),
        };
      }),
      gates: {
        /** Add & claim → Pay. Freezes by itself unless a corrected bill is waiting for the organizer (autoFreeze false). */
        ...eventActionGates(agg),
        correcting: e.phase === "SETTLING" ? agg.correctionGate() : null,
      },
      calculation: calc.ok
        ? {
            ok: true as const,
            issues: [] as string[],
            positions: calc.positions.map((p) => ({ memberId: p.memberId, funding: s(p.funding), cost: s(p.cost), net: s(p.net), remaining: s(remaining.get(p.memberId)!) })),
            edges: new SettlementPlanner().plan([...remaining]).map((x) => ({ from: x.from, to: x.to, amount: s(x.amount) })),
            receipts: calc.receipts.map((st) => ({
              receiptId: st.receiptId,
              rate: st.rate ? st.rate.toWire() : null,
              settlePayable: s(st.settlePayable),
              /** Each person's share in the settle-up currency (Σ = settlePayable). */
              settleShares: Object.fromEntries([...st.settleShares].map(([k, v]) => [k, s(v)])),
              /** In the receipt's own currency. */
              shares: [...st.shares.values()].map((sh) => ({
                memberId: sh.memberId,
                lines: Object.fromEntries([...sh.lineShares].map(([k, v]) => [k, s(v)])),
                discounts: Object.fromEntries([...sh.discountShares].map(([k, v]) => [k, s(v)])),
                charges: Object.fromEntries([...sh.chargeShares].map(([k, v]) => [k, s(v)])),
                itemsGross: s(sh.itemsGross),
                discountTotal: s(sh.discountTotal),
                chargeTotal: s(sh.chargeTotal),
                total: s(sh.total),
              })),
            })),
          }
        : { ok: false as const, issues: calc.issues.map((i) => i.message), positions: [], edges: [], receipts: [] },
      review: {
        approvals: [...agg.approvalsForCurrentVersion()],
        approvedByMe: agg.approvalsForCurrentVersion().has(me.id),
      },
      settlement: activeSnap ? this.settlementView(agg, activeSnap, me, acting) : null,
      supersededSnapshots: e.snapshots.filter((x) => x.status === "SUPERSEDED").map((x) => ({ id: x.id, financialVersion: x.financialVersion, supersededAt: x.supersededAt?.toISOString() ?? null })),
      statementHistory: e.snapshots.filter((x) => x.status === "SUPERSEDED").map((x) => ({
        id: x.id, financialVersion: x.financialVersion, policyVersion: x.policyVersion,
        frozenAt: x.createdAt.toISOString(), supersededAt: x.supersededAt?.toISOString() ?? null,
        facts: x.facts,
        positions: x.shares.map((p) => ({ memberId: p.memberId, funding: s(p.fundingCentavos), cost: s(p.costCentavos), net: s(p.netCentavos) })),
        edges: x.edges.map((edge) => ({ id: edge.id, from: edge.fromMemberId, to: edge.toMemberId, amount: s(edge.amountCentavos) })),
      })),
      paymentHistory: e.snapshots.filter((x) => x.status === "SUPERSEDED").flatMap((snap) => snap.edges.flatMap((edge) => edge.reports.map((r) => ({
        id: r.id, snapshotId: snap.id, financialVersion: snap.financialVersion,
        from: edge.fromMemberId, to: edge.toMemberId, amount: s(r.amountCentavos), paid: paidView(r),
        method: r.method, note: r.note, status: r.status, createdAt: r.createdAt.toISOString(),
        decidedAt: r.decidedAt?.toISOString() ?? null,
        reversal: r.reversal ? { reason: r.reversal.reason, createdAt: r.reversal.createdAt.toISOString() } : null,
        rejectReason: r.rejectReason,
        /** The organizer marked it settled outside Hatian (D77): nobody reported or confirmed it in the app. */
        markedSettled: MarkSettledPolicy.isMark(r.idempotencyKey),
      })))),
      instructions: Object.fromEntries(
        instructions.map((i) => [
          i.memberId,
          {
            id: i.id,
            version: i.version,
            acceptsCash: i.acceptsCash,
            cashNote: i.cashNote,
            qrLabel: i.qrLabel,
            hasQr: Boolean(i.qrAssetId),
            qrAssetId: i.qrAssetId && qrVisibleFor(i.memberId) ? i.qrAssetId : null,
            /** What they ticked (empty = defaults) and what that means now. */
            tickedCurrencies: i.acceptedCurrencies,
            acceptedCurrencies: agg.acceptedCurrencies(i.acceptedCurrencies),
          },
        ]),
      ),
      /** Running event payments (D64): every event-level cash handoff, newest last. */
      cash: {
        reports: e.cashReports.map((c) => ({
          id: c.id,
          from: c.senderMemberId,
          to: c.recipientMemberId,
          /** Effective amount in the settle-up currency. */
          amount: s(c.amountCentavos),
          paid: paidView(c),
          method: c.method,
          note: c.note,
          status: c.status,
          version: c.version,
          replacesReportId: c.replacesReportId,
          rejectReason: c.rejectReason,
          createdAt: c.createdAt.toISOString(),
          decidedAt: c.decidedAt?.toISOString() ?? null,
          reversal: c.reversal ? { reason: c.reversal.reason, createdAt: c.reversal.createdAt.toISOString() } : null,
          dispute: c.dispute ? { id: c.dispute.id, status: c.dispute.status, version: c.dispute.version, senderChoice: c.dispute.senderChoice, recipientChoice: c.dispute.recipientChoice } : null,
        })),
        /** During Pay, while a cash payment awaits a decision, other payment actions pause. */
        paused: e.phase === "SETTLING" && agg.hasCashOutstanding(),
      },
      /** Balance breakdown per person (D64): expense side, payment side, and the part that is credit. */
      balances: this.balances(agg, calc),
      /** Accepted currencies for someone who hasn't set payment details. */
      defaultAcceptedCurrencies: agg.acceptedCurrencies([]),
      // Old tabs still call view.audit.map until they reload. Never read the log on this path.
      audit: [],
    };
  }

  /**
   * expenseNet = paid to merchants − share (raw, from the frozen statement or the live split; null while it can't calculate);
   * paymentNet = confirmed money sent − received (settlement reports and cash);
   * remaining = expenseNet + paymentNet; credit = max(0, max(0, remaining) − max(0, expenseNet)).
   */
  private balances(agg: EventAggregate, calc: ReturnType<EventAggregate["calculation"]>) {
    const snap = agg.activeSnapshot();
    const raw = new Map<string, bigint>(snap ? snap.shares.map((x) => [x.memberId, x.netCentavos]) : calc.ok ? calc.positions.map((p) => [p.memberId, p.net]) : []);
    const payment = new Map<string, bigint>(agg.record.members.map((m) => [m.id, 0n]));
    const cashSent = new Map<string, bigint>();
    const cashReceived = new Map<string, bigint>();
    for (const t of agg.confirmedTransfers()) {
      payment.set(t.from, (payment.get(t.from) ?? 0n) + t.amount);
      payment.set(t.to, (payment.get(t.to) ?? 0n) - t.amount);
      if (t.source === "cash") {
        cashSent.set(t.from, (cashSent.get(t.from) ?? 0n) + t.amount);
        cashReceived.set(t.to, (cashReceived.get(t.to) ?? 0n) + t.amount);
      }
    }
    const pos = (v: bigint) => (v > 0n ? v : 0n);
    return agg.record.members.map((m) => {
      const expenseNet = raw.has(m.id) ? raw.get(m.id)! : null;
      const paymentNet = payment.get(m.id) ?? 0n;
      const remaining = expenseNet === null ? null : expenseNet + paymentNet;
      const credit = remaining === null ? 0n : pos(pos(remaining) - pos(expenseNet!));
      return {
        memberId: m.id,
        expenseNet: expenseNet === null ? null : s(expenseNet),
        paymentNet: s(paymentNet),
        remaining: remaining === null ? null : s(remaining),
        credit: s(credit),
        cashSent: s(cashSent.get(m.id) ?? 0n),
        cashReceived: s(cashReceived.get(m.id) ?? 0n),
      };
    });
  }

  private settlementView(agg: EventAggregate, snap: SnapshotRecord, me: MemberRecord, acting: boolean) {
    const ledger = agg.paymentLedger(snap)!;
    const returns = agg.returnEdgeIds(snap);
    const remaining = agg.remainingNets(snap.shares.map((x) => [x.memberId, x.netCentavos] as const));
    // Only the organizer, as themselves, can mark money with someone deactivated as settled (D77).
    const markable = !acting && agg.markSettled.canMark(me) && snap.status === "ACTIVE" ? agg.markableTransfers() : new Map<string, { amount: bigint; blockers: string[] }>();
    return {
      snapshotId: snap.id,
      financialVersion: snap.financialVersion,
      policyVersion: snap.policyVersion,
      frozenAt: snap.createdAt.toISOString(),
      hasReports: Boolean(snap.firstReportAt),
      facts: snap.facts,
      positions: snap.shares.map((x) => ({ memberId: x.memberId, funding: s(x.fundingCentavos), cost: s(x.costCentavos), net: s(x.netCentavos), remaining: s(remaining.get(x.memberId) ?? 0n) })),
      edges: ledger.edgeStates().map((st) => {
        const edge = snap.edges.find((x) => x.id === st.edge.id)!;
        const openDispute = edge.disputes.find((d) => d.status !== "RESOLVED");
        const option = markable.get(edge.id);
        return {
          id: edge.id,
          from: edge.fromMemberId,
          to: edge.toMemberId,
          amount: s(edge.amountCentavos),
          ...(returns.has(edge.id) ? { returning: true } : {}),
          verified: s(st.verified),
          pending: s(st.pending),
          outstanding: s(st.outstanding),
          capacity: s(st.capacity),
          settled: st.settled,
          disputed: st.disputed,
          involvesMe: edge.fromMemberId === me.id || edge.toMemberId === me.id,
          /**
           * For the organizer, not while acting for someone (D77): someone in
           * this transfer was deactivated and money is left, so it can be
           * marked settled outside Hatian. `amount` is what's left and goes
           * back with the request; `blockers` says what must happen first
           * (empty when it can be marked now). Null for everyone else.
           */
          markSettled: option ? { amount: s(option.amount), blockers: option.blockers } : null,
          reports: edge.reports.map((r) => ({
            id: r.id,
            /** Credit in the settle-up currency. */
            amount: s(r.amountCentavos),
            /** Set when the money was sent in another currency: what was sent and the locked rate. */
            paid: paidView(r),
            method: r.method,
            note: r.note,
            status: r.status,
            version: r.version,
            instructionId: r.instructionId,
            replacesReportId: r.replacesReportId,
            rejectReason: r.rejectReason,
            createdAt: r.createdAt.toISOString(),
            decidedAt: r.decidedAt?.toISOString() ?? null,
            reversal: r.reversal ? { reason: r.reversal.reason, createdAt: r.reversal.createdAt.toISOString() } : null,
            /** The organizer marked it settled outside Hatian (D77): nobody reported or confirmed it in the app. */
            markedSettled: MarkSettledPolicy.isMark(r.idempotencyKey),
          })),
          dispute: openDispute
            ? { id: openDispute.id, status: openDispute.status, version: openDispute.version, senderChoice: openDispute.senderChoice, recipientChoice: openDispute.recipientChoice, rejectedReportId: openDispute.rejectedReportId }
            : null,
        };
      }),
    };
  }
}

export type EventView = Awaited<ReturnType<EventViewBuilder["build"]>>;
