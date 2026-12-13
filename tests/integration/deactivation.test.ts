/**
 * Deactivating someone who already has money in an event (D76, FR-18, AT-19),
 * on real PostgreSQL and through the real routes where access is the point:
 * - only the organizer (anyone) or an admin (guests) can do it, never while acting,
 * - their phone, recovery key and anyone acting for them lose the event at once,
 * - every receipt, claim, statement line and payment stays, by name, and no total moves,
 * - it waits while something still waits on them, and a receipt holding their money stays as it is,
 * - a payment to them can't be recorded any more, and the open money says why (the organizer can mark it settled, D77),
 * - racing a payment, exactly one of the two wins and the books stay consistent.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { DomainError } from "@/domain/errors";
import { statusFor } from "@/server/http/HttpError";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { prisma } from "@/server/db";
import { SESSION_COOKIE } from "@/server/auth/SessionManager";
import type { Caller } from "@/server/services/BaseService";
import { GET as getView } from "@/app/api/events/[eventId]/route";
import { GET as getActivity } from "@/app/api/events/[eventId]/activity/route";
import { POST as deactivateRoute } from "@/app/api/events/[eventId]/members/[memberId]/deactivate/route";
import { POST as joinRoute } from "@/app/api/events/join/route";
import { POST as recoverRoute } from "@/app/api/recover/route";
import { eventWith, pesos, resetDb } from "./helpers";

// The app the routes use, so join codes and sessions made here work through them too.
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

async function claim(caller: Caller, eventId: string, receiptId: string, claims: { lineId: string; units: number }[], status: "finish" | "draft" | "none" = "finish") {
  const view = await app.queries.view(caller, eventId);
  const r = view.receipts.find((x) => x.id === receiptId)!;
  return app.receipts.saveClaims(caller, receiptId, { receiptVersion: r.version, expectedClaimVersion: view.me.claimVersion, status, claims });
}

async function acceptEqual(caller: Caller, eventId: string, receiptId: string) {
  const view = await app.queries.view(caller, eventId);
  const r = view.receipts.find((x) => x.id === receiptId)!;
  return app.receipts.saveClaims(caller, receiptId, { receiptVersion: r.version, expectedClaimVersion: view.me.claimVersion, status: "finish", claims: [], acceptEqualSplit: true });
}

const deactivate = (by: string, eventId: string, memberId: string) => app.events.deactivateMember(by, eventId, memberId, { confirmed: true });

/**
 * Mark (organizer), Juan, Ana (admin) and Lola (no phone). Juan typed and paid
 * Dinner, PHP 1,000: a PHP 600 platter shared by Mark, Juan and Lola, and four
 * PHP 100 beers (Mark 1, Juan 2, Lola 1). Ana had nothing. Still collecting.
 */
async function dinner() {
  const ctx = await eventWith(app, ["Mark", "Juan", "Ana"]);
  const { Mark, Juan, Ana } = ctx.people;
  await app.events.setAdmin(Mark.actorId, ctx.eventId, Ana.memberId, { isAdmin: true });
  const lolaId = (await app.events.addGuest(Mark.actorId, ctx.eventId, { displayName: "Lola" })).memberId;
  const Lola = { actorId: Mark.actorId, asMemberId: lolaId, memberId: lolaId };
  const { receiptId } = await app.receipts.create(Juan.actorId, ctx.eventId, {
    label: "Dinner", payerMemberId: Juan.memberId, payable: pesos(1000),
    lines: [
      { label: "Platter", quantity: 1, amount: pesos(600), mode: "SHARED" },
      { label: "Beer", quantity: 4, amount: pesos(400), mode: "UNITS" },
    ],
    adjustments: [],
  });
  const [platter, beer] = (await app.queries.view(Mark.actorId, ctx.eventId)).receipts[0].lines;
  await claim(Mark.actorId, ctx.eventId, receiptId, [{ lineId: platter.id, units: 1 }, { lineId: beer.id, units: 1 }]);
  await claim(Juan.actorId, ctx.eventId, receiptId, [{ lineId: platter.id, units: 1 }, { lineId: beer.id, units: 2 }]);
  await claim(Lola, ctx.eventId, receiptId, [{ lineId: platter.id, units: 1 }, { lineId: beer.id, units: 1 }]);
  await claim(Ana.actorId, ctx.eventId, receiptId, [], "none");
  return { ...ctx, Mark, Juan, Ana, Lola, receiptId, platter, beer };
}

/**
 * Everyone on one receipt per payer, split equally, then frozen: Juan paid
 * Snacks (PHP 400, Juan and Ana), Mark paid Taxi (PHP 400, Mark and Ben).
 */
async function frozenFour() {
  const ctx = await eventWith(app, ["Mark", "Juan", "Ana", "Ben"]);
  const { Mark, Juan, Ana, Ben } = ctx.people;
  const snacks = await app.receipts.create(Juan.actorId, ctx.eventId, {
    label: "Snacks", payerMemberId: Juan.memberId, payable: pesos(400), equalSplit: true, participantMemberIds: [Juan.memberId, Ana.memberId],
    lines: [{ label: "Snacks", quantity: 1, amount: pesos(400), mode: "SHARED" }], adjustments: [],
  });
  const taxi = await app.receipts.create(Mark.actorId, ctx.eventId, {
    label: "Taxi", payerMemberId: Mark.memberId, payable: pesos(400), equalSplit: true, participantMemberIds: [Mark.memberId, Ben.memberId],
    lines: [{ label: "Ride", quantity: 1, amount: pesos(400), mode: "SHARED" }], adjustments: [],
  });
  await app.events.lockRoster(Mark.actorId, ctx.eventId);
  for (const p of [Juan, Ana]) await acceptEqual(p.actorId, ctx.eventId, snacks.receiptId);
  for (const p of [Mark, Ben]) await acceptEqual(p.actorId, ctx.eventId, taxi.receiptId);
  for (const p of [Mark, Juan, Ana, Ben]) await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
  const view = await app.queries.view(Mark.actorId, ctx.eventId);
  expect(view.event.phase).toBe("SETTLING");
  return { ...ctx, Mark, Juan, Ana, Ben, view };
}

/** Juan paid PHP 1,000 for Juan and Ana, frozen: Ana owes Juan PHP 500 (Mark only organizes). */
async function anaOwesJuan() {
  const ctx = await eventWith(app, ["Mark", "Juan", "Ana"]);
  const { Mark, Juan, Ana } = ctx.people;
  const { receiptId } = await app.receipts.create(Juan.actorId, ctx.eventId, {
    label: "Dinner", payerMemberId: Juan.memberId, payable: pesos(1000), equalSplit: true, participantMemberIds: [Juan.memberId, Ana.memberId],
    lines: [{ label: "Everything", quantity: 1, amount: pesos(1000), mode: "SHARED" }], adjustments: [],
  });
  await app.events.lockRoster(Mark.actorId, ctx.eventId);
  for (const p of [Juan, Ana]) await acceptEqual(p.actorId, ctx.eventId, receiptId);
  for (const p of [Mark, Juan, Ana]) await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
  const view = await app.queries.view(Mark.actorId, ctx.eventId);
  expect(view.event.phase).toBe("SETTLING");
  const edge = view.settlement!.edges.find((e) => e.to === Juan.memberId)!;
  expect([edge.from, edge.amount]).toEqual([Ana.memberId, pesos(500)]);
  return { ...ctx, Mark, Juan, Ana, edgeId: edge.id };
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

describe("who can deactivate", () => {
  it("the organizer anyone, an admin only someone without a phone, nobody else and never the organizer", async () => {
    const d = await dinner();
    expect((await failure(deactivate(d.Juan.actorId, d.eventId, d.Lola.memberId))).code).toBe("not_manager");
    expect((await failure(deactivate(d.Ana.actorId, d.eventId, d.Juan.memberId))).code).toBe("owner_only");
    expect((await failure(deactivate(d.Mark.actorId, d.eventId, d.Mark.memberId))).code).toBe("cannot_deactivate_owner");
    expect((await failure(deactivate(d.Ana.actorId, d.eventId, d.Mark.memberId))).code).toBe("cannot_deactivate_owner");
    // It can't be undone, so the request must say it was confirmed.
    await expect(app.events.deactivateMember(d.Mark.actorId, d.eventId, d.Lola.memberId, { confirmed: false } as never)).rejects.toThrow();
    await expect(app.events.deactivateMember(d.Mark.actorId, d.eventId, d.Lola.memberId, {} as never)).rejects.toThrow();
    expect((await db.member.findMany({ where: { eventId: d.eventId, active: false } }))).toEqual([]);
    // Someone else's event: not found, as for any stranger.
    const other = await eventWith(app, ["Tina"]);
    await expect(deactivate(d.Mark.actorId, other.eventId, other.people.Tina.memberId)).rejects.toThrow(/not found/i);
    await expect(deactivate(d.Mark.actorId, d.eventId, other.people.Tina.memberId)).rejects.toThrow(/not found/i);

    expect(await deactivate(d.Ana.actorId, d.eventId, d.Lola.memberId)).toEqual({ phase: "COLLECTING" });
    expect(await deactivate(d.Mark.actorId, d.eventId, d.Juan.memberId)).toEqual({ phase: "COLLECTING" });
  });

  it("the route needs the real organizer: not while acting for a guest, and a confirmed body", async () => {
    const d = await dinner();
    const cookie = await cookieFor(d.Mark.actorId);
    const params = { params: Promise.resolve({ eventId: d.eventId, memberId: d.Juan.memberId }) };
    const url = `/api/events/${d.eventId}/members/${d.Juan.memberId}/deactivate`;
    const acting = await deactivateRoute(post(url, cookie, { confirmed: true }, { "x-ateanne-act-as": d.Lola.memberId }), params);
    expect(acting.status).toBe(400);
    expect((await acting.json()).error.code).toBe("acting_not_supported");
    expect((await deactivateRoute(post(url, cookie, { confirmed: false }), params)).status).toBe(400);
    expect((await deactivateRoute(post(url, null, { confirmed: true }), params)).status).toBe(401);
    expect((await deactivateRoute(post(url, await cookieFor(d.Juan.actorId), { confirmed: true }), { params: Promise.resolve({ eventId: d.eventId, memberId: d.Lola.memberId }) })).status).toBe(403);
    const ok = await deactivateRoute(post(url, cookie, { confirmed: true }), params);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ phase: "COLLECTING" });
  });

  it("the view tells only the organizer or admin what still has to happen first", async () => {
    const d = await dinner();
    const markView = await app.queries.view(d.Mark.actorId, d.eventId);
    const by = (id: string) => markView.members.find((m) => m.id === id)!;
    expect(by(d.Juan.memberId).deactivationBlockers).toEqual([]);
    expect(by(d.Lola.memberId).deactivationBlockers).toEqual([]);
    expect(by(d.Mark.memberId).deactivationBlockers).toBeNull();
    const anaView = await app.queries.view(d.Ana.actorId, d.eventId);
    expect(anaView.members.find((m) => m.id === d.Lola.memberId)!.deactivationBlockers).toEqual([]);
    expect(anaView.members.find((m) => m.id === d.Juan.memberId)!.deactivationBlockers).toBeNull();
    const juanView = await app.queries.view(d.Juan.actorId, d.eventId);
    expect(juanView.members.every((m) => m.deactivationBlockers === null)).toBe(true);
    // Acting for Lola, the organizer sees what Lola sees.
    const asLola = await app.queries.view(d.Lola, d.eventId);
    expect(asLola.members.every((m) => m.deactivationBlockers === null)).toBe(true);
  });
});

describe("access ends at once", () => {
  it("their phone, their recovery key and the join code stop working for this event, and nothing else of theirs", async () => {
    const d = await dinner();
    const { recoveryKey } = await app.recovery.rotate(d.Juan.actorId, d.eventId);
    const juanCookie = await cookieFor(d.Juan.actorId);
    const viewParams = { params: Promise.resolve({ eventId: d.eventId }) };
    const read = () => getView(new NextRequest(`${origin()}/api/events/${d.eventId}`, { headers: { cookie: juanCookie } }), viewParams);
    expect((await read()).status).toBe(200);
    const elsewhere = await app.events.create(d.Juan.actorId, { title: "Juan's trip", displayName: "Juan" });

    await deactivate(d.Mark.actorId, d.eventId, d.Juan.memberId);

    // The same signed-in phone: the event is gone for it, reads and writes alike.
    expect((await read()).status).toBe(404);
    const activity = await getActivity(new NextRequest(`${origin()}/api/events/${d.eventId}/activity`, { headers: { cookie: juanCookie } }), viewParams);
    expect(activity.status).toBe(404);
    await expect(app.queries.view(d.Juan.actorId, d.eventId)).rejects.toThrow(/not found/i);
    await expect(claim(d.Juan.actorId, d.eventId, d.receiptId, [], "none")).rejects.toThrow(/not found/i);
    await expect(app.events.updateMe(d.Juan.actorId, d.eventId, { displayName: "Juan 2" })).rejects.toThrow(/not found/i);
    expect((await app.events.listForActor(d.Juan.actorId)).map((e) => e.eventId)).toEqual([elsewhere.eventId]);
    // Their session still works everywhere else: only this event's access ended.
    expect((await app.queries.view(d.Juan.actorId, elsewhere.eventId)).me.displayName).toBe("Juan");

    // The join code can't bring the same phone back in as someone new.
    const rejoin = await joinRoute(post("/api/events/join", juanCookie, { code: d.joinCode, displayName: "Juan again" }), { params: Promise.resolve({}) });
    expect(rejoin.status).toBe(403);
    expect((await rejoin.json()).error.code).toBe("member_inactive");
    // Their recovery key opens nothing, on any phone.
    const recovered = await recoverRoute(post("/api/recover", null, { key: recoveryKey }), { params: Promise.resolve({}) });
    expect(recovered.status).toBe(410);
    expect((await recovered.json()).error.code).toBe("member_inactive");
    expect((await failure(app.recovery.reissue(d.Mark.actorId, d.eventId, d.Juan.memberId, { identityConfirmed: true }))).message).toMatch(/no longer/);
    expect(await db.member.count({ where: { eventId: d.eventId } })).toBe(4);
  });

  it("nobody can act for a deactivated guest or give them a key any more, and Activity names them", async () => {
    const d = await dinner();
    await deactivate(d.Ana.actorId, d.eventId, d.Lola.memberId);
    expect((await failure(app.queries.view(d.Lola, d.eventId))).message).toMatch(/no longer on the roster/);
    await expect(claim(d.Lola, d.eventId, d.receiptId, [], "none")).rejects.toThrow(/no longer on the roster/);
    expect((await failure(app.events.guestAccessKey(d.Mark.actorId, d.eventId, d.Lola.memberId))).message).toBe("Lola was deactivated");

    const audit = await db.auditEvent.findMany({ where: { eventId: d.eventId, type: "member.deactivated" } });
    expect(audit).toHaveLength(1);
    expect(audit[0].actorMemberId).toBe(d.Ana.memberId);
    expect(audit[0].detail).toEqual({ memberId: d.Lola.memberId, displayName: "Lola", guest: true, wasAdmin: false });
    const recent = await app.queries.activity(d.Mark.actorId, d.eventId);
    expect(recent[0]).toMatchObject({ type: "member.deactivated", actorMemberId: d.Ana.memberId, forMemberId: d.Lola.memberId, onBehalfOf: null });

    // A second tap changes nothing and writes nothing.
    expect(await deactivate(d.Mark.actorId, d.eventId, d.Lola.memberId)).toEqual({ phase: "COLLECTING" });
    expect(await db.auditEvent.count({ where: { eventId: d.eventId, type: "member.deactivated" } })).toBe(1);
  });

  it("an admin who is deactivated stops being an admin", async () => {
    const d = await dinner();
    await deactivate(d.Mark.actorId, d.eventId, d.Ana.memberId);
    const ana = await db.member.findUniqueOrThrow({ where: { id: d.Ana.memberId } });
    expect([ana.active, ana.isAdmin, ana.actorId]).toEqual([false, false, d.Ana.actorId]);
    expect(ana.recoveryExpiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    const audit = await db.auditEvent.findFirstOrThrow({ where: { eventId: d.eventId, type: "member.deactivated" } });
    expect(audit.detail).toMatchObject({ guest: false, wasAdmin: true });
  });
});

describe("the money stays", () => {
  it("every total, share and balance is the same before and after, with their name on it", async () => {
    const d = await dinner();
    const before = await app.queries.view(d.Mark.actorId, d.eventId);
    expect(before.calculation.ok).toBe(true);
    await deactivate(d.Mark.actorId, d.eventId, d.Juan.memberId);
    const after = await app.queries.view(d.Mark.actorId, d.eventId);
    expect(after.calculation).toEqual(before.calculation);
    expect(after.balances).toEqual(before.balances);
    const juan = after.calculation.positions.find((p) => p.memberId === d.Juan.memberId)!;
    expect([juan.funding, juan.cost, juan.net]).toEqual([pesos(1000), pesos(400), pesos(600)]);
    expect(after.members.find((m) => m.id === d.Juan.memberId)).toMatchObject({ displayName: "Juan", active: false, referenced: true });
    expect(after.receipts[0]).toMatchObject({ payerId: d.Juan.memberId, authorId: d.Juan.memberId, fundingAcknowledged: true, lockedBy: [d.Juan.memberId], canEdit: false });
    expect(after.receipts[0].lines[1].claims).toContainEqual({ memberId: d.Juan.memberId, units: 2, stale: false });

    const exported = JSON.parse((await app.queries.export(d.Mark.actorId, d.eventId, "json")).body);
    expect(exported.members).toContainEqual(expect.objectContaining({ displayName: "Juan", active: false }));
    expect(exported.receipts[0].payer).toBe("Juan");
    expect(exported.receipts[0].lines[1].consumers).toContainEqual({ member: "Juan", units: 2 });
  });

  it("an equal share someone accepted stays theirs through the freeze, and nobody else's share moves", async () => {
    const ctx = await eventWith(app, ["Mark", "Juan", "Ana"]);
    const { Mark, Juan, Ana } = ctx.people;
    const { receiptId } = await app.receipts.create(Mark.actorId, ctx.eventId, {
      label: "Breakfast", payerMemberId: Mark.memberId, payable: pesos(1000), equalSplit: true,
      lines: [{ label: "Silog", quantity: 1, amount: pesos(1000), mode: "SHARED" }], adjustments: [],
    });
    for (const p of [Mark, Juan, Ana]) await acceptEqual(p.actorId, ctx.eventId, receiptId);
    const before = await app.queries.view(Mark.actorId, ctx.eventId);
    await deactivate(Mark.actorId, ctx.eventId, Juan.memberId);
    const after = await app.queries.view(Mark.actorId, ctx.eventId);
    expect(after.calculation).toEqual(before.calculation);
    expect(after.receipts[0].splitMemberIds).toEqual([Mark.memberId, Juan.memberId, Ana.memberId]);
    const shares = Object.values(after.calculation.receipts[0].settleShares).map(BigInt);
    expect(shares.reduce((a, b) => a + b, 0n)).toBe(100_000n);

    await app.events.lockRoster(Mark.actorId, ctx.eventId);
    for (const p of [Mark, Ana]) await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
    const frozen = await app.queries.view(Mark.actorId, ctx.eventId);
    expect(frozen.event.phase).toBe("SETTLING");
    expect(nets(frozen.settlement!.positions)).toEqual(nets(before.calculation.positions));
    expect(frozen.settlement!.edges.some((e) => e.from === Juan.memberId)).toBe(true);
  });

  it("an item receipt they never answered doesn't wait for them, and the bill can freeze without them", async () => {
    const ctx = await eventWith(app, ["Mark", "Juan", "Ana"]);
    const { Mark, Juan, Ana } = ctx.people;
    const { receiptId } = await app.receipts.create(Mark.actorId, ctx.eventId, {
      label: "Pizza", payerMemberId: Mark.memberId, payable: pesos(600),
      lines: [{ label: "Pizza", quantity: 1, amount: pesos(600), mode: "SHARED" }], adjustments: [],
    });
    for (const p of [Mark, Ana]) {
      await claim(p.actorId, ctx.eventId, receiptId, [{ lineId: (await app.queries.view(p.actorId, ctx.eventId)).receipts[0].lines[0].id, units: 1 }]);
      await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
    }
    await app.events.lockRoster(Mark.actorId, ctx.eventId);
    expect((await app.queries.view(Mark.actorId, ctx.eventId)).event.phase).toBe("COLLECTING");
    // Juan was the last one the bill waited on.
    expect(await deactivate(Mark.actorId, ctx.eventId, Juan.memberId)).toEqual({ phase: "SETTLING" });
    const frozen = await app.queries.view(Mark.actorId, ctx.eventId);
    expect(frozen.settlement!.positions.find((p) => p.memberId === Juan.memberId)!.net).toBe("0");
    expect(frozen.settlement!.edges).toEqual([expect.objectContaining({ from: Ana.memberId, to: Mark.memberId, amount: pesos(300) })]);
  });
});

describe("what waits, and what stays as it is", () => {
  it("anything still waiting on them comes first, with the reasons in the error and the view", async () => {
    const ctx = await eventWith(app, ["Mark", "Juan"]);
    const { Mark, Juan } = ctx.people;
    // Mark typed a receipt Juan paid; Juan hasn't confirmed it.
    const taxi = await app.receipts.create(Mark.actorId, ctx.eventId, {
      label: "Taxi", payerMemberId: Juan.memberId, payable: pesos(300),
      lines: [{ label: "Ride", quantity: 1, amount: pesos(300), mode: "SHARED" }], adjustments: [],
    });
    const breakfast = await app.receipts.create(Mark.actorId, ctx.eventId, {
      label: "Breakfast", payerMemberId: Mark.memberId, payable: pesos(500), equalSplit: true,
      lines: [{ label: "Silog", quantity: 1, amount: pesos(500), mode: "SHARED" }], adjustments: [],
    });
    const rideId = (await app.queries.view(Juan.actorId, ctx.eventId)).receipts.find((r) => r.id === taxi.receiptId)!.lines[0].id;
    await claim(Juan.actorId, ctx.eventId, taxi.receiptId, [{ lineId: rideId, units: 1 }], "draft");
    const blocked = await failure(deactivate(Mark.actorId, ctx.eventId, Juan.memberId));
    expect(blocked.code).toBe("deactivation_blocked");
    const expected = [
      "Juan hasn’t confirmed paying for “Taxi” yet",
      "Juan hasn’t finished claiming from “Taxi” yet",
      "Juan hasn’t accepted their equal share of “Breakfast” yet",
    ];
    expect(blocked.details?.blockers).toEqual(expected);
    expect((await app.queries.view(Mark.actorId, ctx.eventId)).members.find((m) => m.id === Juan.memberId)!.deactivationBlockers).toEqual(expected);
    expect((await db.member.findUniqueOrThrow({ where: { id: Juan.memberId } })).active).toBe(true);

    await app.receipts.acknowledgeFunding(Juan.actorId, taxi.receiptId, { receiptVersion: 1, amount: pesos(300) });
    await claim(Juan.actorId, ctx.eventId, taxi.receiptId, [{ lineId: rideId, units: 1 }]);
    await acceptEqual(Juan.actorId, ctx.eventId, breakfast.receiptId);
    expect((await app.queries.view(Mark.actorId, ctx.eventId)).members.find((m) => m.id === Juan.memberId)!.deactivationBlockers).toEqual([]);
    await deactivate(Mark.actorId, ctx.eventId, Juan.memberId);
  });

  it("a receipt they paid for or claimed from can't be edited or deleted, even by the organizer; others can be", async () => {
    const d = await dinner();
    const lunch = await app.receipts.create(d.Mark.actorId, d.eventId, {
      label: "Lunch", payerMemberId: d.Mark.memberId, payable: pesos(200),
      lines: [{ label: "Halo-halo", quantity: 1, amount: pesos(200), mode: "SHARED" }], adjustments: [],
    });
    await deactivate(d.Mark.actorId, d.eventId, d.Juan.memberId);
    const edit = {
      label: "Dinner (fixed)", payerMemberId: d.Mark.memberId, payable: pesos(1000), expectedVersion: 1,
      lines: [{ id: d.platter.id, label: "Platter", quantity: 1, amount: pesos(1000), mode: "SHARED" as const }], adjustments: [],
    };
    const edited = await failure(app.receipts.update(d.Mark.actorId, d.receiptId, edit));
    expect([edited.code, edited.message]).toEqual(["receipt_locked", "Juan was deactivated, so “Dinner” can’t be changed or deleted"]);
    expect((await failure(app.receipts.remove(d.Mark.actorId, d.receiptId))).code).toBe("receipt_locked");
    const dinnerNow = await db.receipt.findUniqueOrThrow({ where: { id: d.receiptId } });
    expect([dinnerNow.version, dinnerNow.payerMemberId, dinnerNow.payableCentavos]).toEqual([1, d.Juan.memberId, 100_000n]);
    // A receipt without their money is as editable as ever.
    await app.receipts.update(d.Mark.actorId, lunch.receiptId, {
      label: "Lunch", payerMemberId: d.Mark.memberId, payable: pesos(250), expectedVersion: 1,
      lines: [{ label: "Halo-halo", quantity: 1, amount: pesos(250), mode: "SHARED" }], adjustments: [],
    });
    await app.receipts.remove(d.Mark.actorId, lunch.receiptId);
  });
});

describe("paying after someone is deactivated", () => {
  it("a payment to them can't be recorded; other payments carry on and the open money says why", async () => {
    const f = await frozenFour();
    const toJuan = f.view.settlement!.edges.find((e) => e.to === f.Juan.memberId)!;
    const other = f.view.settlement!.edges.find((e) => e.from !== f.Juan.memberId && e.to !== f.Juan.memberId)!;
    expect(toJuan.amount).toBe(pesos(200));
    await deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId);

    const refused = await failure(app.payments.report(f.people[toJuan.from === f.Ana.memberId ? "Ana" : "Ben"].actorId, toJuan.id, { amount: pesos(200), method: "CASH", idempotencyKey: "to-juan-123456" }));
    expect([refused.code, refused.message]).toEqual(["recipient_inactive", "Juan was deactivated, so a payment to them can’t be confirmed in Hatian"]);
    const cash = await failure(app.cash.report(f.Ana.actorId, f.eventId, { recipientMemberId: f.Juan.memberId, amount: pesos(200), idempotencyKey: "cash-juan-1234" }));
    expect(cash.code).toBe("bad_recipient");

    const payer = Object.values(f.people).find((p) => p.memberId === other.from)!;
    const recipient = Object.values(f.people).find((p) => p.memberId === other.to)!;
    const { reportId } = await app.payments.report(payer.actorId, other.id, { amount: other.amount, method: "CASH", idempotencyKey: "other-payment-1" });
    await app.payments.verify(recipient.actorId, reportId, { expectedVersion: 1 });

    const after = await app.queries.view(f.Mark.actorId, f.eventId);
    expect(nets(after.settlement!.positions)).toEqual(nets(f.view.settlement!.positions));
    const note = `${toJuan.from === f.Ana.memberId ? "Ana" : "Ben"} → Juan: PHP 200.00 can’t be paid and confirmed as usual because Juan was deactivated, so the organizer can mark it settled`;
    expect(after.gates.done!.blockers).toContain(note);
    expect(after.gates.done!.ready).toBe(false);
    // Nobody can pay or confirm it in Hatian anymore, so it waits on the organizer (D77), and the reason stays in "What's left".
    const task = { kind: "markSettled", transferId: toJuan.id, fromId: toJuan.from, toId: f.Juan.memberId, amount: pesos(200) };
    expect(after.next).toEqual(task);
    expect(after.group.reasons).toEqual([note]);
    const debtor = await app.queries.view(f.people[toJuan.from === f.Ana.memberId ? "Ana" : "Ben"].actorId, f.eventId);
    expect(debtor.next).toEqual({ kind: "waiting", step: "pay", on: [{ memberId: f.Mark.memberId, task }], reasons: [] });
    await expect(app.events.transition(f.Mark.actorId, f.eventId, { target: "DONE", expectedFinancialVersion: after.event.financialVersion })).rejects.toThrow(/Not everything is settled/);
  });

  it("money they owe stays owed and asks nothing of the person it's owed to", async () => {
    const ctx = await anaOwesJuan();
    await deactivate(ctx.Mark.actorId, ctx.eventId, ctx.Ana.memberId);
    const juan = await app.queries.view(ctx.Juan.actorId, ctx.eventId);
    const task = { kind: "markSettled", transferId: ctx.edgeId, fromId: ctx.Ana.memberId, toId: ctx.Juan.memberId, amount: pesos(500) };
    expect(juan.next).toEqual({ kind: "waiting", step: "pay", on: [{ memberId: ctx.Mark.memberId, task }], reasons: [] });
    expect(juan.group.reasons).toEqual(["Ana → Juan: PHP 500.00 can’t be paid and confirmed as usual because Ana was deactivated, so the organizer can mark it settled"]);
    expect(juan.settlement!.edges[0]).toMatchObject({ from: ctx.Ana.memberId, outstanding: pesos(500) });
  });

  it("is refused while a payment with them waits for a decision", async () => {
    const ctx = await anaOwesJuan();
    const { reportId } = await app.payments.report(ctx.Ana.actorId, ctx.edgeId, { amount: pesos(200), method: "CASH", idempotencyKey: "pending-1234" });
    for (const who of [ctx.Juan, ctx.Ana]) {
      const e = await failure(deactivate(ctx.Mark.actorId, ctx.eventId, who.memberId));
      expect(e.details?.blockers).toEqual(["Ana’s payment to Juan is waiting to be confirmed"]);
    }
    await app.payments.reject(ctx.Juan.actorId, reportId, { reason: "Not yet", expectedVersion: 1 });
    expect((await failure(deactivate(ctx.Mark.actorId, ctx.eventId, ctx.Juan.memberId))).details?.blockers).toEqual(["Ana and Juan still need to sort out a payment"]);
  });

  it("a finished event is read-only", async () => {
    const ctx = await anaOwesJuan();
    const { reportId } = await app.payments.report(ctx.Ana.actorId, ctx.edgeId, { amount: pesos(500), method: "CASH", idempotencyKey: "all-paid-1234" });
    await app.payments.verify(ctx.Juan.actorId, reportId, { expectedVersion: 1 });
    const v = await app.queries.view(ctx.Mark.actorId, ctx.eventId);
    await app.events.transition(ctx.Mark.actorId, ctx.eventId, { target: "DONE", expectedFinancialVersion: v.event.financialVersion });
    expect((await failure(deactivate(ctx.Mark.actorId, ctx.eventId, ctx.Ana.memberId))).code).toBe("event_done");
    expect((await app.queries.view(ctx.Mark.actorId, ctx.eventId)).members.every((m) => m.deactivationBlockers === null)).toBe(true);
  });
});

describe("racing a payment", () => {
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

  it("deactivating someone while they are being paid: whichever comes first wins, and the books agree", async () => {
    for (const order of ["deactivation first", "payment first"] as const) {
      await resetDb(db);
      const ctx = await anaOwesJuan();
      const deactivation = () => deactivate(ctx.Mark.actorId, ctx.eventId, ctx.Juan.memberId);
      const payment = () => app.payments.report(ctx.Ana.actorId, ctx.edgeId, { amount: pesos(500), method: "CASH", idempotencyKey: "race-payment-1" });
      const [deactivated, reported] = order === "deactivation first"
        ? await queuedOnLock(ctx.eventId, deactivation, payment)
        : await queuedOnLock(ctx.eventId, payment, deactivation).then(([p, d]) => [d, p] as const);
      const juan = await db.member.findUniqueOrThrow({ where: { id: ctx.Juan.memberId } });
      const reports = await db.paymentReport.findMany({ where: { edgeId: ctx.edgeId } });
      if (order === "deactivation first") {
        expect(deactivated.status).toBe("fulfilled");
        expect(reported.status).toBe("rejected");
        expect((await failure(Promise.reject((reported as PromiseRejectedResult).reason))).code).toBe("recipient_inactive");
        expect([juan.active, reports.length]).toEqual([false, 0]);
      } else {
        expect(reported.status).toBe("fulfilled");
        expect(deactivated.status).toBe("rejected");
        const e = await failure(Promise.reject((deactivated as PromiseRejectedResult).reason));
        expect([e.code, e.details?.blockers]).toEqual(["deactivation_blocked", ["Ana’s payment to Juan is waiting to be confirmed"]]);
        expect([juan.active, reports.map((r) => r.status)]).toEqual([true, ["REPORTED"]]);
      }
      expect(await db.auditEvent.count({ where: { eventId: ctx.eventId, type: "member.deactivated" } })).toBe(order === "deactivation first" ? 1 : 0);
      const view = await app.queries.view(ctx.Mark.actorId, ctx.eventId);
      expect(nets(view.settlement!.positions)).toEqual({ [ctx.Mark.memberId]: "0", [ctx.Juan.memberId]: pesos(500), [ctx.Ana.memberId]: `-${pesos(500)}` });
    }
  });

  it("racing freely, exactly one of the two goes through every time", async () => {
    for (let i = 0; i < 3; i++) {
      await resetDb(db);
      const ctx = await anaOwesJuan();
      const results = await Promise.allSettled([
        deactivate(ctx.Mark.actorId, ctx.eventId, ctx.Juan.memberId),
        app.payments.report(ctx.Ana.actorId, ctx.edgeId, { amount: pesos(500), method: "CASH", idempotencyKey: `free-race-${i}-1` }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const loser = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
      expect(["recipient_inactive", "deactivation_blocked"]).toContain((await failure(Promise.reject(loser.reason))).code);
      const juan = await db.member.findUniqueOrThrow({ where: { id: ctx.Juan.memberId } });
      expect(await db.paymentReport.count({ where: { edgeId: ctx.edgeId } })).toBe(juan.active ? 1 : 0);
    }
  });

  it("deactivating someone while two others settle up: both go through and no total moves", async () => {
    const f = await frozenFour();
    const other = f.view.settlement!.edges.find((e) => e.from !== f.Juan.memberId && e.to !== f.Juan.memberId)!;
    const payer = Object.values(f.people).find((p) => p.memberId === other.from)!;
    const recipient = Object.values(f.people).find((p) => p.memberId === other.to)!;
    const [deactivation, report] = await Promise.allSettled([
      deactivate(f.Mark.actorId, f.eventId, f.Juan.memberId),
      app.payments.report(payer.actorId, other.id, { amount: other.amount, method: "CASH", idempotencyKey: "side-by-side-1" }),
    ]);
    expect([deactivation.status, report.status]).toEqual(["fulfilled", "fulfilled"]);
    await app.payments.verify(recipient.actorId, (report as PromiseFulfilledResult<{ reportId: string }>).value.reportId, { expectedVersion: 1 });
    const after = await app.queries.view(f.Mark.actorId, f.eventId);
    expect(nets(after.settlement!.positions)).toEqual(nets(f.view.settlement!.positions));
    expect(after.settlement!.edges.find((e) => e.id === other.id)!.settled).toBe(true);
    expect(after.members.find((m) => m.id === f.Juan.memberId)!.active).toBe(false);
  });
});
