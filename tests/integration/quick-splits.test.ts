import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { manilaDay } from "@/domain/money/Currency";
import { eventWith, makeApp, newActor, resetDb } from "./helpers";

const { app, db } = makeApp();
beforeAll(() => resetDb(db));
afterAll(() => db.$disconnect());

const expense = () => ({ label: "Dinner", amount: "10000", currency: "PHP", purchasedOn: manilaDay() });

describe("quick splits", () => {
  it("creates a new event, guests and one receipt atomically, even with a concurrent retry", async () => {
    const actor = await newActor(app);
    const payload = {
      ...expense(), title: "Dinner with friends", displayName: "Mark", guestNames: ["Anne", "Ben"],
      payerIndex: 0, participantIndexes: [0, 1, 2], idempotencyKey: "new-quick-001",
    };
    await expect(app.receipts.createQuickEvent(app.events, actor, { ...payload, participantIndexes: [0, 3] })).rejects.toThrow();
    expect(await db.event.count({ where: { title: payload.title } })).toBe(0);

    const results = await Promise.all([
      app.receipts.createQuickEvent(app.events, actor, payload),
      app.receipts.createQuickEvent(app.events, actor, payload),
    ]);
    const saved = results.find((r) => !r.replayed)!;
    const replay = results.find((r) => r.replayed)!;
    expect(replay).toMatchObject({ eventId: saved.eventId, receiptId: saved.receiptId, memberId: saved.memberId, joinCode: saved.joinCode, recoveryKey: null });
    expect(saved.recoveryKey).toMatch(/^AA-/);
    expect(await db.event.count({ where: { title: payload.title } })).toBe(1);
    const view = await app.queries.view(actor, saved.eventId);
    expect(view.members.map((m) => [m.displayName, m.isGuest])).toEqual([["Mark", false], ["Anne", true], ["Ben", true]]);
    expect(view.receipts).toHaveLength(1);
    expect(view.receipts[0]).toMatchObject({ id: saved.receiptId, equalSplit: true, participantMemberIds: view.members.map((m) => m.id), fundingAcknowledged: true });
    expect(view.receipts[0].acks.filter((a) => a.kind === "FINISHED").map((a) => a.memberId)).toEqual([saved.memberId]);
    await expect(app.receipts.createQuickEvent(app.events, actor, { ...payload, amount: "9000" })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await app.receipts.remove(actor, saved.receiptId);
    await expect(app.receipts.createQuickEvent(app.events, actor, payload)).rejects.toMatchObject({ code: "quick_split_removed" });
    expect(await db.receipt.count({ where: { eventId: saved.eventId } })).toBe(0);
  });

  it("does not let a delayed replacement override the key shown after a retry", async () => {
    const actor = await newActor(app);
    const payload = {
      ...expense(), title: "Lunch", displayName: "Sam", guestNames: ["Anne"],
      payerIndex: 0, participantIndexes: [0, 1], idempotencyKey: "quick-recovery-001",
    };
    const event = await app.receipts.createQuickEvent(app.events, actor, payload);
    const replay = await app.receipts.createQuickEvent(app.events, actor, payload);
    const version = replay.recoveryVersion;
    expect(version).toMatch(/^[a-f0-9]{64}$/);
    const member = await db.member.findUniqueOrThrow({ where: { id: event.memberId } });
    expect(version).not.toBe(member.recoveryHash);
    const rotate = () => app.recovery.rotate(actor, event.eventId, version);
    const results = await Promise.allSettled([rotate(), rotate()]);
    const winner = results.find((r) => r.status === "fulfilled")!;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({ code: "recovery_changed" });
    await expect(rotate()).rejects.toMatchObject({ code: "recovery_changed" });
    const next = await app.receipts.createQuickEvent(app.events, actor, payload);
    expect(next.recoveryVersion).not.toBe(version);
    expect(next.recoveryKey).toBeNull();
    const other = await newActor(app);
    await expect(app.recovery.redeem(other, { key: winner.value.recoveryKey }, "local")).resolves.toMatchObject({ memberId: event.memberId });
  });

  it("keeps late joins outside a selected split and uses the same exact rounding when the receipt freezes", async () => {
    const e = await eventWith(app, ["Mark", "Anne", "Ben"]);
    const participants = Object.values(e.people).map((p) => p.memberId);
    const payload = { ...expense(), payerMemberId: participants[0], participantMemberIds: participants, idempotencyKey: "existing-quick-001" };
    const results = await Promise.all([
      app.receipts.createQuick(e.owner, e.eventId, payload),
      app.receipts.createQuick(e.owner, e.eventId, { ...payload, participantMemberIds: [...participants].reverse() }),
    ]);
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(results[0].receiptId).toBe(results[1].receiptId);
    const receiptId = results[0].receiptId;
    const lateActor = await newActor(app);
    const late = await app.events.join(lateActor, { code: e.joinCode, displayName: "Lola" }, "ip");
    const lateView = await app.queries.view(lateActor, e.eventId);
    expect(lateView.group.members.find((m) => m.memberId === late.memberId)?.tasks.map((t) => t.kind)).not.toContain("claim");
    await expect(app.receipts.saveClaims(lateActor, receiptId, {
      receiptVersion: 1, expectedClaimVersion: 1, status: "finish", claims: [], acceptEqualSplit: true,
    })).rejects.toMatchObject({ code: "not_receipt_participant" });
    await expect(app.events.removeMember(e.owner, e.eventId, e.people.Anne.memberId)).rejects.toMatchObject({ code: "member_referenced" });

    const current = await app.queries.view(e.owner, e.eventId);
    await app.receipts.confirmSplit(e.owner, e.eventId, { expectedFinancialVersion: current.event.financialVersion });
    expect((await app.events.lockRoster(e.owner, e.eventId)).phase).toBe("SETTLING");
    const view = await app.queries.view(e.owner, e.eventId);
    expect(view.settlement?.positions.map((p) => p.cost)).toEqual(["3334", "3333", "3333", "0"]);
    await expect(app.receipts.createQuick(e.owner, e.eventId, payload)).resolves.toEqual({ receiptId, replayed: true });
  });

  it("allows a single-person treat and keeps payer confirmation separate when a different person paid", async () => {
    const e = await eventWith(app, ["Mark", "Anne", "Ben"]);
    const payerMemberId = e.people.Anne.memberId;
    const { receiptId } = await app.receipts.createQuick(e.owner, e.eventId, {
      ...expense(), payerMemberId, participantMemberIds: [payerMemberId], idempotencyKey: "quick-treat-001",
    });
    const anne = await app.queries.view(e.people.Anne.actorId, e.eventId);
    expect(anne.receipts[0].fundingAcknowledged).toBe(false);
    expect(anne.next).toMatchObject({ kind: "confirmPaid" });
    await app.receipts.acknowledgeFunding(e.people.Anne.actorId, receiptId, { receiptVersion: 1, amount: "10000" });
    await app.receipts.saveClaims(e.people.Anne.actorId, receiptId, { receiptVersion: 1, expectedClaimVersion: 1, status: "finish", claims: [], acceptEqualSplit: true });
    const view = await app.queries.view(e.owner, e.eventId);
    expect(view.calculation.positions.map((p) => [p.cost, p.net])).toEqual([["0", "0"], ["10000", "0"], ["0", "0"]]);
  });

  it("rejects participants from a different event and cannot recreate a deleted receipt on retry", async () => {
    const e = await eventWith(app, ["Mark", "Anne"]);
    const other = await eventWith(app, ["Ben"]);
    const payload = { ...expense(), payerMemberId: e.people.Mark.memberId, participantMemberIds: [e.people.Mark.memberId], idempotencyKey: "quick-delete-001" };
    await expect(app.receipts.createQuick(e.owner, e.eventId, { ...payload, participantMemberIds: [other.people.Ben.memberId] })).rejects.toMatchObject({ code: "bad_participants" });
    const { receiptId } = await app.receipts.createQuick(e.owner, e.eventId, payload);
    await app.receipts.remove(e.owner, receiptId);
    await expect(app.receipts.createQuick(e.owner, e.eventId, payload)).rejects.toMatchObject({ code: "quick_split_removed" });
    expect(await db.receipt.count({ where: { eventId: e.eventId } })).toBe(0);
  });
});
