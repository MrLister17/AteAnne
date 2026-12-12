import type { Prisma } from "@/generated/prisma/client";
import { AutoAdvance } from "@/domain/event/AutoAdvance";
import type { Phase } from "@/domain/event/PhaseMachine";
import { ConflictError } from "@/domain/errors";
import { SettlementPlanner } from "@/domain/settlement/SettlementPlanner";
import type { Db, Tx } from "../db";
import { EventAggregate, MemberRecord, POLICY_VERSION, POLICY_VERSION_FX } from "../aggregate/EventAggregate";
import { EventRepository } from "../aggregate/EventRepository";
import { BusyError, transientKind } from "./TransientDbError";

/**
 * Limits for every write transaction. The lock and statement limits are set
 * per transaction (SET LOCAL), so they work through a transaction-mode pooler
 * (Supabase port 6543) and never leak to other requests on the connection.
 * Both are below Prisma's own timeout, so a stuck write ends as a clean
 * "busy, nothing saved" answer instead of an expired-transaction 500.
 */
export const TX_LIMITS = {
  /** Wait at most this long for a pool connection to start the transaction. */
  maxWaitMs: 10_000,
  /** Prisma rolls the transaction back after this long. */
  timeoutMs: 20_000,
  /** Wait at most this long for another write's lock on the same event. */
  lockTimeoutMs: 8_000,
  /** No single statement may run longer than this. */
  statementTimeoutMs: 15_000,
  /** Deadlocks and serialization failures are retried this many times in total. */
  attempts: 3,
} as const;

export interface LockedContext {
  tx: Tx;
  agg: EventAggregate;
  /** Whose identity the action is for: the caller, or a guest the caller manages. */
  me: MemberRecord;
  /** The signed-in person who actually made the request. */
  by: MemberRecord;
}

/**
 * Who is calling. A bare actor ID acts as yourself; `asMemberId` asks to act
 * for a guest (someone added without a phone). Only routes that opt in pass
 * the object form, so nothing else can ever be done "as" someone.
 */
export type Caller = string | { actorId: string; asMemberId?: string };

export function callerParts(caller: Caller): { actorId: string; asMemberId?: string } {
  return typeof caller === "string" ? { actorId: caller } : caller;
}

/**
 * Shared plumbing for event-scoped application services: a transaction that
 * locks the event row first (consistent lock order: event → children), loads
 * the aggregate, resolves the caller's membership and writes audit entries.
 */
export abstract class BaseService {
  constructor(
    protected readonly db: Db,
    protected readonly repo = new EventRepository(),
  ) {}

  /** Per-transaction "acting for a guest" record, so audit entries carry both names. */
  private readonly acting = new WeakMap<object, { by: string; subject: string }>();

  protected async inEvent<T>(caller: Caller, eventId: string, fn: (ctx: LockedContext) => Promise<T>): Promise<T> {
    const { actorId, asMemberId } = callerParts(caller);
    return this.transaction(async (tx) => {
      await this.repo.lock(tx, eventId);
      const agg = await this.repo.load(tx, eventId);
      const by = agg.memberForActor(actorId);
      const me = agg.subjectFor(by, asMemberId);
      if (me.id !== by.id) this.acting.set(tx, { by: by.id, subject: me.id });
      return fn({ tx, agg, me, by });
    });
  }

  /**
   * A write transaction with the TX_LIMITS above. A deadlock or serialization
   * failure rolls everything back, so the whole function runs again (it must
   * not have effects outside the database, which every caller here satisfies:
   * they re-read what they need under the lock). Any other busy-database
   * failure, or a conflict that keeps happening, becomes a 503 BusyError.
   * Domain errors (validation, permission, conflicts with state) pass through.
   */
  protected async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.$transaction(
          async (tx) => {
            await tx.$queryRawUnsafe(
              `SELECT set_config('lock_timeout', '${TX_LIMITS.lockTimeoutMs}ms', true), set_config('statement_timeout', '${TX_LIMITS.statementTimeoutMs}ms', true)`,
            );
            return fn(tx);
          },
          { timeout: TX_LIMITS.timeoutMs, maxWait: TX_LIMITS.maxWaitMs },
        );
      } catch (error) {
        const kind = transientKind(error);
        if (!kind) throw error;
        if (kind === "conflict" && attempt < TX_LIMITS.attempts) {
          await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 50));
          continue;
        }
        console.warn(`[ateanne] transaction gave up (${kind}, attempt ${attempt}): ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`);
        throw new BusyError();
      }
    }
  }

  /**
   * Append an audit entry. When the caller is acting for a guest, the entry
   * records the real person as the actor and the guest as `onBehalfOf`.
   */
  protected audit(tx: Tx, eventId: string, actorMemberId: string | null, type: string, detail: Record<string, unknown> = {}) {
    const acting = this.acting.get(tx);
    if (acting && actorMemberId === acting.subject) {
      actorMemberId = acting.by;
      detail = { ...detail, onBehalfOf: acting.subject };
    }
    return tx.auditEvent.create({ data: { eventId, actorMemberId, type, detail: detail as Prisma.InputJsonValue } });
  }

  /** Any change that affects money gets a new financial version. */
  protected bumpFinancial(tx: Tx, eventId: string, structural = false) {
    return tx.event.update({
      where: { id: eventId },
      data: { financialVersion: { increment: 1 }, ...(structural ? { structuralVersion: { increment: 1 } } : {}) },
    });
  }

  /**
   * Call at the end of any action that can finish "Add & claim" (D49). Reloads
   * the event inside the same locked transaction and, when AutoAdvance says
   * so, freezes the bill. Credited to the app ("System"), not to whoever
   * happened to finish last. Returns the resulting phase.
   */
  protected async advanceIfReady(tx: Tx, eventId: string): Promise<Phase> {
    // Cheap check first: before "Everyone's here" (when most saving happens), after a freeze, or while
    // cancelled, nothing can freeze whatever the claims say, so skip reloading the whole event under the lock.
    const head = await tx.event.findUniqueOrThrow({ where: { id: eventId }, select: { phase: true, cancelled: true, rosterLockedAt: true, _count: { select: { snapshots: true } } } });
    const possible = AutoAdvance.next({ phase: head.phase, cancelled: head.cancelled, rosterLocked: Boolean(head.rosterLockedAt), hasStatement: head._count.snapshots > 0, freezeReady: true });
    if (possible !== "SETTLING") return head.phase;
    const agg = await this.repo.load(tx, eventId);
    const open = agg.phase === "COLLECTING" || agg.phase === "ALLOCATING" || agg.phase === "REVIEWING";
    const target = AutoAdvance.next({
      phase: agg.phase,
      cancelled: agg.record.cancelled,
      rosterLocked: Boolean(agg.record.rosterLockedAt),
      hasStatement: agg.record.snapshots.length > 0,
      freezeReady: open && agg.freezeGate().ready,
    });
    if (target !== "SETTLING") return agg.phase;
    await this.freeze(tx, agg, null);
    await tx.event.update({ where: { id: eventId }, data: { phase: target } });
    await this.audit(tx, eventId, null, "phase.changed", { from: agg.phase, to: target, auto: true });
    return target;
  }

  /** Recompute from the database, check the freeze gate and write the immutable snapshot. */
  protected async freeze(tx: Tx, agg: EventAggregate, actorMemberId: string | null): Promise<void> {
    const gate = agg.freezeGate();
    if (!gate.ready) throw new ConflictError("gate_blocked", "Not everyone is done yet", { blockers: gate.blockers });
    const calc = agg.calculation();
    if (!calc.ok) throw new ConflictError("calculation_failed", "The split cannot be calculated");
    const remaining = agg.remainingNets(calc.positions.map((p) => [p.memberId, p.net] as const));
    const edges = new SettlementPlanner().plan([...remaining]);
    const facts = {
      /** Settle-up currency: positions and transfers are in it (D58). */
      currency: agg.currency,
      // Each confirmed transfer, once, with the report it came from (edge or event-level cash, D64).
      carriedPayments: agg.confirmedTransfers().map((p) => ({ from: p.from, to: p.to, amount: p.amount.toString(), source: p.source, reportId: p.reportId })),
      receipts: agg.record.receipts.map((r) => {
        const st = calc.receipts.find((s) => s.receiptId === r.id)!;
        return {
          id: r.id,
          label: r.label,
          payerId: r.payerMemberId,
          version: r.version,
          /** The receipt's own currency; `payable`, lines, adjustments and `shares` are in it. */
          currency: r.currency,
          purchasedOn: agg.receiptDay(r),
          /** The purchase-day rate to the settle-up currency, fixed here (D61); null when already in it. */
          rate: st.rate ? st.rate.toWire() : null,
          settlePayable: st.settlePayable.toString(),
          settleShares: Object.fromEntries([...st.settleShares].filter(([, v]) => v > 0n).map(([k, v]) => [k, v.toString()])),
          payable: r.payableCentavos.toString(),
          equalSplit: r.equalSplit,
          ...(r.participantMemberIds.length ? { participantMemberIds: r.participantMemberIds } : {}),
          lines: r.lines.map((l) => ({ id: l.id, label: l.label, quantity: l.quantity, amount: l.amountCentavos.toString(), mode: l.mode })),
          adjustments: r.adjustments.map((a) => ({ id: a.id, kind: a.kind, label: a.label, amount: a.amountCentavos.toString(), scopeAll: a.scopeAll, eligibleLineIds: a.eligibleLineIds })),
          shares: [...st.shares.values()]
            .filter((s) => s.total > 0n || s.itemsGross > 0n)
            .map((s) => ({
              memberId: s.memberId,
              lines: Object.fromEntries([...s.lineShares].map(([k, v]) => [k, v.toString()])),
              discounts: Object.fromEntries([...s.discountShares].map(([k, v]) => [k, v.toString()])),
              charges: Object.fromEntries([...s.chargeShares].map(([k, v]) => [k, v.toString()])),
              itemsGross: s.itemsGross.toString(),
              discountTotal: s.discountTotal.toString(),
              chargeTotal: s.chargeTotal.toString(),
              total: s.total.toString(),
            })),
        };
      }),
      members: agg.record.members.map((m) => ({ id: m.id, seq: m.seq, displayName: m.displayName })),
    };
    await tx.snapshot.create({
      data: {
        eventId: agg.id,
        financialVersion: agg.record.financialVersion,
        policyVersion: agg.hasForeignReceipts() ? POLICY_VERSION_FX : POLICY_VERSION,
        facts,
        shares: { create: calc.positions.map((p) => ({ memberId: p.memberId, fundingCentavos: p.funding, costCentavos: p.cost, netCentavos: p.net })) },
        edges: { create: edges.map((e, i) => ({ position: i, fromMemberId: e.from, toMemberId: e.to, amountCentavos: e.amount })) },
      },
    });
    await this.audit(tx, agg.id, actorMemberId, "snapshot.frozen", { financialVersion: agg.record.financialVersion, edges: edges.length, auto: actorMemberId === null });
  }

  /**
   * During Pay, a cash confirmation (or its undo) changes who still owes whom
   * (D64). In the same locked transaction: supersede the active statement and
   * write a new one with the SAME receipt facts, shares and locked rates, the
   * new carried payments, and residual transfers planned from raw nets plus
   * every effective confirmed transfer. The event stays in Pay; old transfer
   * IDs become stale. `agg` must be reloaded after the cash write.
   */
  protected async replanStatement(tx: Tx, agg: EventAggregate, actorMemberId: string | null, detail: { reason: "cash_confirmed" | "cash_reversed"; cashReportId: string }): Promise<{ snapshotId: string }> {
    const prev = agg.activeSnapshot();
    if (!prev || agg.phase !== "SETTLING") throw new ConflictError("not_settling", "There is no frozen bill to update");
    const remaining = agg.remainingNets(prev.shares.map((x) => [x.memberId, x.netCentavos] as const));
    const edges = new SettlementPlanner().plan([...remaining]);
    const event = await this.bumpFinancial(tx, agg.id);
    const facts = {
      ...(prev.facts as Record<string, unknown>),
      carriedPayments: agg.confirmedTransfers().map((p) => ({ from: p.from, to: p.to, amount: p.amount.toString(), source: p.source, reportId: p.reportId })),
      revision: { ...detail, previousSnapshotId: prev.id },
    };
    await tx.snapshot.update({ where: { id: prev.id }, data: { status: "SUPERSEDED", supersededAt: new Date() } });
    const next = await tx.snapshot.create({
      data: {
        eventId: agg.id,
        financialVersion: event.financialVersion,
        policyVersion: prev.policyVersion,
        facts: facts as Prisma.InputJsonValue,
        shares: { create: prev.shares.map((x) => ({ memberId: x.memberId, fundingCentavos: x.fundingCentavos, costCentavos: x.costCentavos, netCentavos: x.netCentavos })) },
        edges: { create: edges.map((e, i) => ({ position: i, fromMemberId: e.from, toMemberId: e.to, amountCentavos: e.amount })) },
      },
    });
    await this.audit(tx, agg.id, actorMemberId, "snapshot.replanned", { ...detail, previousSnapshotId: prev.id, snapshotId: next.id, edges: edges.length, financialVersion: event.financialVersion });
    return { snapshotId: next.id };
  }
}
