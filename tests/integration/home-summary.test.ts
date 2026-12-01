import { afterAll, beforeEach, expect, it } from "vitest";
import { makeApp, newActor, resetDb, version } from "./helpers";

const { app, db } = makeApp();
const home = (actor: string) => app.queries.home(actor, app.retention.cutoff());

beforeEach(() => resetDb(db));
afterAll(() => db.$disconnect());

async function frozen(owner: string, other: string, title: string, currency = "PHP") {
  const event = await app.events.create(owner, { title, displayName: "Organizer", currency });
  await app.events.join(other, { code: event.joinCode, displayName: "Anne" }, "home-test");
  await app.receipts.create(owner, event.eventId, {
    label: title,
    payerMemberId: event.memberId,
    payable: "20000",
    equalSplit: true,
    lines: [{ label: title, quantity: 1, amount: "20000", mode: "SHARED" }],
  });
  await app.receipts.confirmSplit(owner, event.eventId, { expectedFinancialVersion: await version(app, event.eventId, owner) });
  expect((await app.events.lockRoster(owner, event.eventId)).phase).toBe("SETTLING");
  await app.payments.setInstructions(owner, event.eventId, { acceptsCash: true });
  const view = await app.queries.view(owner, event.eventId);
  return { id: event.eventId, edgeId: view.settlement!.edges[0].id };
}

it("shows incoming and outgoing balances separately by currency and hides other memberships", async () => {
  const viewer = await newActor(app);
  const other = await newActor(app);
  const stranger = await newActor(app);
  await frozen(viewer, other, "Dinner");
  await frozen(other, viewer, "Snacks");
  await frozen(viewer, other, "Trip", "THB");
  const hidden = await frozen(viewer, other, "Expired");
  await db.event.update({ where: { id: hidden.id }, data: { createdAt: new Date("2025-01-01T00:00:00Z") } });
  await app.events.create(stranger, { title: "Private", displayName: "Stranger" });
  const closed = await app.events.create(viewer, { title: "Cancelled", displayName: "Organizer" });
  await app.events.setCancelled(viewer, closed.eventId, true);

  const summary = await home(viewer);
  expect(summary.balances).toEqual([
    { currency: "PHP", incoming: "10000", outgoing: "10000", events: 2 },
    { currency: "THB", incoming: "10000", outgoing: "0", events: 1 },
  ]);
  expect(summary.actions).toEqual([
    expect.objectContaining({ title: "Snacks", kind: "task", task: expect.objectContaining({ kind: "pay" }) }),
    expect.objectContaining({ title: "Trip", kind: "reminder", people: ["Anne"], amount: "10000" }),
    expect.objectContaining({ title: "Dinner", kind: "reminder", people: ["Anne"], amount: "10000" }),
  ]);
  expect(await home(stranger)).toEqual({
    balances: [],
    actions: [expect.objectContaining({ title: "Private", kind: "task" })],
  });
});

it("shows recipient action for reported cash and only reduces the balance after confirmation", async () => {
  const owner = await newActor(app);
  const other = await newActor(app);
  const { edgeId } = await frozen(owner, other, "Lunch");
  const sent = await app.payments.report(other, edgeId, { method: "CASH", amount: "4000", idempotencyKey: "home-summary-1" });
  const pending = await home(owner);
  expect(pending.balances[0].incoming).toBe("10000");
  expect(pending.actions).toEqual([
    expect.objectContaining({ kind: "task", task: expect.objectContaining({ kind: "confirmReceived", reportId: sent.reportId }) }),
  ]);
  await app.payments.verify(owner, sent.reportId, { expectedVersion: 1 });
  expect((await home(owner)).balances[0].incoming).toBe("6000");
  expect((await home(owner)).actions).toEqual([expect.objectContaining({ kind: "reminder", amount: "6000" })]);

  const second = await app.payments.report(other, edgeId, { method: "CASH", amount: "6000", idempotencyKey: "home-summary-2" });
  await app.payments.reject(owner, second.reportId, { reason: "Still missing", expectedVersion: 1 });
  expect((await home(owner)).actions).toEqual([expect.objectContaining({ kind: "task", task: expect.objectContaining({ kind: "sortOut" }) })]);
});
