import type { Tx } from "../db";
import { NotFoundError } from "../http/HttpError";
import { EventAggregate, type EventRecord } from "./EventAggregate";
import { RateService, receiptDay } from "../fx/RateService";
import type { Prisma } from "@/generated/prisma/client";
import type { DayRates } from "@/domain/fx/ExchangeRate";

/** Everything needed to evaluate one event; scoped strictly by event ID. */
export const EVENT_INCLUDE = {
  members: { orderBy: { seq: "asc" } },
  receipts: {
    orderBy: { position: "asc" },
    include: {
      lines: { orderBy: { position: "asc" }, include: { claims: true } },
      adjustments: { orderBy: { position: "asc" } },
      fundingAcks: true,
      receiptAcks: true,
    },
  },
  approvals: true,
  // Reversals and disputes are loaded only when the event has cash reports (one query instead of three per load).
  cashReports: { orderBy: { createdAt: "asc" } },
  snapshots: {
    orderBy: { createdAt: "asc" },
    include: {
      shares: true,
      edges: {
        orderBy: { position: "asc" },
        include: {
          reports: { orderBy: { createdAt: "asc" }, include: { reversal: true } },
          disputes: { orderBy: { createdAt: "asc" } },
        },
      },
    },
  },
} as const;

type LoadedEvent = Prisma.EventGetPayload<{ include: typeof EVENT_INCLUDE }>;

export class EventRepository {
  /** Lock the event row for the rest of the transaction (serialises all money writes). */
  async lock(tx: Tx, eventId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
    if (rows.length === 0) throw new NotFoundError("Event not found");
  }

  async load(tx: Tx, eventId: string): Promise<EventAggregate> {
    const loaded = await tx.event.findUnique({ where: { id: eventId }, include: EVENT_INCLUDE });
    if (!loaded) throw new NotFoundError("Event not found");
    const [event] = await this.hydrate(tx, [loaded]);
    return event;
  }

  /** Only live events where this browser's own actor is an active member. */
  async loadForHome(tx: Tx, actorId: string, cutoff: Date): Promise<EventAggregate[]> {
    const loaded = await tx.event.findMany({
      where: { members: { some: { actorId, active: true } }, createdAt: { gt: cutoff }, cancelled: false, phase: { not: "DONE" } },
      orderBy: { updatedAt: "desc" },
      include: EVENT_INCLUDE,
    });
    return this.hydrate(tx, loaded);
  }

  private async hydrate(tx: Tx, events: LoadedEvent[]) {
    const cashIds = events.flatMap((event) => event.cashReports.map((c) => c.id));
    // Only receipts in another currency need cached rates, and all reads stay on the supplied transaction.
    const rateDays = [...new Set(events.flatMap((event) => event.receipts.filter((r) => r.currency !== event.currency).map(receiptDay)))];
    // One after another, never Promise.all: inside a transaction every query shares one connection,
    // and node-postgres deprecates (pg 9 removes) issuing a query while another is still running on it.
    const reversals = cashIds.length ? await tx.cashReversal.findMany({ where: { reportId: { in: cashIds } } }) : [];
    const disputes = cashIds.length ? await tx.cashDispute.findMany({ where: { reportId: { in: cashIds } } }) : [];
    const rates = rateDays.length ? await RateService.load(tx, rateDays) : new Map<string, DayRates>();
    const reversalByReport = new Map(reversals.map((r) => [r.reportId, r]));
    const disputeByReport = new Map(disputes.map((d) => [d.reportId, d]));
    return events.map((loaded) => {
      const event: EventRecord = {
        ...loaded,
        cashReports: loaded.cashReports.map((c) => ({ ...c, reversal: reversalByReport.get(c.id) ?? null, dispute: disputeByReport.get(c.id) ?? null })),
      };
      return new EventAggregate(event, rates);
    });
  }
}
