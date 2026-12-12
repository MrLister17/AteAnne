/**
 * The daily job with many events: one event that can't be purged (or frozen,
 * or closed) right now is skipped and logged, and every other event is still
 * handled; the purge follows the event-lock order so it waits for a write in
 * progress instead of deadlocking with it; and the purge stops in time for the
 * later steps when there is a large backlog.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContainer } from "@/server/container";
import { DatabaseStorage } from "@/server/storage/PrivateStorage";
import { RetentionPolicy } from "@/domain/event/RetentionPolicy";
import { CleanupService } from "@/server/services/CleanupService";
import { eventWith, makeApp, resetDb, TEST_KEY } from "./helpers";

const { db } = makeApp();
const app = new AppContainer(db, new DatabaseStorage(db), TEST_KEY, new RetentionPolicy(30));
const DAY = 86_400_000;

beforeEach(async () => resetDb(db));
afterAll(async () => db.$disconnect());

async function expiredEvents(n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push((await eventWith(app, ["Ana", "Ben"], `Trip ${i}`)).eventId);
  const now = new Date(Date.now() + 31 * DAY);
  return { ids, now };
}

describe("daily cleanup with many events", () => {
  it("skips an event that fails and purges the rest", async () => {
    const { ids, now } = await expiredEvents(4);
    const real = app.events.purge.bind(app.events);
    const spy = vi.spyOn(app.events, "purge").mockImplementation(async (tx, eventId) => {
      if (eventId === ids[1]) throw new Error("simulated failure");
      return real(tx, eventId);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await app.cleanup.run(now);
    spy.mockRestore();
    warn.mockRestore();
    expect(result.purgedEvents).toBe(3);
    expect(await db.event.findMany({ select: { id: true } })).toEqual([{ id: ids[1] }]);
    // The next run picks it up.
    expect((await app.cleanup.run(now)).purgedEvents).toBe(1);
  });

  it("waits for a write holding the event lock, then purges", async () => {
    const { ids, now } = await expiredEvents(1);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const writer = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${ids[0]} FOR UPDATE`;
      locked();
      await held;
      await tx.auditEvent.create({ data: { eventId: ids[0], type: "test.late_write" } });
    }, { timeout: 10_000 });
    await isLocked;
    const cleanup = app.cleanup.run(now);
    await new Promise((r) => setTimeout(r, 300));
    release();
    await writer;
    expect((await cleanup).purgedEvents).toBe(1);
    expect(await db.event.count()).toBe(0);
  });
});

describe("daily cleanup time budget", () => {
  it("stops purging when its time is up, still runs the later steps, and the next run continues", async () => {
    const { ids, now } = await expiredEvents(3);
    // Same wiring as the app, with a time budget that is already used up.
    const cleanup = new CleanupService(db, app.storage, app.events, new RetentionPolicy(30), app.rates, -1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = await cleanup.run(now);
    warn.mockRestore();
    expect(first).toMatchObject({ purgedEvents: 0, purgeDeferred: 3, closedEvents: 0, frozenEvents: 0 });
    expect(await db.event.count()).toBe(ids.length);
    expect(await app.cleanup.run(now)).toMatchObject({ purgedEvents: 3, purgeDeferred: 0 });
  });
});
