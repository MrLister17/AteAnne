/**
 * Many people at once on one event, against real PostgreSQL. Every money write
 * locks the event row, so concurrent requests must serialise: the database
 * never ends up over-claimed, double-paid or half-frozen, and every loser gets
 * a clean domain error (a 4xx with an English message, no closing period)
 * rather than a database error that would surface as a 500.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import { statusFor } from "@/server/http/HttpError";
import { eventWith, makeApp, newActor, resetDb, version } from "./helpers";

const { app, db } = makeApp();
beforeEach(() => resetDb(db));
afterAll(() => db.$disconnect());

type Person = { actorId: string; memberId: string };
type Outcome<T> = { ok: T[]; errors: DomainError[] };

/** Run requests together; every failure must be a domain error with a 4xx status and a clean message. */
async function together<T>(requests: Promise<T>[]): Promise<Outcome<T>> {
  const settled = await Promise.allSettled(requests);
  const out: Outcome<T> = { ok: [], errors: [] };
  for (const s of settled) {
    if (s.status === "fulfilled") {
      out.ok.push(s.value);
      continue;
    }
    const e = s.reason;
    if (!(e instanceof DomainError)) throw new Error(`Expected a domain error, got ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
    const status = statusFor(e);
    expect(status, e.code).toBeGreaterThanOrEqual(400);
    expect(status, e.code).toBeLessThan(500);
    expect(e.message, e.code).not.toMatch(/\.\s*$/);
    out.errors.push(e);
  }
  return out;
}

const names = (n: number) => Array.from({ length: n }, (_, i) => `Person ${i + 1}`);

async function claim(p: Person, eventId: string, receiptId: string, claims: { lineId: string; units: number }[], status: "finish" | "draft" | "none" = "finish") {
  const view = await app.queries.view(p.actorId, eventId);
  const r = view.receipts.find((x) => x.id === receiptId)!;
  return app.receipts.saveClaims(p.actorId, receiptId, { receiptVersion: r.version, expectedClaimVersion: view.me.claimVersion, status, claims });
}

/** Two people, one PHP 1,000 receipt paid by the organizer and split equally; the bill is frozen (Ana owes Ben PHP 500). */
async function frozenPair() {
  const ctx = await eventWith(app, ["Ben", "Ana"]);
  const { Ben, Ana } = ctx.people;
  const { receiptId } = await app.receipts.create(Ben.actorId, ctx.eventId, {
    label: "Dinner", payerMemberId: Ben.memberId, payable: "100000",
    lines: [{ label: "Everything", quantity: 1, amount: "100000", mode: "SHARED" }], adjustments: [],
  });
  const lineId = (await app.queries.view(Ben.actorId, ctx.eventId)).receipts[0].lines[0].id;
  await app.events.lockRoster(Ben.actorId, ctx.eventId);
  for (const p of [Ben, Ana]) {
    await claim(p, ctx.eventId, receiptId, [{ lineId, units: 1 }]);
    await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
  }
  const view = await app.queries.view(Ana.actorId, ctx.eventId);
  expect(view.event.phase).toBe("SETTLING");
  const edge = view.settlement!.edges[0];
  expect([edge.from, edge.to, edge.amount]).toEqual([Ana.memberId, Ben.memberId, "50000"]);
  return { ...ctx, Ben, Ana, edgeId: edge.id };
}

describe("joining at once", () => {
  it("fifteen people joining together all get distinct seats; the same phone joining twice gets one", async () => {
    const owner = await newActor(app);
    const created = await app.events.create(owner, { title: "Trip", displayName: "Owner" });
    const actors = await Promise.all(Array.from({ length: 15 }, () => newActor(app)));
    const joined = await together(actors.map((a, i) => app.events.join(a, { code: created.joinCode, displayName: `Joiner ${i}` }, `ip${i}`)));
    expect(joined.errors).toEqual([]);
    const twice = await together([0, 1, 2].map(() => app.events.join(actors[0], { code: created.joinCode, displayName: "Again" }, "ip0")));
    expect(twice.errors).toEqual([]);
    expect(new Set(twice.ok.map((j) => j.memberId)).size).toBe(1);
    const members = await db.member.findMany({ where: { eventId: created.eventId } });
    expect(members).toHaveLength(16);
    expect(new Set(members.map((m) => m.seq)).size).toBe(16);
  });

  it("the 21st person is refused cleanly even when several join at the same moment", async () => {
    const owner = await newActor(app);
    const created = await app.events.create(owner, { title: "Big trip", displayName: "Owner" });
    const actors = await Promise.all(Array.from({ length: 23 }, () => newActor(app)));
    const joined = await together(actors.map((a, i) => app.events.join(a, { code: created.joinCode, displayName: `J${i}` }, `ip${i}`)));
    expect(joined.ok).toHaveLength(19);
    expect(joined.errors.map((e) => e.code)).toEqual(["event_full", "event_full", "event_full", "event_full"]);
    expect(await db.member.count({ where: { eventId: created.eventId } })).toBe(20);
  });
});

describe("claiming at once", () => {
  it("twelve people claiming the same receipt together: shared lines all count, per-piece units never go over", async () => {
    const ctx = await eventWith(app, names(12));
    const people = Object.values(ctx.people);
    const { receiptId } = await app.receipts.create(people[0].actorId, ctx.eventId, {
      label: "Samgyup", payerMemberId: people[0].memberId, payable: "1250000",
      lines: [
        { label: "Unli meat", quantity: 1, amount: "1200000", mode: "SHARED" },
        { label: "Soju", quantity: 5, amount: "50000", mode: "UNITS" },
      ],
      adjustments: [],
    });
    const lines = (await app.queries.view(people[0].actorId, ctx.eventId)).receipts[0].lines;
    const meat = lines.find((l) => l.label === "Unli meat")!.id;
    const soju = lines.find((l) => l.label === "Soju")!.id;

    // Everyone takes the shared meat together (no contention on units).
    const shared = await together(people.map((p) => claim(p, ctx.eventId, receiptId, [{ lineId: meat, units: 1 }], "draft")));
    expect(shared.errors).toEqual([]);
    expect(await db.claim.count({ where: { lineId: meat } })).toBe(12);

    // Everyone grabs one of the five sojus at the same moment: exactly five win.
    const views = await Promise.all(people.map((p) => app.queries.view(p.actorId, ctx.eventId)));
    const grab = await together(people.map((p, i) => app.receipts.saveClaims(p.actorId, receiptId, {
      receiptVersion: 1, expectedClaimVersion: views[i].me.claimVersion, status: "finish",
      claims: [{ lineId: meat, units: 1 }, { lineId: soju, units: 1 }],
    })));
    expect(grab.ok).toHaveLength(5);
    expect(grab.errors.map((e) => e.code)).toEqual(Array(7).fill("over_claim"));
    expect(grab.errors[0].message).toMatch(/^Only 0 of 5 "Soju" units are left/);
    const sojuClaims = await db.claim.findMany({ where: { lineId: soju } });
    expect(sojuClaims.reduce((a, c) => a + c.units, 0)).toBe(5);
    // A loser's earlier shared claim is untouched by the refused save.
    expect(await db.claim.count({ where: { lineId: meat } })).toBe(12);
  });

  it("a double-tapped claim save keeps one result and refuses the stale twin with a retryable 409", async () => {
    const ctx = await eventWith(app, ["Owner", "Guest"]);
    const { Owner, Guest } = ctx.people;
    const { receiptId } = await app.receipts.create(Owner.actorId, ctx.eventId, {
      label: "Merienda", payerMemberId: Owner.memberId, payable: "30000",
      lines: [{ label: "Halo-halo", quantity: 3, amount: "30000", mode: "UNITS" }], adjustments: [],
    });
    const view = await app.queries.view(Guest.actorId, ctx.eventId);
    const lineId = view.receipts[0].lines[0].id;
    const body = { receiptVersion: 1, expectedClaimVersion: view.me.claimVersion, status: "finish" as const, claims: [{ lineId, units: 2 }] };
    const res = await together([app.receipts.saveClaims(Guest.actorId, receiptId, body), app.receipts.saveClaims(Guest.actorId, receiptId, body)]);
    expect(res.ok).toHaveLength(1);
    expect(res.errors.map((e) => [e.code, statusFor(e)])).toEqual([["stale_claims", 409]]);
    expect((await db.claim.findMany({ where: { lineId } })).map((c) => c.units)).toEqual([2]);
  });
});

describe("freezing while others are still editing", () => {
  it("the last claim (which freezes the bill) racing a receipt correction never freezes a stale receipt", async () => {
    for (let round = 0; round < 4; round++) {
      await resetDb(db);
      const ctx = await eventWith(app, ["Org", "Mia"]);
      const { Org, Mia } = ctx.people;
      const { receiptId } = await app.receipts.create(Org.actorId, ctx.eventId, {
        label: "Lunch", payerMemberId: Org.memberId, payable: "20000",
        lines: [{ label: "Pancit", quantity: 1, amount: "20000", mode: "SHARED" }], adjustments: [],
      });
      const lineId = (await app.queries.view(Org.actorId, ctx.eventId)).receipts[0].lines[0].id;
      await app.events.lockRoster(Org.actorId, ctx.eventId);
      await claim(Org, ctx.eventId, receiptId, [{ lineId, units: 1 }]);
      await app.events.updateMe(Org.actorId, ctx.eventId, { entryComplete: true });
      await app.events.updateMe(Mia.actorId, ctx.eventId, { entryComplete: true });
      const miaView = await app.queries.view(Mia.actorId, ctx.eventId);

      const edit = app.receipts.update(Org.actorId, receiptId, {
        label: "Lunch", payerMemberId: Org.memberId, payable: "24000",
        lines: [{ id: lineId, label: "Pancit", quantity: 1, amount: "24000", mode: "SHARED" }], adjustments: [], expectedVersion: 1,
      });
      // Odd rounds give the edit a head start so both orders get exercised; either outcome must be consistent.
      const head = round % 2 ? new Promise((resolve) => setTimeout(resolve, 40)) : Promise.resolve();
      const last = head.then(() => app.receipts.saveClaims(Mia.actorId, receiptId, { receiptVersion: 1, expectedClaimVersion: miaView.me.claimVersion, status: "finish", claims: [{ lineId, units: 1 }] }));
      const res = await together<unknown>([edit, last]);
      expect(res.ok.length, `round ${round}`).toBe(1);

      const after = await app.queries.view(Org.actorId, ctx.eventId);
      const snapshots = await db.snapshot.findMany({ where: { eventId: ctx.eventId } });
      if (after.event.phase === "SETTLING") {
        // The claim won: the bill froze on version 1 and the late edit was refused.
        expect(res.errors.map((e) => e.code)).toEqual(["wrong_phase"]);
        expect(snapshots).toHaveLength(1);
        const facts = snapshots[0].facts as { receipts: { version: number; payable: string }[] };
        expect(facts.receipts[0]).toMatchObject({ version: 1, payable: "20000" });
      } else {
        // The edit won: Mia's claim on the old version was refused and nothing froze.
        expect(res.errors.map((e) => e.code)).toEqual(["stale_receipt"]);
        expect(snapshots).toHaveLength(0);
        expect(after.receipts[0].version).toBe(2);
      }
    }
  });

  it("two organizer freezes with the same version: one freezes, the other gets a clean conflict", async () => {
    const ctx = await eventWith(app, ["Org", "Kai"]);
    const { Org, Kai } = ctx.people;
    const { receiptId } = await app.receipts.create(Org.actorId, ctx.eventId, {
      label: "Snacks", payerMemberId: Org.memberId, payable: "10000",
      lines: [{ label: "Chips", quantity: 1, amount: "10000", mode: "SHARED" }], adjustments: [],
    });
    const lineId = (await app.queries.view(Org.actorId, ctx.eventId)).receipts[0].lines[0].id;
    await app.events.lockRoster(Org.actorId, ctx.eventId);
    for (const p of [Org, Kai]) {
      await claim(p, ctx.eventId, receiptId, [{ lineId, units: 1 }]);
      await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
    }
    // Auto-froze; correct it, then the organizer taps "Freeze" twice.
    let v = await version(app, ctx.eventId, Org.actorId);
    await app.events.transition(Org.actorId, ctx.eventId, { target: "COLLECTING", expectedFinancialVersion: v, reason: "Recheck the snacks" });
    v = await version(app, ctx.eventId, Org.actorId);
    const res = await together([0, 1, 2].map(() => app.events.transition(Org.actorId, ctx.eventId, { target: "SETTLING", expectedFinancialVersion: v })));
    expect(res.ok).toHaveLength(1);
    expect(new Set(res.errors.map((e) => e.code))).toEqual(new Set(["invalid_transition"]));
    expect(await db.snapshot.count({ where: { eventId: ctx.eventId, status: "ACTIVE" } })).toBe(1);
    // A stale version is a retryable 409 with a plain message.
    const stale = await together([app.events.transition(Org.actorId, ctx.eventId, { target: "DONE", expectedFinancialVersion: v - 1 })]);
    expect(stale.errors.map((e) => [e.code, statusFor(e), e.message])).toEqual([["stale_version", 409, "The event changed while you were looking, so refresh and check again"]]);
  });
});

describe("paying at once", () => {
  it("a payment form submitted five times with one key makes one record", async () => {
    const t = await frozenPair();
    const res = await together([0, 1, 2, 3, 4].map(() => app.payments.report(t.Ana.actorId, t.edgeId, { amount: "50000", method: "CASH", idempotencyKey: "ana-pays-ben-once" })));
    expect(res.errors).toEqual([]);
    expect(new Set(res.ok.map((r) => r.reportId)).size).toBe(1);
    expect(res.ok.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await db.paymentReport.count({ where: { edgeId: t.edgeId } })).toBe(1);
    // Reusing the key for a different amount is refused, not silently replayed.
    const mismatch = await together([app.payments.report(t.Ana.actorId, t.edgeId, { amount: "100", method: "CASH", idempotencyKey: "ana-pays-ben-once" })]);
    expect(mismatch.errors.map((e) => e.code)).toEqual(["idempotency_mismatch"]);
  });

  it("two different full payments at once: only one fits the capacity", async () => {
    const t = await frozenPair();
    const res = await together(["tab-one-key", "tab-two-key"].map((k) => app.payments.report(t.Ana.actorId, t.edgeId, { amount: "50000", method: "CASH", idempotencyKey: k })));
    expect(res.ok).toHaveLength(1);
    expect(res.errors.map((e) => e.code)).toEqual(["over_report"]);
    expect(res.errors[0].message).toBe("At most PHP 0.00 can be reported on this transfer right now");
    const edge = (await app.queries.view(t.Ana.actorId, t.eventId)).settlement!.edges[0];
    expect([edge.pending, edge.capacity]).toEqual(["50000", "0"]);
  });

  it("confirm and reject tapped at the same time: exactly one decision sticks", async () => {
    const t = await frozenPair();
    const { reportId } = await app.payments.report(t.Ana.actorId, t.edgeId, { amount: "50000", method: "CASH", idempotencyKey: "race-decide-key" });
    const res = await together<unknown>([app.payments.verify(t.Ben.actorId, reportId), app.payments.reject(t.Ben.actorId, reportId, { reason: "Not yet" })]);
    expect(res.ok).toHaveLength(1);
    expect(res.errors.map((e) => e.code)).toEqual(["not_pending"]);
    const report = await db.paymentReport.findUniqueOrThrow({ where: { id: reportId } });
    const disputes = await db.dispute.count({ where: { edgeId: t.edgeId } });
    expect(disputes).toBe(report.status === "VERIFIED" ? 0 : 1);
    const edge = (await app.queries.view(t.Ben.actorId, t.eventId)).settlement!.edges[0];
    expect(edge.verified).toBe(report.status === "VERIFIED" ? "50000" : "0");
  });

  it("a confirmation undone from two devices at once is undone once", async () => {
    const t = await frozenPair();
    const { reportId } = await app.payments.report(t.Ana.actorId, t.edgeId, { amount: "20000", method: "CASH", idempotencyKey: "race-reverse-key" });
    await app.payments.verify(t.Ben.actorId, reportId);
    const res = await together([0, 1, 2].map(() => app.payments.reverse(t.Ben.actorId, reportId, { reason: "Counted wrong" })));
    expect(res.ok).toHaveLength(1);
    expect(res.errors.map((e) => e.code)).toEqual(["already_reversed", "already_reversed"]);
    expect(await db.paymentReversal.count({ where: { reportId } })).toBe(1);
    const edge = (await app.queries.view(t.Ben.actorId, t.eventId)).settlement!.edges[0];
    expect([edge.verified, edge.outstanding]).toEqual(["0", "50000"]);
  });

  it("cash confirmed from two devices at once re-plans the bill once and counts the money once", async () => {
    const t = await frozenPair();
    const { reportId } = await app.cash.report(t.Ana.actorId, t.eventId, { recipientMemberId: t.Ben.memberId, amount: "30000", idempotencyKey: "ana-cash-30000" });
    const res = await together([0, 1, 2].map(() => app.cash.verify(t.Ben.actorId, reportId)));
    expect(res.errors).toEqual([]);
    const snaps = await db.snapshot.findMany({ where: { eventId: t.eventId }, include: { edges: true }, orderBy: { createdAt: "asc" } });
    expect(snaps.map((s) => s.status)).toEqual(["SUPERSEDED", "ACTIVE"]);
    expect(snaps[1].edges.map((e) => e.amountCentavos)).toEqual([20000n]);
    const facts = snaps[1].facts as { carriedPayments: unknown[] };
    expect(facts.carriedPayments).toHaveLength(1);
  });

  it("two people recording cash during Pay at once: one waits for the other", async () => {
    const ctx = await eventWith(app, ["Org", "A", "B"]);
    const { Org, A, B } = ctx.people;
    const { receiptId } = await app.receipts.create(Org.actorId, ctx.eventId, {
      label: "Resort", payerMemberId: Org.memberId, payable: "300000",
      lines: [{ label: "Room", quantity: 1, amount: "300000", mode: "SHARED" }], adjustments: [],
    });
    const lineId = (await app.queries.view(Org.actorId, ctx.eventId)).receipts[0].lines[0].id;
    await app.events.lockRoster(Org.actorId, ctx.eventId);
    for (const p of [Org, A, B]) {
      await claim(p, ctx.eventId, receiptId, [{ lineId, units: 1 }]);
      await app.events.updateMe(p.actorId, ctx.eventId, { entryComplete: true });
    }
    const res = await together([
      app.cash.report(A.actorId, ctx.eventId, { recipientMemberId: Org.memberId, amount: "100000", idempotencyKey: "cash-a-to-org" }),
      app.cash.report(B.actorId, ctx.eventId, { recipientMemberId: Org.memberId, amount: "100000", idempotencyKey: "cash-b-to-org" }),
    ]);
    expect(res.ok).toHaveLength(1);
    expect(res.errors.map((e) => e.code)).toEqual(["cash_outstanding"]);
    expect(await db.cashReport.count({ where: { eventId: ctx.eventId } })).toBe(1);
  });
});

describe("correcting the bill while someone pays", () => {
  it("a correction racing a payment report: either the report blocks the correction or the report is refused, never both through", async () => {
    for (let round = 0; round < 4; round++) {
      await resetDb(db);
      const t = await frozenPair();
      const v = await version(app, t.eventId, t.Ben.actorId);
      // A confirmed partial payment first: the correction must carry it.
      const paid = await app.payments.report(t.Ana.actorId, t.edgeId, { amount: "10000", method: "CASH", idempotencyKey: `paid-first-${round}` });
      await app.payments.verify(t.Ben.actorId, paid.reportId);
      // Odd rounds give the report a head start so both orders get exercised.
      const head = round % 2 ? new Promise((resolve) => setTimeout(resolve, 40)) : Promise.resolve();
      const correction = head.then(() => app.events.transition(t.Ben.actorId, t.eventId, { target: "COLLECTING", expectedFinancialVersion: v, reason: "Wrong total" }));
      const report = app.payments.report(t.Ana.actorId, t.edgeId, { amount: "20000", method: "CASH", idempotencyKey: `race-correct-${round}` });
      const res = await together<unknown>([correction, report]);
      expect(res.ok.length, `round ${round}`).toBe(1);
      const after = await app.queries.view(t.Ben.actorId, t.eventId);
      if (after.event.phase === "COLLECTING") {
        expect(res.errors.map((e) => e.code)).toEqual(["wrong_phase"]);
        expect(await db.paymentReport.count({ where: { edgeId: t.edgeId } })).toBe(1);
        // The confirmed PHP 100 is still counted: Ana now owes PHP 400 on the live split.
        expect(after.calculation.ok && after.calculation.positions.find((p) => p.memberId === t.Ana.memberId)!.remaining).toBe("-40000");
      } else {
        expect(res.errors.map((e) => e.code)).toEqual(["correction_blocked"]);
        expect(after.settlement!.edges[0]).toMatchObject({ verified: "10000", pending: "20000" });
      }
    }
  });
});

describe("saving a receipt twice", () => {
  const body = (payerMemberId: string) => ({
    label: "Jollibee", payerMemberId, payable: "45000",
    lines: [{ label: "Bucket", quantity: 1, amount: "45000", mode: "SHARED" as const }], adjustments: [],
  });

  it("two corrections of the same version: one saves, the other must reload", async () => {
    const ctx = await eventWith(app, ["Org", "Lee"]);
    const { receiptId } = await app.receipts.create(ctx.people.Org.actorId, ctx.eventId, body(ctx.people.Org.memberId));
    const lineId = (await db.receiptLine.findFirstOrThrow({ where: { receiptId } })).id;
    const edit = (amount: string) => app.receipts.update(ctx.people.Org.actorId, receiptId, {
      ...body(ctx.people.Org.memberId), payable: amount, lines: [{ id: lineId, label: "Bucket", quantity: 1, amount, mode: "SHARED" as const }], expectedVersion: 1,
    });
    const res = await together([edit("46000"), edit("47000")]);
    expect(res.ok).toEqual([{ version: 2 }]);
    expect(res.errors.map((e) => e.code)).toEqual(["stale_receipt"]);
    const saved = await db.receipt.findUniqueOrThrow({ where: { id: receiptId }, include: { lines: true, fundingAcks: true } });
    expect(saved.lines.map((l) => l.amountCentavos)).toEqual([saved.payableCentavos]);
    expect(saved.fundingAcks.map((f) => [f.receiptVersion, f.amountCentavos])).toEqual([[1, 45000n], [2, saved.payableCentavos]]);
  });

  // BUG: creating a receipt has no idempotency key, so a retried save (a double
  // tap that slips past the busy button, or the app's "try again" after a 504 or a
  // dropped connection whose request did reach the server) adds the same receipt
  // twice. The payer's own save auto-confirms funding, so the duplicate counts as
  // money paid until someone notices and deletes it.
  // Fix (src/server/validation.ts + ReceiptService.create, owned by reliability):
  // accept an optional `idempotencyKey` on receiptSchema and, inside the event
  // lock, look it up in QuickSplitSave with scope `receipt:${eventId}` (same
  // fingerprint check and replay as createQuick); have the editor send
  // newIdempotencyKey() once per draft.
  it.fails("a create retried with the same idempotency key adds one receipt", async () => {
    const ctx = await eventWith(app, ["Org", "Lee"]);
    const input = { ...body(ctx.people.Org.memberId), idempotencyKey: "receipt-save-retry-1" } as Parameters<typeof app.receipts.create>[2];
    const res = await together([app.receipts.create(ctx.people.Org.actorId, ctx.eventId, input), app.receipts.create(ctx.people.Org.actorId, ctx.eventId, input)]);
    expect(res.errors).toEqual([]);
    expect(await db.receipt.count({ where: { eventId: ctx.eventId } })).toBe(1);
  });
});

describe("reading while others write", () => {
  it("event views stay readable and consistent while cash confirmations re-plan the bill", async () => {
    const t = await frozenPair();
    let stop = false;
    const failures: string[] = [];
    let reads = 0;
    const reader = async (p: Person) => {
      while (!stop) {
        try {
          const v = await app.queries.view(p.actorId, t.eventId);
          // Whatever moment the read lands on, balances still sum to zero.
          expect(v.balances.reduce((a, b) => a + BigInt(b.remaining ?? "0"), 0n)).toBe(0n);
          reads++;
        } catch (e) {
          failures.push(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
        }
      }
    };
    const readers = [t.Ana, t.Ben, t.Ana, t.Ben].map(reader);
    for (let i = 0; i < 8; i++) {
      const { reportId } = await app.cash.report(t.Ana.actorId, t.eventId, { recipientMemberId: t.Ben.memberId, amount: "1000", idempotencyKey: `cash-loop-${i}-key` });
      await app.cash.verify(t.Ben.actorId, reportId);
      if (i % 2) await app.cash.reverse(t.Ben.actorId, reportId, { reason: "Wrong envelope" });
    }
    stop = true;
    await Promise.all(readers);
    expect(failures).toEqual([]);
    expect(reads).toBeGreaterThan(0);
    // 4 confirmations stand: Ana's PHP 500 debt is down to PHP 460.
    const edges = (await app.queries.view(t.Ana.actorId, t.eventId)).settlement!.edges;
    expect(edges.map((e) => e.amount)).toEqual(["46000"]);
  });
});
