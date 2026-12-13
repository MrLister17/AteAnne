import { z } from "zod";
import { ConflictError, PermissionError, ValidationError } from "@/domain/errors";
import { EqualReceiptSplit } from "@/domain/receipt/EqualReceiptSplit";
import type { Db, Tx } from "../db";
import { NotFoundError } from "../http/HttpError";
import { EventAggregate, MAX_LINES, MAX_RECEIPTS, MemberRecord } from "../aggregate/EventAggregate";
import { RATE_RULES, RateLimiter } from "../security/RateLimiter";
import { claimsSchema, confirmSplitSchema, createEventSchema, createReceiptSchema, fundingAckSchema, newQuickSplitSchema, quickSplitSchema, receiptSchema, updateReceiptSchema } from "../validation";
import { BaseService, Caller, callerParts } from "./BaseService";
import { addDays, manilaDay } from "@/domain/money/Currency";
import { MAX_PURCHASE_AGE_DAYS, RateService } from "../fx/RateService";
import { SecretGenerator } from "../security/Crypto";
import type { EventService } from "./EventService";

type ReceiptPayload = z.output<typeof receiptSchema>;
type QuickSplitFields = Pick<z.output<typeof quickSplitSchema>, "label" | "amount" | "currency" | "purchasedOn">;
const NEW_EVENT_SCOPE = "new-event";

/**
 * Receipts and claims, both during "Add & claim" (Collecting; D49). Claims are
 * also accepted in Allocating for events started before v0.7.
 *
 * Receipt edits bump the receipt version — older claims and acknowledgements
 * become stale drafts that must be re-confirmed — and the event financial
 * version. Every change ends with advanceIfReady: the bill freezes by itself
 * once the roster is closed and everyone is done.
 */
export class ReceiptService extends BaseService {
  private readonly secrets = new SecretGenerator();

  constructor(
    db: Db,
    private readonly limiter: RateLimiter,
    private readonly rates: RateService | null = null,
  ) {
    super(db);
  }

  /**
   * A receipt in another currency needs the rate of the day it was bought
   * (D61). Fetched here, before the event lock (D57); the freeze reads it from
   * the cache.
   */
  private async prefetchRate(eventId: string, data: ReceiptPayload, existing?: { currency: string; purchasedOn: Date | null }) {
    if (!this.rates) return;
    const event = await this.db.event.findUnique({ where: { id: eventId }, select: { currency: true } });
    const currency = data.currency ?? existing?.currency ?? event?.currency;
    if (!event || !currency || currency === event.currency) return;
    const day = data.purchasedOn ?? (existing?.purchasedOn ? existing.purchasedOn.toISOString().slice(0, 10) : manilaDay());
    await this.rates.ensureDays([day]);
  }

  /** The purchase day must be a real day within the last year and not in the future (Manila calendar). */
  private checkPurchaseDay(day: string | undefined) {
    if (!day) return;
    const today = manilaDay();
    if (day > today) throw new ValidationError("purchase_in_future", "The purchase date can't be after today");
    if (day < addDays(today, -MAX_PURCHASE_AGE_DAYS)) throw new ValidationError("purchase_too_old", "The purchase date must be within the last year");
  }

  /** One financial save for this real person in this event, counted before the event lock (D57). */
  private countSave(caller: Caller, eventId: string) {
    return this.limiter.hit(RATE_RULES.financialSavesPerPerson, `${eventId}:${callerParts(caller).actorId}`);
  }

  async eventIdForReceipt(receiptId: string): Promise<string> {
    const r = await this.db.receipt.findUnique({ where: { id: receiptId }, select: { eventId: true } });
    if (!r) throw new NotFoundError("Receipt not found");
    return r.eventId;
  }

  private assertCanEdit(agg: EventAggregate, me: MemberRecord) {
    agg.machine.assertIn("COLLECTING");
    agg.assertNotCancelled();
    void me;
  }

  private validatePayload(agg: EventAggregate, data: ReceiptPayload) {
    const payer = agg.record.members.find((m) => m.id === data.payerMemberId && m.active);
    if (!payer) throw new ValidationError("bad_payer", "The actual payer must be someone on this event's roster");
    if (data.participantMemberIds && (!data.equalSplit || data.participantMemberIds.some((id) => !agg.activeMembers().some((m) => m.id === id)))) {
      throw new ValidationError("bad_participants", "Choose people on this event’s roster for an equal split");
    }
    if (data.lines.length > MAX_LINES) throw new ValidationError("too_many_lines", `At most ${MAX_LINES} lines per receipt`);
    for (const adj of data.adjustments) {
      for (const i of adj.eligibleLineIndexes ?? []) {
        if (i >= data.lines.length) throw new ValidationError("bad_scope", `"${adj.label}" refers to a line that does not exist`);
      }
      if (adj.eligibleLineIndexes && adj.eligibleLineIndexes.length === 0) {
        throw new ValidationError("empty_scope", `"${adj.label}" must apply to at least one line`);
      }
    }
  }

  async create(caller: Caller, eventId: string, input: z.input<typeof createReceiptSchema>): Promise<{ receiptId: string; replayed?: boolean }> {
    const { idempotencyKey, ...data } = createReceiptSchema.parse(input);
    this.checkPurchaseDay(data.purchasedOn);
    await this.countSave(caller, eventId);
    await this.prefetchRate(eventId, data);
    if (!idempotencyKey) return this.inEvent(caller, eventId, async ({ tx, agg, me }) => ({ receiptId: await this.writeNewReceipt(tx, agg, me, data) }));
    // Same table as quick splits; the scope keeps receipt keys apart from quick-split keys and fits VarChar(40).
    const request = { actorId: callerParts(caller).actorId, scope: `rcpt:${this.secrets.sha256(eventId).slice(0, 32)}`, key: idempotencyKey };
    const fingerprint = this.secrets.sha256(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
    return this.inEvent(caller, eventId, async ({ tx, agg, me }) => {
      const saved = await tx.quickSplitSave.findUnique({ where: { actorId_scope_key: request } });
      if (saved) {
        if (saved.fingerprint !== fingerprint) throw new ConflictError("idempotency_conflict", "This receipt was already saved with different details, so close this form and check the receipt list");
        if (!agg.record.receipts.some((r) => r.id === saved.receiptId)) throw new ConflictError("receipt_removed", "This receipt was saved and then removed, so close this form and add it again");
        return { receiptId: saved.receiptId, replayed: true };
      }
      const receiptId = await this.writeNewReceipt(tx, agg, me, data);
      await tx.quickSplitSave.create({ data: { ...request, eventId, receiptId, fingerprint } });
      return { receiptId, replayed: false };
    });
  }

  async createQuick(actorId: string, eventId: string, input: z.input<typeof quickSplitSchema>) {
    const { idempotencyKey, payerMemberId, participantMemberIds, ...fields } = quickSplitSchema.parse(input);
    const data = this.quickReceipt(fields, payerMemberId, participantMemberIds);
    const request = { actorId, scope: eventId, key: idempotencyKey };
    const fingerprint = this.quickFingerprint(fields, { payerMemberId, participantMemberIds: [...participantMemberIds].sort() });
    this.checkPurchaseDay(data.purchasedOn);
    await this.countSave(actorId, eventId);
    await this.prefetchRate(eventId, data);
    return this.inEvent(actorId, eventId, async ({ tx, agg, me }) => {
      const saved = await tx.quickSplitSave.findUnique({ where: { actorId_scope_key: request } });
      if (saved) {
        this.checkQuickReplay(saved.fingerprint, fingerprint);
        if (!agg.record.receipts.some((r) => r.id === saved.receiptId)) throw new ConflictError("quick_split_removed", "This expense was removed, so start a new draft to save it again");
        return { receiptId: saved.receiptId, replayed: true };
      }
      const receiptId = await this.writeNewReceipt(tx, agg, me, data, true);
      await tx.quickSplitSave.create({ data: { ...request, eventId, receiptId, fingerprint } });
      return { receiptId, replayed: false };
    });
  }

  async createQuickEvent(events: EventService, actorId: string, input: z.input<typeof newQuickSplitSchema>) {
    const { idempotencyKey, title, displayName, guestNames, payerIndex, participantIndexes, ...fields } = newQuickSplitSchema.parse(input);
    const eventData = createEventSchema.parse({ title, displayName, currency: fields.currency, intent: payerIndex === 0 ? "PAID_EXPENSE" : "WILL_PAY_ONLY" });
    const request = { actorId, scope: NEW_EVENT_SCOPE, key: idempotencyKey };
    const fingerprint = this.quickFingerprint(fields, { title, displayName, guestNames, payerIndex, participantIndexes: [...participantIndexes].sort((a, b) => a - b) });
    this.checkPurchaseDay(fields.purchasedOn);
    return this.transaction(async (tx) => {
      // The first write has no event row yet. Serialize new saves for this browser.
      const actors = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Actor" WHERE "id" = ${actorId} FOR UPDATE`;
      if (!actors.length) throw new NotFoundError("Browser session not found");
      const saved = await tx.quickSplitSave.findUnique({ where: { actorId_scope_key: request } });
      if (saved) {
        this.checkQuickReplay(saved.fingerprint, fingerprint);
        const agg = await this.repo.load(tx, saved.eventId);
        const me = agg.memberForActor(actorId);
        agg.assertOwner(me.id);
        if (!agg.record.receipts.some((r) => r.id === saved.receiptId)) throw new ConflictError("quick_split_removed", "This expense was removed, so start a new draft to save it again");
        return { eventId: saved.eventId, memberId: me.id, receiptId: saved.receiptId, joinCode: agg.record.cancelled ? null : events.revealCode(agg.record), recoveryKey: null, recoveryVersion: this.secrets.recoveryVersion(me.recoveryHash), replayed: true };
      }
      const { credentials, memberIds } = await events.createInTransaction(tx, actorId, eventData, guestNames);
      const { eventId } = credentials;
      const agg = await this.repo.load(tx, eventId);
      const data = this.quickReceipt(fields, memberIds[payerIndex], participantIndexes.map((i) => memberIds[i]));
      const receiptId = await this.writeNewReceipt(tx, agg, agg.memberForActor(actorId), data, true);
      await tx.quickSplitSave.create({ data: { ...request, eventId, receiptId, fingerprint } });
      return { ...credentials, receiptId, replayed: false };
    });
  }

  private quickReceipt(fields: QuickSplitFields, payerMemberId: string, participantMemberIds: string[]): ReceiptPayload {
    return {
      label: fields.label,
      payerMemberId,
      participantMemberIds,
      equalSplit: true,
      currency: fields.currency,
      purchasedOn: fields.purchasedOn,
      payable: fields.amount,
      lines: [{ label: fields.label, quantity: 1, amount: fields.amount, mode: "SHARED" }],
      adjustments: [],
    };
  }

  private quickFingerprint(fields: QuickSplitFields, details: Record<string, unknown>): string {
    return this.secrets.sha256(JSON.stringify({ ...fields, amount: fields.amount.toString(), ...details }));
  }

  private checkQuickReplay(saved: string, submitted: string) {
    if (saved !== submitted) throw new ConflictError("idempotency_conflict", "This draft was already saved with different details, so open it or start a new draft");
  }

  private async writeNewReceipt(tx: Tx, agg: EventAggregate, me: MemberRecord, data: ReceiptPayload, confirmOwnShare = false): Promise<string> {
    const eventId = agg.record.id;
    this.assertCanEdit(agg, me);
    if (agg.record.receipts.length >= MAX_RECEIPTS) throw new ConflictError("too_many_receipts", `At most ${MAX_RECEIPTS} receipts per event`);
    this.validatePayload(agg, data);
    const position = Math.max(-1, ...agg.record.receipts.map((r) => r.position)) + 1;
    const currency = data.currency ?? agg.currency;
    const purchasedOn = data.purchasedOn ?? manilaDay();
    const receipt = await tx.receipt.create({
      data: { eventId, authorMemberId: me.id, payerMemberId: data.payerMemberId, label: data.label, payableCentavos: data.payable, equalSplit: data.equalSplit, participantMemberIds: data.participantMemberIds ?? [], position, currency, purchasedOn: new Date(`${purchasedOn}T00:00:00Z`) },
    });
    const lineIds = await this.writeLinesAndAdjustments(tx, receipt.id, [], data);
    await this.bumpFinancial(tx, eventId);
    await this.audit(tx, eventId, me.id, "receipt.created", { receiptId: receipt.id, label: data.label, payable: data.payable.toString(), currency, purchasedOn, equalSplit: data.equalSplit, ...(data.participantMemberIds ? { participantMemberIds: data.participantMemberIds } : {}) });
    await this.payerSavedOwnReceipt(tx, eventId, me, receipt.id, data.payerMemberId, 1, data.payable);
    if (confirmOwnShare && data.participantMemberIds?.includes(me.id)) {
      await tx.claim.createMany({ data: lineIds.map((lineId) => ({ lineId, memberId: me.id, units: 1, receiptVersion: 1 })) });
      await tx.receiptAck.create({ data: { memberId: me.id, receiptId: receipt.id, kind: "FINISHED", receiptVersion: 1 } });
      await tx.member.update({ where: { id: me.id }, data: { claimVersion: { increment: 1 } } });
      await this.audit(tx, eventId, me.id, "claims.saved", { receiptId: receipt.id, status: "finish", lines: lineIds.length, equalSplitAccepted: true });
    }
    await this.advanceIfReady(tx, eventId);
    return receipt.id;
  }

  async update(caller: Caller, receiptId: string, input: z.input<typeof updateReceiptSchema>): Promise<{ version: number }> {
    const data = updateReceiptSchema.parse(input);
    this.checkPurchaseDay(data.purchasedOn);
    const eventId = await this.eventIdForReceipt(receiptId);
    await this.countSave(caller, eventId);
    const existing = await this.db.receipt.findUnique({ where: { id: receiptId }, select: { currency: true, purchasedOn: true } });
    await this.prefetchRate(eventId, data, existing ?? undefined);
    return this.inEvent(caller, eventId, async ({ tx, agg, me }) => {
      this.assertCanEdit(agg, me);
      const receipt = agg.receipt(receiptId);
      const isAuthor = receipt.authorMemberId === me.id;
      if (!isAuthor && !agg.isOwner(me.id)) throw new PermissionError("not_author", "Only the person who entered this receipt, or the organizer, can correct it");
      // A new version would drop a deactivated person's claims or confirmed payment without them (D76).
      agg.deactivation.assertReceiptChangeable(receipt.label, agg.inactiveHolders(receipt).map((m) => m.displayName));
      if (receipt.version !== data.expectedVersion) throw new ConflictError("stale_receipt", "Someone else changed this receipt, so reload it and re-apply your edit");
      if (data.equalSplit && !data.participantMemberIds && receipt.participantMemberIds.length) data.participantMemberIds = receipt.participantMemberIds;
      this.validatePayload(agg, data);
      const currency = data.currency ?? receipt.currency;
      const purchasedOn = data.purchasedOn ?? agg.receiptDay(receipt);
      await tx.receipt.update({
        where: { id: receiptId },
        data: { label: data.label, payerMemberId: data.payerMemberId, payableCentavos: data.payable, equalSplit: data.equalSplit, participantMemberIds: data.participantMemberIds ?? [], currency, purchasedOn: new Date(`${purchasedOn}T00:00:00Z`), version: { increment: 1 } },
      });
      if (data.participantMemberIds) {
        const excluded = { memberId: { notIn: data.participantMemberIds } };
        await tx.claim.deleteMany({ where: { ...excluded, line: { receiptId } } });
        await tx.receiptAck.deleteMany({ where: { ...excluded, receiptId } });
      }
      await this.writeLinesAndAdjustments(tx, receiptId, receipt.lines.map((l) => l.id), data);
      await this.bumpFinancial(tx, eventId);
      await this.audit(tx, eventId, me.id, isAuthor ? "receipt.updated" : "receipt.organizer_correction", {
        receiptId,
        label: data.label,
        fromVersion: receipt.version,
        equalSplit: data.equalSplit,
        ...(currency !== receipt.currency ? { currency: { from: receipt.currency, to: currency } } : {}),
        ...(purchasedOn !== agg.receiptDay(receipt) ? { purchasedOn: { from: agg.receiptDay(receipt), to: purchasedOn } } : {}),
      });
      await this.payerSavedOwnReceipt(tx, eventId, me, receiptId, data.payerMemberId, receipt.version + 1, data.payable);
      await this.advanceIfReady(tx, eventId);
      return { version: receipt.version + 1 };
    });
  }

  /**
   * Saving a receipt that names yourself as the payer is your confirmation that
   * you paid exactly this amount for this version (D49), so there is no
   * separate "I paid" tap. A receipt someone else entered for you still waits
   * for your own confirmation.
   */
  private async payerSavedOwnReceipt(tx: Tx, eventId: string, me: MemberRecord, receiptId: string, payerMemberId: string, version: number, payable: bigint) {
    if (payerMemberId !== me.id) return;
    await tx.fundingAck.create({ data: { receiptId, memberId: me.id, receiptVersion: version, amountCentavos: payable } });
    await this.audit(tx, eventId, me.id, "funding.acknowledged", { receiptId, amount: payable.toString(), version, withSave: true });
  }

  /** Keep IDs of existing lines that were resubmitted (their claims become stale drafts). */
  private async writeLinesAndAdjustments(tx: Tx, receiptId: string, existingLineIds: string[], data: ReceiptPayload) {
    const keep = new Set(data.lines.map((l) => l.id).filter((x): x is string => Boolean(x && existingLineIds.includes(x))));
    await tx.receiptLine.deleteMany({ where: { receiptId, id: { notIn: [...keep] } } });
    await tx.adjustment.deleteMany({ where: { receiptId } });
    const ids: string[] = [];
    for (const [position, l] of data.lines.entries()) {
      const fields = { position, label: l.label, quantity: l.quantity, amountCentavos: l.amount, unitPriceCentavos: l.unitPrice ?? null, mode: data.equalSplit ? "SHARED" as const : l.mode };
      if (l.id && keep.has(l.id)) {
        await tx.receiptLine.update({ where: { id: l.id }, data: fields });
        ids.push(l.id);
      } else {
        ids.push((await tx.receiptLine.create({ data: { receiptId, ...fields } })).id);
      }
    }
    for (const [position, a] of data.adjustments.entries()) {
      await tx.adjustment.create({
        data: {
          receiptId,
          position,
          kind: a.kind,
          label: a.label,
          amountCentavos: a.amount,
          scopeAll: a.eligibleLineIndexes === null,
          eligibleLineIds: (a.eligibleLineIndexes ?? []).map((i) => ids[i]),
        },
      });
    }
    return ids;
  }

  async remove(caller: Caller, receiptId: string): Promise<void> {
    const eventId = await this.eventIdForReceipt(receiptId);
    await this.inEvent(caller, eventId, async ({ tx, agg, me }) => {
      this.assertCanEdit(agg, me);
      const receipt = agg.receipt(receiptId);
      if (receipt.authorMemberId !== me.id && !agg.isOwner(me.id)) throw new PermissionError("not_author", "Only the author or organizer can delete this receipt");
      agg.deactivation.assertReceiptChangeable(receipt.label, agg.inactiveHolders(receipt).map((m) => m.displayName));
      await tx.receipt.delete({ where: { id: receiptId } });
      await this.bumpFinancial(tx, eventId);
      await this.audit(tx, eventId, me.id, "receipt.deleted", { receiptId, label: receipt.label });
      await this.advanceIfReady(tx, eventId);
    });
  }

  /** The named payer signs that they paid exactly this amount for this receipt version. */
  async acknowledgeFunding(caller: Caller, receiptId: string, input: z.input<typeof fundingAckSchema>): Promise<void> {
    const data = fundingAckSchema.parse(input);
    const eventId = await this.eventIdForReceipt(receiptId);
    await this.inEvent(caller, eventId, async ({ tx, agg, me }) => {
      agg.machine.assertIn("COLLECTING");
      agg.assertNotCancelled();
      const receipt = agg.receipt(receiptId);
      if (receipt.payerMemberId !== me.id) throw new PermissionError("not_payer", "Only the named payer can confirm this funding");
      if (receipt.version !== data.receiptVersion || receipt.payableCentavos !== data.amount) {
        throw new ConflictError("stale_receipt", "The receipt changed, so review the new amount before confirming");
      }
      if (agg.fundingAcknowledged(receipt)) return;
      await tx.fundingAck.create({ data: { receiptId, memberId: me.id, receiptVersion: receipt.version, amountCentavos: receipt.payableCentavos } });
      await this.bumpFinancial(tx, eventId);
      await this.audit(tx, eventId, me.id, "funding.acknowledged", { receiptId, amount: receipt.payableCentavos.toString(), version: receipt.version });
      await this.advanceIfReady(tx, eventId);
    });
  }

  /**
   * Save the caller's OWN claims on one receipt. Units over-claims are
   * rejected with 409 inside the event lock, so concurrent saves can never
   * allocate more units than exist.
   */
  async saveClaims(caller: Caller, receiptId: string, input: z.input<typeof claimsSchema>): Promise<{ claimVersion: number }> {
    const data = claimsSchema.parse(input);
    const eventId = await this.eventIdForReceipt(receiptId);
    await this.countSave(caller, eventId);
    return this.inEvent(caller, eventId, async ({ tx, agg, me }) => {
      agg.machine.assertIn("COLLECTING", "ALLOCATING");
      agg.assertNotCancelled();
      const receipt = agg.receipt(receiptId);
      if (!agg.receiptParticipants(receipt).some((m) => m.id === me.id)) throw new PermissionError("not_receipt_participant", "You aren’t included in this split");
      if (receipt.version !== data.receiptVersion) throw new ConflictError("stale_receipt", "This receipt was corrected, so review the new version and claim again");
      if (me.claimVersion !== data.expectedClaimVersion) throw new ConflictError("stale_claims", "Your claims were changed from another tab or device, so reload to see them");
      if (data.acceptEqualSplit) {
        if (!receipt.equalSplit || data.status !== "finish") throw new ValidationError("not_equal_split", "This receipt is not waiting for equal-split confirmation, so reload it");
        data.claims = new EqualReceiptSplit().claimsFor(receipt.lines);
      } else if (receipt.equalSplit && data.status !== "none") {
        throw new ValidationError("equal_split_confirmation", "Confirm your equal share of the whole receipt, or tell the organizer you disagree");
      }
      if (data.status === "none" && data.claims.length) throw new ValidationError("none_with_claims", "Remove your items to say you got nothing from this receipt");
      if (data.status === "finish" && !data.claims.length) throw new ValidationError("finish_without_claims", "Pick your items, or choose “I got nothing from this receipt”");

      const lines = new Map(receipt.lines.map((l) => [l.id, l]));
      const seen = new Set<string>();
      for (const c of data.claims) {
        const line = lines.get(c.lineId);
        if (!line) throw new ValidationError("bad_line", "Claim refers to a line on another receipt");
        if (seen.has(c.lineId)) throw new ValidationError("duplicate_line", "Each line can be claimed once");
        seen.add(c.lineId);
        if (line.mode === "SHARED" && c.units !== 1) throw new ValidationError("shared_units", `"${line.label}" is shared equally; claim it once`);
        if (line.mode === "UNITS") {
          const others = line.claims.filter((x) => x.memberId !== me.id && x.receiptVersion === receipt.version).reduce((a, x) => a + x.units, 0);
          if (others + c.units > line.quantity) {
            throw new ConflictError("over_claim", `Only ${line.quantity - others} of ${line.quantity} "${line.label}" units are left, so your change was not saved`, {
              lineId: line.id,
              available: line.quantity - others,
            });
          }
        }
      }

      await tx.claim.deleteMany({ where: { memberId: me.id, lineId: { in: [...lines.keys()] } } });
      if (data.claims.length) {
        await tx.claim.createMany({ data: data.claims.map((c) => ({ memberId: me.id, lineId: c.lineId, units: c.units, receiptVersion: receipt.version })) });
      }
      if (data.status === "draft") {
        await tx.receiptAck.deleteMany({ where: { memberId: me.id, receiptId } });
      } else {
        const kind = data.status === "none" ? "NONE" : "FINISHED";
        await tx.receiptAck.upsert({
          where: { memberId_receiptId: { memberId: me.id, receiptId } },
          create: { memberId: me.id, receiptId, kind, receiptVersion: receipt.version },
          update: { kind, receiptVersion: receipt.version },
        });
      }
      const updated = await tx.member.update({ where: { id: me.id }, data: { claimVersion: { increment: 1 } } });
      await this.bumpFinancial(tx, eventId);
      await this.audit(tx, eventId, me.id, "claims.saved", { receiptId, status: data.status, lines: data.claims.length, equalSplitAccepted: Boolean(data.acceptEqualSplit) });
      await this.advanceIfReady(tx, eventId);
      return { claimVersion: updated.claimVersion };
    });
  }

  /** The organizer can attest to the saved split for the entire roster in one transaction. */
  async confirmSplit(actorId: string, eventId: string, input: z.input<typeof confirmSplitSchema>) {
    const { expectedFinancialVersion } = confirmSplitSchema.parse(input);
    await this.countSave(actorId, eventId);
    return this.inEvent(actorId, eventId, async ({ tx, agg, me }) => {
      agg.assertOwner(me.id);
      agg.assertNotCancelled();
      agg.machine.assertIn("COLLECTING", "ALLOCATING", "REVIEWING");
      if (agg.record.financialVersion !== expectedFinancialVersion) {
        throw new ConflictError("stale_version", "The bill changed, so review it before confirming for everyone");
      }

      const receipts = agg.record.receipts;
      if (!receipts.length) throw new ConflictError("no_receipts", "Add at least one receipt first");
      if (!agg.hasPendingSplitConfirmations()) return { phase: agg.phase };

      const members = agg.activeMembers();
      const objections = receipts.filter((r) =>
        r.equalSplit && agg.receiptParticipants(r).some((m) => agg.currentAck(r, m.id)?.kind === "NONE"),
      );
      if (objections.length) {
        throw new ConflictError("equal_split_disagreed", "Resolve the equal-split objections first", {
          blockers: objections.map((r) => r.label),
        });
      }

      const entryMemberIds = members.filter((m) => !m.entryComplete).map((m) => m.id);
      if (entryMemberIds.length) {
        await tx.member.updateMany({ where: { id: { in: entryMemberIds } }, data: { entryComplete: true } });
      }

      // Only for payers still on the roster: a deactivated payer's own confirmation is the only one that counts (D76).
      const funding = receipts.filter((r) => !agg.fundingAcknowledged(r) && agg.member(r.payerMemberId).active).map((r) => ({
        receiptId: r.id, memberId: r.payerMemberId, receiptVersion: r.version, amountCentavos: r.payableCentavos,
      }));
      if (funding.length) await tx.fundingAck.createMany({ data: funding });

      const shares = [];
      const claimVersionBumps = new Set<string>();
      for (const receipt of receipts) {
        const memberIds = agg.receiptParticipants(receipt).filter((m) => !agg.currentAck(receipt, m.id)).map((m) => m.id);
        if (!memberIds.length) continue;
        const receiptId = receipt.id;
        const receiptVersion = receipt.version;
        const savedClaimants = new Set(receipt.lines.flatMap((line) =>
          line.claims.filter((c) => c.receiptVersion === receiptVersion).map((c) => c.memberId),
        ));

        if (receipt.equalSplit) {
          const claims = new EqualReceiptSplit().claimsFor(receipt.lines);
          await tx.claim.deleteMany({
            where: { memberId: { in: memberIds }, lineId: { in: claims.map((c) => c.lineId) } },
          });
          await tx.claim.createMany({
            data: memberIds.flatMap((memberId) => claims.map((c) => ({ ...c, memberId, receiptVersion }))),
          });
        }

        await tx.receiptAck.deleteMany({ where: { receiptId, memberId: { in: memberIds } } });
        await tx.receiptAck.createMany({
          data: memberIds.map((memberId) => ({
            receiptId, memberId, receiptVersion,
            kind: receipt.equalSplit || savedClaimants.has(memberId) ? "FINISHED" : "NONE",
          })),
        });
        for (const memberId of memberIds) claimVersionBumps.add(memberId);
        shares.push({ receiptId, receiptVersion, memberIds });
      }

      const updated = await this.repo.load(tx, eventId);
      const blockers = [...new Set([...updated.allocationGate().blockers, ...updated.reviewGate({ requireRates: false }).blockers])];
      if (blockers.length) {
        throw new ConflictError("split_incomplete", "Fix these receipts before confirming for everyone", { blockers });
      }

      if (claimVersionBumps.size) {
        await tx.member.updateMany({ where: { id: { in: [...claimVersionBumps] } }, data: { claimVersion: { increment: 1 } } });
      }
      await this.bumpFinancial(tx, eventId);
      await this.audit(tx, eventId, me.id, "split.organizer_confirmed", {
        entryMemberIds,
        funding: funding.map((ack) => ({ ...ack, amountCentavos: ack.amountCentavos.toString() })),
        shares,
      });
      return { phase: await this.advanceIfReady(tx, eventId) };
    });
  }

  /** Self-only approval of the exact current financial version (a manager may approve for a guest they showed it to). */
  async approveReview(caller: Caller, eventId: string, financialVersion: number): Promise<void> {
    await this.inEvent(caller, eventId, async ({ tx, agg, me }) => {
      agg.machine.assertIn("REVIEWING");
      agg.assertNotCancelled();
      if (agg.record.financialVersion !== financialVersion) throw new ConflictError("stale_version", "The split changed, so review the new version before approving");
      const gate = agg.reviewGate();
      if (!gate.ready) throw new ConflictError("gate_blocked", "There are unresolved blockers", { blockers: gate.blockers });
      await tx.reviewApproval.upsert({
        where: { memberId_financialVersion: { memberId: me.id, financialVersion } },
        create: { eventId, memberId: me.id, financialVersion },
        update: {},
      });
      await this.audit(tx, eventId, me.id, "review.approved", { financialVersion });
    });
  }
}
