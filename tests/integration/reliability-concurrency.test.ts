/**
 * Many people writing to one event at the same moment (reliability work):
 * every save either lands or fails cleanly, no update is lost, units are never
 * over-claimed, and the database errors that mean "busy, try again" are
 * recognised in the exact shape Prisma 7 + node-postgres raise them.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AppContainer } from "@/server/container";
import { createPrisma } from "@/server/db";
import { DatabaseStorage } from "@/server/storage/PrivateStorage";
import { transientKind } from "@/server/services/TransientDbError";
import { TEST_KEY, eventWith, makeApp, pesos, resetDb } from "./helpers";

const { app, db } = makeApp();
// Separate apps with their own connection pools, like separate serverless instances.
const others = Array.from({ length: 3 }, () => {
  const d = createPrisma(process.env.TEST_DATABASE_URL!);
  return { db: d, app: new AppContainer(d, new DatabaseStorage(d), TEST_KEY) };
});
const apps = [app, ...others.map((o) => o.app)];

beforeEach(async () => {
  await resetDb(db);
});
afterAll(async () => {
  await Promise.all([db.$disconnect(), ...others.map((o) => o.db.$disconnect())]);
});

const NAMES = Array.from({ length: 20 }, (_, i) => `Person ${i + 1}`);

async function bigEvent(quantity: number) {
  const ctx = await eventWith(app, NAMES, "Reunion");
  const owner = ctx.people[NAMES[0]];
  const { receiptId } = await app.receipts.create(owner.actorId, ctx.eventId, {
    label: "Buffet",
    payerMemberId: owner.memberId,
    payable: pesos(quantity * 100),
    lines: [{ label: "Plate", quantity, amount: pesos(quantity * 100), mode: "UNITS" }],
    adjustments: [],
  });
  const view = await app.queries.view(owner.actorId, ctx.eventId);
  const receipt = view.receipts.find((r) => r.id === receiptId)!;
  return { ...ctx, receiptId, version: receipt.version, lineId: receipt.lines[0].id, financialVersion: view.event.financialVersion };
}

async function claimVersion(actorId: string, eventId: string) {
  return (await app.queries.view(actorId, eventId)).me.claimVersion;
}

describe("concurrent writes to one event", () => {
  it("20 people saving claims at once: every save lands exactly once (no lost update)", async () => {
    const ev = await bigEvent(40);
    const people = await Promise.all(NAMES.map(async (n) => ({ ...ev.people[n], claimVersion: await claimVersion(ev.people[n].actorId, ev.eventId) })));
    const results = await Promise.allSettled(
      people.map((p, i) =>
        apps[i % apps.length].receipts.saveClaims(p.actorId, ev.receiptId, { receiptVersion: ev.version, expectedClaimVersion: p.claimVersion, status: "finish", claims: [{ lineId: ev.lineId, units: 2 }] }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const view = await app.queries.view(people[0].actorId, ev.eventId);
    const line = view.receipts[0].lines[0];
    expect(line.claimedUnits).toBe(40);
    expect(line.claims).toHaveLength(20);
    // Each save bumps the financial version once under the event lock.
    expect(view.event.financialVersion).toBe(ev.financialVersion + 20);
  });

  it("more people than units: exactly the available units are taken, the rest get a clean 409", async () => {
    const ev = await bigEvent(7);
    const people = await Promise.all(NAMES.map(async (n) => ({ ...ev.people[n], claimVersion: await claimVersion(ev.people[n].actorId, ev.eventId) })));
    const results = await Promise.allSettled(
      people.map((p, i) =>
        apps[i % apps.length].receipts.saveClaims(p.actorId, ev.receiptId, { receiptVersion: ev.version, expectedClaimVersion: p.claimVersion, status: "draft", claims: [{ lineId: ev.lineId, units: 1 }] }),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(7);
    expect(failed.map((f) => (f.reason as { code?: string }).code)).toEqual(Array(13).fill("over_claim"));
    const line = (await app.queries.view(people[0].actorId, ev.eventId)).receipts[0].lines[0];
    expect(line.claimedUnits).toBe(7);
  });

  it("people joining at the same moment all get distinct places on the roster", async () => {
    const ctx = await eventWith(app, ["Host"]);
    const actors = await Promise.all(Array.from({ length: 12 }, (_, i) => apps[i % apps.length].sessions.issueForNewActor()));
    const joined = await Promise.all(actors.map((a, i) => apps[i % apps.length].events.join(a.actorId, { code: ctx.joinCode, displayName: `Guest ${i}` }, `ip-${i}`)));
    expect(new Set(joined.map((j) => j.memberId)).size).toBe(12);
    const members = await db.member.findMany({ where: { eventId: ctx.eventId }, select: { seq: true } });
    expect(new Set(members.map((m) => m.seq)).size).toBe(13);
  });
});

describe("busy-database errors are recognised as retryable", () => {
  it("a lock wait past lock_timeout is 'busy'", async () => {
    const ctx = await eventWith(app, ["Host"]);
    const holder = others[0].db;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holding = holder.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${ctx.eventId} FOR UPDATE`;
      locked();
      await held;
    }, { timeout: 10_000 });
    await isLocked;
    const error = await db
      .$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT set_config('lock_timeout', '200ms', true)`);
        await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${ctx.eventId} FOR UPDATE`;
      })
      .catch((e: unknown) => e);
    release();
    await holding;
    expect(transientKind(error)).toBe("busy");
  });

  it("a deadlock is a 'conflict' (retried), not a 500", async () => {
    const a = await eventWith(app, ["A"]);
    const b = await eventWith(app, ["B"]);
    let ready = 0;
    let go!: () => void;
    const bothLocked = new Promise<void>((r) => (go = r));
    const run = (client: typeof db, first: string, second: string) =>
      client
        .$transaction(async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${first} FOR UPDATE`;
          if (++ready === 2) go();
          await bothLocked;
          await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${second} FOR UPDATE`;
        }, { timeout: 10_000 })
        .then(() => null, (e: unknown) => e);
    const outcomes = await Promise.all([run(db, a.eventId, b.eventId), run(others[0].db, b.eventId, a.eventId)]);
    const errors = outcomes.filter(Boolean);
    expect(errors).toHaveLength(1);
    expect(transientKind(errors[0])).toBe("conflict");
  });

  it("ordinary errors are not mistaken for busy ones", async () => {
    const ctx = await eventWith(app, ["Host"]);
    const unique = await db.member
      .create({ data: { eventId: ctx.eventId, seq: 1, displayName: "Twin", recoveryHash: "x".repeat(64), recoveryExpiresAt: new Date() } })
      .catch((e: unknown) => e);
    expect(transientKind(unique)).toBeNull();
    expect(transientKind(new Error("boom"))).toBeNull();
  });
});
