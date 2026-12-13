/**
 * The organizer marks money owed by or to someone deactivated as settled
 * outside Hatian (D77), on real PostgreSQL and through the real route where
 * access is the point:
 * - only the organizer, as themselves, with a confirmed body, the amount left and the version they saw,
 * - one confirmed payment record for exactly what's left, appended and credited to the organizer,
 * - no amount, share or statement moves, and the event can then reach Done like any other,
 * - history, Activity and exports say the organizer marked it, and nobody can undo it in the app,
 * - it waits while a payment could still change the transfer, and never runs in a finished or cancelled event,
 * - racing another write on the same transfer, the books stay consistent whichever comes first.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { DomainError } from "@/domain/errors";
import { statusFor } from "@/server/http/HttpError";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { prisma } from "@/server/db";
import { SESSION_COOKIE } from "@/server/auth/SessionManager";
import { POST as settleRoute } from "@/app/api/events/[eventId]/edges/[edgeId]/settle/route";
import { eventWith, pesos, resetDb } from "./helpers";

const app = container();
const db = prisma();
beforeEach(() => resetDb(db));

const origin = () => config().APP_ORIGIN;
/** Nets by person, whatever order a list comes in. */
const nets = (positions: { memberId: string; net: string }[]) => Object.fromEntries(positions.map((p) => [p.memberId, p.net]));

/** The error a promise fails with: always a domain error with a clean 4xx message. */
async function failure(promise: Promise<unknown>): Promise<DomainError> {
  const e = await promise.then(() => null, (err: unknown) => err);
  if (!(e instanceof DomainError)) throw new Error(`Expected a domain error, got ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
  expect(statusFor(e)).toBeGreaterThanOrEqual(400);
  expect(statusFor(e)).toBeLessThan(500);
  expect(e.message).not.toMatch(/\.\s*$/);
  return e;
}

async function acceptEqual(caller: string, eventId: string, receiptId: string) {
  const view = await app.queries.view(caller, eventId);
  const r = view.receipts.find((x) => x.id === receiptId)!;
  return app.receipts.saveClaims(caller, receiptId, { receiptVersion: r.version, expectedClaimVersion: view.me.claimVersion, status: "finish", claims: [], acceptEqualSplit: true });
}

const deactivate = (by: string, eventId: string, memberId: string) => app.events.deactivateMember(by, eventId, memberId, { confirmed: true });

/**
 * Mark (organizer), Juan, Ana (admin), Ben and Lola (no phone). Mark paid Taxi
 * (PHP 400, Mark and Ana) and Juan paid Snacks (PHP 400, Juan and Ben), then
 * the bill froze: Ana owes Mark PHP 200 and Ben owes Juan PHP 200.
 */
async function frozen() {
  const ctx = await eventWith(app, ["Mark", "Juan", "Ana", "Ben"]);
  const { Mark, Juan, Ana, Ben } = ctx.people;
  await app.events.setAdmin(Mark.actorId, ctx.eventId, Ana.memberId, { isAdmin: true });
  const lolaId = (await app.events.addGuest(Mark.actorId, ctx.eventId, { displayName: "Lola" })).memberId;
  const Lola = { actorId: Mark.actorId, asMemberId: lolaId, memberId: lolaId };
  const taxi = await app.receipts.create(Mark.actorId, ctx.eventId, {
    label: "Taxi", payerMemberId: Mark.memberId, payable: pesos(400), equalSplit: true, participantMemberIds: [Mark.memberId, Ana.memberId],
    lines: [{ label: "Ride", quantity: 1, amount: pesos(400), mode: "SHARED" }], adjustments: [],
  });
  const snacks = await app.receipts.create(Juan.actorId, ctx.eventId, {
    label: "Snacks", payerMemberId: Juan.memberId, payable: pesos(400), equalSplit: true, participantMemberIds: [Juan.memberId, Ben.memberId],
    lines: [{ label: "Snacks", quantity: 1, amount: pesos(400), mode: "SHARED" }], adjustments: [],
  });
  await app.events.lockRoster(Mark.actorId, ctx.eventId);
  for (const p of [Mark, Ana]) await acceptEqual(p.actorId, ctx.eventId, taxi.receiptId);
  for (const p of [Juan, Ben]) await acceptEqual(p.actorId, ctx.eventId, snacks.receiptId);
  // Lola is in no receipt and pays nothing, so the bill doesn't wait for her.
  for (const p of [Mark, Juan, Ana, Ben]) await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
  const view = await app.queries.view(Mark.actorId, ctx.eventId);
  expect(view.event.phase).toBe("SETTLING");
  const edges = view.settlement!.edges.map((e) => [e.from, e.to, e.amount]);
  expect(edges).toEqual([[Ana.memberId, Mark.memberId, pesos(200)], [Ben.memberId, Juan.memberId, pesos(200)]]);
  const [anaToMark, benToJuan] = view.settlement!.edges.map((e) => e.id);
  return { ...ctx, Mark, Juan, Ana, Ben, Lola, anaToMark, benToJuan, positions: view.settlement!.positions };
}

type Frozen = Awaited<ReturnType<typeof frozen>>;

/** A payment reported and confirmed in the app, the usual way. */
async function paid(f: Frozen, from: "Ana" | "Ben", to: "Mark" | "Juan", edgeId: string, amount: string, key: string) {
  const { reportId } = await app.payments.report(f[from].actorId, edgeId, { amount, method: "CASH", idempotencyKey: key });
  await app.payments.verify(f[to].actorId, reportId, { expectedVersion: 1 });
  return reportId;
}

async function currentVersion(f: Frozen) {
  return (await app.queries.view(f.Mark.actorId, f.eventId)).event.financialVersion;
}

/** The organizer marks a transfer settled with the amount and version their screen shows. */
async function markSettled(f: Frozen, edgeId: string, patch: { by?: string; amount?: string; version?: number } = {}) {
  const view = await app.queries.view(f.Mark.actorId, f.eventId);
  const edge = view.settlement?.edges.find((e) => e.id === edgeId);
  return app.payments.markSettled(patch.by ?? f.Mark.actorId, f.eventId, edgeId, {
    confirmed: true,
    amount: patch.amount ?? edge?.markSettled?.amount ?? edge?.outstanding ?? "1",
    expectedFinancialVersion: patch.version ?? view.event.financialVersion,
  });
}

async function cookieFor(actorId: string) {
  const session = await app.sessions.issue(actorId);
  return `${SESSION_COOKIE}=${session.token}`;
}

function post(url: string, cookie: string | null, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`${origin()}${url}`, {
    method: "POST",
    headers: { origin: origin(), "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: JSON.stringify(body),
  });
}

describe("who can mark a payment settled", () => {
  it("only the organizer: not an admin, not the other person on it, not anyone else", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    for (const who of [f.Ana, f.Ben]) {
      const e = await failure(markSettled(f, f.benToJuan, { by: who.actorId }));
      expect([e.code, e.message]).toEqual(["owner_only", "Only the organizer can mark a payment settled"]);
    }
    // Someone deactivated can't reach the event at all.
    await expect(markSettled(f, f.benToJuan, { by: f.Juan.actorId })).rejects.toThrow(/not found/i);
    // A stranger: not found, as for any event of someone else's.
    const other = await eventWith(app, ["Tina"]);
    await expect(app.payments.markSettled(other.owner, f.eventId, f.benToJuan, { confirmed: true, amount: pesos(200), expectedFinancialVersion: 1 })).rejects.toThrow(/not found/i);
    expect(await db.paymentReport.count()).toBe(0);
    expect(await markSettled(f, f.benToJuan)).toEqual({ reportId: expect.any(String) });
  });

  it("the route needs the real organizer as themselves and a confirmed body with the amount and version", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const version = await currentVersion(f);
    const cookie = await cookieFor(f.Mark.actorId);
    const params = { params: Promise.resolve({ eventId: f.eventId, edgeId: f.benToJuan }) };
    const url = `/api/events/${f.eventId}/edges/${f.benToJuan}/settle`;
    const body = { confirmed: true, amount: pesos(200), expectedFinancialVersion: version };

    expect((await settleRoute(post(url, null, body), params)).status).toBe(401);
    const acting = await settleRoute(post(url, cookie, body, { "x-ateanne-act-as": f.Lola.memberId }), params);
    expect(acting.status).toBe(400);
    expect((await acting.json()).error.code).toBe("acting_not_supported");
    for (const bad of [{ ...body, confirmed: false }, { amount: body.amount, expectedFinancialVersion: version }, { confirmed: true, expectedFinancialVersion: version }, { confirmed: true, amount: body.amount }, { ...body, amount: 20000 }, { ...body, amount: "-1" }, { ...body, extra: 1 }]) {
      expect((await settleRoute(post(url, cookie, bad), params)).status).toBe(400);
    }
    const ben = await settleRoute(post(url, await cookieFor(f.Ben.actorId), body), params);
    expect([ben.status, (await ben.json()).error.code]).toEqual([403, "owner_only"]);
    const admin = await settleRoute(post(url, await cookieFor(f.Ana.actorId), body), params);
    expect([admin.status, (await admin.json()).error.code]).toEqual([403, "owner_only"]);
    expect(await db.paymentReport.count()).toBe(0);

    const ok = await settleRoute(post(url, cookie, body), params);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ reportId: expect.any(String) });
    const again = await settleRoute(post(url, cookie, body), params);
    expect([again.status, (await again.json()).error.code]).toEqual([409, "stale_version"]);
  });

  it("the view offers it only to the organizer, as themselves, and only on a transfer with someone deactivated", async () => {
    const f = await frozen();
    expect((await app.queries.view(f.Mark.actorId, f.eventId)).settlement!.edges.every((e) => e.markSettled === null)).toBe(true);
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const mark = await app.queries.view(f.Mark.actorId, f.eventId);
    const option = (view: typeof mark, id: string) => view.settlement!.edges.find((e) => e.id === id)!.markSettled;
    expect(option(mark, f.benToJuan)).toEqual({ amount: pesos(200), blockers: [] });
    expect(option(mark, f.anaToMark)).toBeNull();
    for (const viewer of [f.Ana.actorId, f.Ben.actorId, f.Lola]) expect(option(await app.queries.view(viewer, f.eventId), f.benToJuan)).toBeNull();
  });
});

describe("marking settled", () => {
  it("money owed to someone deactivated: what's left is confirmed, nothing else moves, and the event can close", async () => {
    const f = await frozen();
    const firstReport = await paid(f, "Ben", "Juan", f.benToJuan, pesos(50), "ben-juan-part-1");
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const before = await app.queries.view(f.Mark.actorId, f.eventId);
    expect(before.settlement!.edges.find((e) => e.id === f.benToJuan)!.markSettled).toEqual({ amount: pesos(150), blockers: [] });

    const { reportId } = await markSettled(f, f.benToJuan, { amount: pesos(150) });

    const after = await app.queries.view(f.Mark.actorId, f.eventId);
    const edge = after.settlement!.edges.find((e) => e.id === f.benToJuan)!;
    expect(edge).toMatchObject({ amount: pesos(200), verified: pesos(200), outstanding: "0", pending: "0", settled: true, markSettled: null });
    expect(edge.reports.map((r) => [r.id, r.amount, r.status, r.markedSettled, r.reversal])).toEqual([
      [firstReport, pesos(50), "VERIFIED", false, null],
      [reportId, pesos(150), "VERIFIED", true, null],
    ]);
    // Frozen shares and raw nets are untouched; only the payment side moved.
    expect(nets(after.settlement!.positions)).toEqual(nets(f.positions));
    expect(after.settlement!.positions.find((p) => p.memberId === f.Ben.memberId)!.remaining).toBe("0");
    expect(after.settlement!.positions.find((p) => p.memberId === f.Juan.memberId)!.remaining).toBe("0");
    expect(after.event.financialVersion).toBe(before.event.financialVersion + 1);
    const row = await db.paymentReport.findUniqueOrThrow({ where: { id: reportId } });
    expect([row.senderMemberId, row.recipientMemberId, row.amountCentavos, row.status, row.idempotencyKey]).toEqual([f.Ben.memberId, f.Juan.memberId, 15_000n, "VERIFIED", `settled:${f.benToJuan}:1`]);
    expect(row.decidedAt).not.toBeNull();

    // Ana still owes Mark, so not yet; once that's paid, the organizer can close it.
    expect(after.gates.done!.ready).toBe(false);
    await paid(f, "Ana", "Mark", f.anaToMark, pesos(200), "ana-mark-all-1");
    const ready = await app.queries.view(f.Mark.actorId, f.eventId);
    expect([ready.gates.done!.ready, ready.next.kind]).toEqual([true, "allPaid"]);
    await app.events.transition(f.Mark.actorId, f.eventId, { target: "DONE", expectedFinancialVersion: ready.event.financialVersion });
    expect((await app.queries.view(f.Mark.actorId, f.eventId)).event.phase).toBe("DONE");
  });

  it("money a deactivated person owes: the same from the other side, and the event closes by itself a day later", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Ben.memberId);
    const { reportId } = await markSettled(f, f.benToJuan);
    await paid(f, "Ana", "Mark", f.anaToMark, pesos(200), "ana-mark-all-2");
    const juan = await app.queries.view(f.Juan.actorId, f.eventId);
    const edge = juan.settlement!.edges.find((e) => e.id === f.benToJuan)!;
    expect(edge.settled).toBe(true);
    expect(edge.reports).toEqual([expect.objectContaining({ id: reportId, amount: pesos(200), status: "VERIFIED", markedSettled: true })]);
    expect(juan.gates.done!.ready).toBe(true);

    expect(await app.events.closeSettledEvents(new Date(Date.now() + 60 * 60 * 1000))).toBe(0);
    expect(await app.events.closeSettledEvents(new Date(Date.now() + 25 * 60 * 60 * 1000))).toBe(1);
    expect((await app.queries.view(f.Juan.actorId, f.eventId)).event.phase).toBe("DONE");
  });

  it("history, Activity and exports say the organizer marked it, never that cash was confirmed", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    // Until something is marked, the export reads exactly as before.
    const before = JSON.parse((await app.queries.export(f.Ana.actorId, f.eventId, "json")).body);
    expect(before.notice).toBe("Hatian manual record, not a bank statement: payments are participant reports confirmed by recipients");
    const { reportId } = await markSettled(f, f.benToJuan);

    const audit = await db.auditEvent.findMany({ where: { eventId: f.eventId, type: "payment.marked_settled" } });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorMemberId).toBe(f.Mark.memberId);
    expect(audit[0].detail).toEqual({ reportId, edgeId: f.benToJuan, from: f.Ben.memberId, to: f.Juan.memberId, amount: pesos(200), deactivated: [f.Juan.memberId] });
    expect((await app.queries.activity(f.Ana.actorId, f.eventId))[0]).toMatchObject({ type: "payment.marked_settled", actorMemberId: f.Mark.memberId, onBehalfOf: null, forMemberId: null });

    const json = JSON.parse((await app.queries.export(f.Ana.actorId, f.eventId, "json")).body);
    expect(json.notice).toBe("Hatian manual record, not a bank statement: payments are participant reports confirmed by recipients, except money with someone deactivated that the organizer marked settled outside Hatian");
    const transfer = json.settlement.transfers.find((t: { from: string; to: string }) => t.from === "Ben" && t.to === "Juan");
    expect(transfer).toMatchObject({ amount: "200.00", verified: "200.00", pending: "0.00" });
    expect(transfer.reports).toEqual([expect.objectContaining({ amount: "200.00", method: "OUTSIDE_HATIAN", markedSettledBy: "Mark", status: "VERIFIED", reversed: false })]);
    const csv = (await app.queries.export(f.Ana.actorId, f.eventId, "csv")).body;
    expect(csv).toContain("payment_report,Ben → Juan,Ben,OUTSIDE_HATIAN,200.00,PHP,200.00,,,VERIFIED (marked settled outside Hatian by the organizer)");
    expect(csv).not.toMatch(/payment_report,Ben → Juan,Ben,CASH/);
  });

  it("nobody can undo it in the app, and a double tap marks once", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Ben.memberId);
    const version = await currentVersion(f);
    const { reportId } = await markSettled(f, f.benToJuan, { version });

    // The same screen again: the version moved, so it must refresh first.
    expect((await failure(markSettled(f, f.benToJuan, { version, amount: pesos(200) }))).code).toBe("stale_version");
    // A fresh screen: nothing is left to mark.
    const settled = await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }));
    expect([settled.code, settled.message]).toEqual(["already_settled", "This payment is already settled"]);
    expect(await db.paymentReport.count({ where: { edgeId: f.benToJuan } })).toBe(1);
    expect(await db.auditEvent.count({ where: { eventId: f.eventId, type: "payment.marked_settled" } })).toBe(1);

    // Juan never confirmed it, so his one undo doesn't apply; it isn't a pending report either.
    const undo = await failure(app.payments.reverse(f.Juan.actorId, reportId, { reason: "I never got this" }));
    expect([undo.code, undo.message]).toEqual(["marked_settled", "The organizer marked this settled outside Hatian, so it can’t be undone"]);
    expect((await failure(app.payments.reject(f.Juan.actorId, reportId, { reason: "Not mine", expectedVersion: 1 }))).code).toBe("not_pending");
    expect(await db.paymentReversal.count()).toBe(0);
    expect((await app.queries.view(f.Juan.actorId, f.eventId)).settlement!.edges.find((e) => e.id === f.benToJuan)!.settled).toBe(true);
  });

  it("a payment plan re-planned afterwards keeps it, and the old transfer can't be marked again", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const { reportId } = await markSettled(f, f.benToJuan);
    // Ana hands Mark cash and he confirms it: the plan is re-planned with new transfers (D64).
    const cash = await app.cash.report(f.Ana.actorId, f.eventId, { recipientMemberId: f.Mark.memberId, amount: pesos(200), idempotencyKey: "ana-mark-cash-1" });
    await app.cash.verify(f.Mark.actorId, cash.reportId, { expectedVersion: 1 });

    const view = await app.queries.view(f.Mark.actorId, f.eventId);
    expect(view.settlement!.edges).toEqual([]);
    expect(view.paymentHistory).toEqual([expect.objectContaining({ id: reportId, from: f.Ben.memberId, to: f.Juan.memberId, amount: pesos(200), status: "VERIFIED", markedSettled: true })]);
    expect(view.gates.done!.ready).toBe(true);
    const json = JSON.parse((await app.queries.export(f.Mark.actorId, f.eventId, "json")).body);
    expect(json.priorPaymentHistory).toEqual([expect.objectContaining({ reportId, method: "OUTSIDE_HATIAN", markedSettledBy: "Mark", status: "VERIFIED" })]);
    const csv = (await app.queries.export(f.Mark.actorId, f.eventId, "csv")).body;
    expect(csv).toMatch(/prior_payment_report,Ben → Juan \(version \d+\),Ben,OUTSIDE_HATIAN,200\.00,PHP,200\.00,,,VERIFIED \(marked settled outside Hatian by the organizer\)/);

    const stale = await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }));
    expect(stale.code).toBe("stale_transfer");
    await app.events.transition(f.Mark.actorId, f.eventId, { target: "DONE", expectedFinancialVersion: view.event.financialVersion });
  });
});

describe("what it refuses", () => {
  it("a transfer nobody in it was deactivated from, or an amount other than what's left", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const usual = await failure(markSettled(f, f.anaToMark, { amount: pesos(200) }));
    expect([usual.code, usual.message]).toEqual(["not_deactivated", "Nobody in this payment was deactivated, so it’s paid and confirmed as usual"]);
    for (const amount of [pesos(150), pesos(250)]) {
      const e = await failure(markSettled(f, f.benToJuan, { amount }));
      expect([e.code, e.message, e.details]).toEqual(["amount_changed", "PHP 200.00 is left on this payment now, so check it again", { outstanding: pesos(200) }]);
    }
    await expect(markSettled(f, "c000000000000000000000000", { amount: pesos(200) })).rejects.toThrow(/not found/i);
    expect(await db.paymentReport.count()).toBe(0);
  });

  it("an old screen: the event changed since it loaded", async () => {
    const f = await frozen();
    const opened = await currentVersion(f);
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    // Deactivating during Pay moves the version too, so a screen from before must refresh first.
    const e = await failure(markSettled(f, f.benToJuan, { version: opened, amount: pesos(200) }));
    expect([e.code, e.message]).toEqual(["stale_version", "The event changed while you were looking, so refresh and check again"]);
    expect(await db.paymentReport.count()).toBe(0);
  });

  it("waits while a cash payment waits for a decision, then works on the re-planned transfer", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const cash = await app.cash.report(f.Ana.actorId, f.eventId, { recipientMemberId: f.Mark.memberId, amount: pesos(100), idempotencyKey: "ana-mark-cash-2" });
    const waiting = await app.queries.view(f.Mark.actorId, f.eventId);
    const reason = "Payments are paused until the waiting cash payment is confirmed or sorted out";
    expect(waiting.settlement!.edges.find((e) => e.id === f.benToJuan)!.markSettled).toEqual({ amount: pesos(200), blockers: [reason] });
    // Nothing the organizer can do on it yet, so it isn't one of their tasks.
    expect(waiting.group.members.find((g) => g.memberId === f.Mark.memberId)!.tasks.some((t) => t.kind === "markSettled")).toBe(false);
    const e = await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }));
    expect([e.code, e.message, e.details?.blockers]).toEqual(["settle_blocked", "This payment can’t be marked settled yet", [reason]]);

    await app.cash.verify(f.Mark.actorId, cash.reportId, { expectedVersion: 1 });
    const replanned = await app.queries.view(f.Mark.actorId, f.eventId);
    const edge = replanned.settlement!.edges.find((x) => x.from === f.Ben.memberId && x.to === f.Juan.memberId)!;
    expect(edge.id).not.toBe(f.benToJuan);
    expect(edge.markSettled).toEqual({ amount: pesos(200), blockers: [] });
    await markSettled(f, edge.id);
    expect((await app.queries.view(f.Mark.actorId, f.eventId)).settlement!.edges.find((x) => x.id === edge.id)!.settled).toBe(true);
  });

  it("waits while a payment on it waits for a decision or is disputed", async () => {
    // The app can't get there today: deactivation waits for every payment with the person (D76), and nobody can
    // report on such a transfer afterwards. These rows are written directly to prove the guard holds if that changes.
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    const pending = await db.paymentReport.create({ data: { edgeId: f.benToJuan, senderMemberId: f.Ben.memberId, recipientMemberId: f.Juan.memberId, amountCentavos: 5_000n, method: "CASH", idempotencyKey: "legacy-pending-1" } });
    const view = await app.queries.view(f.Mark.actorId, f.eventId);
    expect(view.settlement!.edges.find((e) => e.id === f.benToJuan)!.markSettled).toEqual({ amount: pesos(200), blockers: ["Ben’s payment to Juan is waiting to be confirmed"] });
    expect((await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }))).details?.blockers).toEqual(["Ben’s payment to Juan is waiting to be confirmed"]);

    await db.paymentReport.update({ where: { id: pending.id }, data: { status: "REJECTED", decidedAt: new Date() } });
    await db.dispute.create({ data: { edgeId: f.benToJuan, rejectedReportId: pending.id } });
    expect((await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }))).details?.blockers).toEqual(["Ben and Juan still need to sort out a payment"]);
    expect(await db.paymentReport.count({ where: { status: "VERIFIED" } })).toBe(0);
  });

  it("never in a cancelled or finished event", async () => {
    const f = await frozen();
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
    await app.events.setCancelled(f.Mark.actorId, f.eventId, true);
    const cancelled = await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }));
    expect([cancelled.code, cancelled.message]).toEqual(["event_cancelled", "This event was cancelled, so nothing can be marked settled"]);
    expect((await app.queries.view(f.Mark.actorId, f.eventId)).settlement!.edges.every((e) => e.markSettled === null)).toBe(true);
    await app.events.setCancelled(f.Mark.actorId, f.eventId, false);

    await markSettled(f, f.benToJuan);
    await paid(f, "Ana", "Mark", f.anaToMark, pesos(200), "ana-mark-all-3");
    await app.events.transition(f.Mark.actorId, f.eventId, { target: "DONE", expectedFinancialVersion: await currentVersion(f) });
    const done = await failure(markSettled(f, f.benToJuan, { amount: pesos(200) }));
    expect([done.code, done.message]).toEqual(["event_done", "Done events are read-only"]);
    expect((await app.queries.view(f.Mark.actorId, f.eventId)).settlement!.edges.every((e) => e.markSettled === null)).toBe(true);
  });
});

describe("what's next", () => {
  it("the organizer is asked to mark it, everyone else waits on them, and then everyone's paid", async () => {
    const f = await frozen();
    await app.payments.setInstructions(f.Mark.actorId, f.eventId, { acceptsCash: true });
    await deactivate(f.Mark.actorId, f.eventId, f.Ben.memberId);
    const task = { kind: "markSettled", transferId: f.benToJuan, fromId: f.Ben.memberId, toId: f.Juan.memberId, amount: pesos(200) };
    expect((await app.queries.view(f.Mark.actorId, f.eventId)).next).toEqual(task);
    const juan = await app.queries.view(f.Juan.actorId, f.eventId);
    expect(juan.next).toMatchObject({ kind: "waiting", step: "pay" });
    expect(juan.next.kind === "waiting" && juan.next.on).toContainEqual({ memberId: f.Mark.memberId, task });
    // Only the organizer is asked: acting for a guest, the organizer sees the guest's list, and it has nothing.
    const asLola = await app.queries.view(f.Lola, f.eventId);
    expect([asLola.next.kind, asLola.group.members.find((g) => g.memberId === f.Lola.memberId)!.tasks]).toEqual(["waiting", []]);

    await markSettled(f, f.benToJuan);
    await paid(f, "Ana", "Mark", f.anaToMark, pesos(200), "ana-mark-all-4");
    for (const who of [f.Mark.actorId, f.Juan.actorId, f.Ana.actorId]) expect((await app.queries.view(who, f.eventId)).next).toEqual({ kind: "allPaid" });
  });
});

describe("racing", () => {
  /**
   * Starts two requests while the event's row lock is held, `first` clearly
   * before `second`, so both are in flight and waiting on the lock together;
   * PostgreSQL then grants it in that order.
   */
  async function queuedOnLock<A, B>(eventId: string, first: () => Promise<A>, second: () => Promise<B>) {
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let a!: Promise<A>;
    let b!: Promise<B>;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
      a = first();
      a.catch(() => undefined);
      await pause(200);
      b = second();
      b.catch(() => undefined);
      await pause(200);
    }, { timeout: 10_000 });
    return Promise.allSettled([a, b]);
  }

  it("marking while the recipient undoes an earlier confirmation: whichever comes first wins, and the books agree", async () => {
    for (const order of ["mark first", "undo first"] as const) {
      await resetDb(db);
      const f = await frozen();
      const earlier = await paid(f, "Ben", "Juan", f.benToJuan, pesos(50), "ben-juan-part-2");
      await deactivate(f.Mark.actorId, f.eventId, f.Ben.memberId);
      // The organizer's screen shows PHP 150.00 left.
      const version = await currentVersion(f);
      const mark = () => app.payments.markSettled(f.Mark.actorId, f.eventId, f.benToJuan, { confirmed: true, amount: pesos(150), expectedFinancialVersion: version });
      const undo = () => app.payments.reverse(f.Juan.actorId, earlier, { reason: "That one never came" });
      const [marked, undone] = order === "mark first"
        ? await queuedOnLock(f.eventId, mark, undo)
        : await queuedOnLock(f.eventId, undo, mark).then(([u, m]) => [m, u] as const);

      // The undo is Juan's own and always goes through.
      expect(undone.status).toBe("fulfilled");
      const edge = (await app.queries.view(f.Mark.actorId, f.eventId)).settlement!.edges.find((e) => e.id === f.benToJuan)!;
      if (order === "mark first") {
        // Marked PHP 150.00, then PHP 50.00 reopened: only that is left, and it can be marked too.
        expect(marked.status).toBe("fulfilled");
        expect([edge.verified, edge.outstanding, edge.markSettled]).toEqual([pesos(150), pesos(50), { amount: pesos(50), blockers: [] }]);
        await markSettled(f, f.benToJuan, { amount: pesos(50) });
        const keys = (await db.paymentReport.findMany({ where: { edgeId: f.benToJuan, idempotencyKey: { startsWith: "settled:" } }, orderBy: { createdAt: "asc" } })).map((r) => r.idempotencyKey);
        expect(keys).toEqual([`settled:${f.benToJuan}:1`, `settled:${f.benToJuan}:2`]);
      } else {
        // The whole PHP 200.00 is open again, so the PHP 150.00 the screen showed is refused and nothing is written.
        expect(marked.status).toBe("rejected");
        const e = await failure(Promise.reject((marked as PromiseRejectedResult).reason));
        expect([e.code, e.details]).toEqual(["amount_changed", { outstanding: pesos(200) }]);
        expect([edge.verified, edge.outstanding]).toEqual(["0", pesos(200)]);
        expect(await db.paymentReport.count({ where: { edgeId: f.benToJuan, idempotencyKey: { startsWith: "settled:" } } })).toBe(0);
      }
      const after = await app.queries.view(f.Mark.actorId, f.eventId);
      expect(nets(after.settlement!.positions)).toEqual(nets(f.positions));
    }
  });

  it("two taps at once, racing freely: exactly one marks it, every time", async () => {
    for (let i = 0; i < 3; i++) {
      await resetDb(db);
      const f = await frozen();
      await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);
      const version = await currentVersion(f);
      const tap = () => app.payments.markSettled(f.Mark.actorId, f.eventId, f.benToJuan, { confirmed: true, amount: pesos(200), expectedFinancialVersion: version });
      const results = await Promise.allSettled([tap(), tap()]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const loser = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
      expect((await failure(Promise.reject(loser.reason))).code).toBe("stale_version");
      expect(await db.paymentReport.count({ where: { edgeId: f.benToJuan } })).toBe(1);
      expect(await db.auditEvent.count({ where: { eventId: f.eventId, type: "payment.marked_settled" } })).toBe(1);
    }
  });
});
