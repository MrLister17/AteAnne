"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Phase } from "@/domain/event/PhaseMachine";
import { api } from "../api";
import { ShareJoin } from "../components/CredentialReveal";
import { Icon } from "../components/Icon";
import { ActionError, BalanceBanner, Blockers, Button, Card, Disclosure, Notice, SectionTitle, Sheet, useToast } from "../components/ui";
import { useAction, useEvent, useInlineAction } from "./EventContext";
import { CurrencySwitch } from "./CurrencySwitch";
import { CashPayments, creditLabel } from "./CashPayments";
import { everyoneAnswered } from "./todo";
import { ReminderButton } from "./ReminderPanel";
import { AttentionQueue, NextCard } from "./NextCard";
import { taskLine } from "./next";

/**
 * The event's Home tab, in reading order (D48, D49):
 *   1. you: balance, what's left for you to do (with the "entered every receipt" tick), the organizer's note
 *   2. organizer, while people can still join: invite them, then "Everyone's here"
 *   3. the group: what happens next and what it is waiting on; it moves on by itself
 *   4. people without a phone, and the auto-delete date as fine print
 * Rarely needed controls (correct the bill, new join code) sit one tap away
 * behind plainly worded rows, never removed.
 */
export function OverviewTab() {
  const { view, me, event, shown, moneyAbs, viewRate, focus } = useEvent();
  const phase = event.phase;
  const myPos = view.settlement?.positions.find((p) => p.memberId === me.memberId);
  // An estimate only once everyone has answered; until then the first claimant would look like they owe everything.
  const estimate = view.calculation.ok && everyoneAnswered(view) ? view.calculation.positions.find((p) => p.memberId === me.memberId) : null;
  const position = myPos ?? estimate;
  const deletesSoon = event.daysUntilDeletion <= 7;
  const rosterOpen = phase === "COLLECTING" && !event.rosterLockedAt;
  const attention = useRef<HTMLElement>(null);
  const overviewEntry = focus?.overviewEntry;
  const showReminder = overviewEntry === "reminder" && !view.actingFor;
  const waitingForPayment = view.next.kind === "waiting" && Boolean(view.next.incoming) && !view.cash.paused;

  useEffect(() => {
    if (overviewEntry === "attention") attention.current?.focus();
  }, [overviewEntry]);

  return (
    <div className="space-y-4">
      <section ref={attention} tabIndex={-1} aria-label="Event balance and next steps" data-testid="event-attention" className="scroll-mt-28 space-y-3 rounded-2xl">
        <NextCard
          where="home"
          balance={position && (
            <BalanceBanner
              net={position.remaining}
              estimate={!myPos}
              display={shown(position.remaining, { abs: true })}
              exact={viewRate ? moneyAbs(position.remaining) : undefined}
              {...creditLabel(view, me.memberId, (v) => moneyAbs(v))}
            />
          )}
        />
        <AttentionQueue defaultOpen={overviewEntry === "attention"} />
        <ReminderButton initialOpen={showReminder} primary={waitingForPayment} />
      </section>

      {position && (
        <>
          <CurrencySwitch />
          <Disclosure summary="Balance details" icon="wallet" className="px-1">
            <dl className="space-y-1 text-[14px]">
              <div className="flex flex-wrap justify-between gap-x-2">
                <dt>Paid to merchants</dt>
                <dd className="tnum font-semibold">{shown(position.funding)}</dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-2">
                <dt>Your share</dt>
                <dd className="tnum font-semibold">{shown(position.cost)}</dd>
              </div>
            </dl>
            <p className="text-[14px] text-muted">
              {phase === "DONE" ? "All payments confirmed" : myPos ? "Frozen bill · confirmed payments included" : "Estimate until the bill is frozen"}
            </p>
          </Disclosure>
        </>
      )}

      {deletesSoon && <DeletionNotice />}

      {view.canConfirmSplit && <ConfirmSplit />}
      {phase === "COLLECTING" && !event.cancelled && !view.actingFor && view.receipts.length < 25 && (
        <Link href={`/quick-split?event=${encodeURIComponent(event.id)}`} className="btn btn-secondary w-full">
          <Icon name="plus" size={20} /> Quick split
        </Link>
      )}
      {(phase === "COLLECTING" || phase === "ALLOCATING" || phase === "REVIEWING") && !event.cancelled && <CashPayments where="home" />}
      {phase === "COLLECTING" && me.entryComplete && !event.cancelled && <UndoDoneAdding />}

      {event.note && (
        <Card>
          <p className="text-[14px] font-semibold text-muted">Note from the organizer</p>
          <p className="mt-1 whitespace-pre-wrap">{event.note}</p>
        </Card>
      )}

      {me.isOwner && rosterOpen && <InviteCard />}

      <NextStep />

      {me.canManageGuests && <GuestsPanel />}

      {!deletesSoon && <DeletionNotice quiet />}
    </div>
  );
}

function ConfirmSplit() {
  const { view, event, name, money } = useEvent();
  const { run, error, clearError } = useInlineAction();
  const [reviewedVersion, setReviewedVersion] = useState<number | null>(null);
  const changed = reviewedVersion !== event.financialVersion;

  return (
    <>
      <Button
        full
        variant="tonal"
        icon="check"
        onClick={() => {
          clearError();
          setReviewedVersion(event.financialVersion);
        }}
      >
        Confirm for everyone
      </Button>
      {reviewedVersion !== null && (
        <Sheet
          open
          title="Confirm for everyone?"
          onClose={() => setReviewedVersion(null)}
          footer={
            <div className="space-y-2">
              <ActionError message={changed ? "The bill changed, so close this and check the latest split" : error} />
              <Button
                full
                busyLabel="Confirming…"
                disabled={changed}
                onClick={async () => {
                  const result = await run(
                    () => api.post(`/api/events/${event.id}/confirm-split`, { expectedFinancialVersion: reviewedVersion }),
                    "Split confirmed for everyone",
                  );
                  if (result) setReviewedVersion(null);
                  return result;
                }}
              >
                Confirm split
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            <p>You’re confirming that all receipts are in and the payers below are correct</p>
            <ul className="space-y-2" aria-label="Receipts and payers">
              {view.receipts.map((receipt) => (
                <li key={receipt.id} className="card p-3">
                  <p className="font-semibold">{receipt.label}</p>
                  <p className="text-[15px] text-muted">{name(receipt.payerId)} paid {money(receipt.payable, receipt.currency)}{receipt.equalSplit ? " · split equally" : ""}</p>
                </li>
              ))}
            </ul>
            <p className="text-[15px] text-muted">Itemized receipts use saved claims, so anyone with no items saved gets no share</p>
            <p className="text-[15px] text-muted">Each recipient still confirms the money they receive</p>
          </div>
        </Sheet>
      )}
    </>
  );
}

/** Every event auto-deletes N days after creation: a quiet line at the bottom, a warning at the top in the last week. */
function DeletionNotice({ quiet = false }: { quiet?: boolean }) {
  const { event, setTab } = useEvent();
  const deletesAt = new Date(event.deletesAt);
  const daysLeft = event.daysUntilDeletion;
  const date = deletesAt.toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" });
  const exportLink = (
    <button type="button" onClick={() => setTab("people")} className="inline-flex min-h-11 items-center font-semibold text-violet underline underline-offset-2">
      Export a copy
    </button>
  );
  if (quiet) {
    return (
      <p className="px-1 pt-2 text-center text-[13px] text-muted">
        Auto-deletes {date} · {exportLink}
      </p>
    );
  }
  return (
    <Notice tone="warn" title={`Deletes in ${daysLeft} day${daysLeft === 1 ? "" : "s"} (${date})`}>
      <p>
        What people owe still counts after it’s deleted · {exportLink}
      </p>
    </Notice>
  );
}

/** Once you've said you're done adding receipts: a quiet way to take it back. */
function UndoDoneAdding() {
  const { view, me, event } = useEvent();
  const { run, error } = useInlineAction();
  return (
    <div className="px-1">
      <p className="flex flex-wrap items-center gap-x-2 text-[14px] text-muted">
        <span>{view.actingFor ? `${me.displayName} is done adding receipts ·` : "You said you’re done adding receipts ·"}</span>
        <button
          type="button"
          className="inline-flex min-h-11 items-center font-semibold text-violet underline underline-offset-2"
          onClick={() => void run(() => api.patch(`/api/events/${event.id}/me`, { entryComplete: false }), "Okay, add your other receipts")}
        >
          Undo
        </button>
      </p>
      <ActionError message={error} />
    </div>
  );
}

/**
 * What happens next for the whole group. Nobody presses a button to move on
 * (D49): the bill freezes once the roster is closed and everyone is done, and
 * a paid event closes a day after its last payment. The organizer only
 * freezes by hand after a correction (or for an event started before v0.7).
 */
function NextStep() {
  const { view, me, event } = useEvent();
  const act = useAction();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const owner = me.isOwner;
  const organizer = view.members.find((m) => m.isOwner)?.displayName ?? "The organizer";
  const g = view.gates;
  const move = async (target: Phase, label: string, reason?: string) => {
    setBusy(true);
    await act(() => api.post(`/api/events/${event.id}/phase`, { target, expectedFinancialVersion: event.financialVersion, reason }), label);
    setBusy(false);
  };

  if (event.phase === "SETTLING") {
    const done = g.done;
    if (!done) return null;
    const reopenAllowed = Boolean(view.settlement && g.correcting?.ready);
    return (
      <>
        <SectionTitle>The group</SectionTitle>
        <Card className="space-y-3">
          <p className="text-[17px] font-semibold">{done.ready ? "Everyone’s paid" : "Payments in progress"}</p>
          <Blockers items={transferBlockers(done.blockers)} title="Still to confirm" limit={3} quiet />
          <Disclosure summary="How payments close" icon="info" className="border-t border-line pt-1">
            <p className="text-[14px] text-muted">
              {done.ready
                ? "The event closes a day after the last confirmation, leaving time to correct a mistake"
                : "The recipient confirms each payment, and the event closes a day after the last confirmation"}
            </p>
          </Disclosure>
          {owner && (
            <Disclosure summary="Something wrong with the bill?" className="border-t border-line pt-1">
              <p className="text-[14px] text-muted">Reopens receipts and claims so you can fix them (confirmed payments are kept), then freeze the bill again when it’s right</p>
              {reopenAllowed ? (
                <Button full variant="tonal" busy={busy} busyLabel="Reopening…" onClick={() => {
                  const reason = prompt("Why does the bill need a correction? Confirmed payments carry forward and prior statements become read-only, so correct any mistaken payment confirmations first");
                  if (reason === null) return;
                  if (reason.trim().length < 3 || reason.trim().length > 300) {
                    toast("Enter a correction reason between 3 and 300 characters", "error");
                    return;
                  }
                  void move("COLLECTING", "Reopened for correction; prior payments and statement are preserved", reason.trim());
                }}>
                  Correct the bill
                </Button>
              ) : (
                <Blockers items={g.correcting?.blockers ?? []} title="Before correcting the bill" />
              )}
            </Disclosure>
          )}
        </Card>
      </>
    );
  }

  // Step 1, "Add & claim" (also events from before v0.7 still in Allocating/Reviewing).
  const freeze = g.freeze;
  if (!freeze) return null;
  const correcting = !g.autoFreeze;
  const byHand = correcting || event.phase !== "COLLECTING";
  const detail = owner
    ? correcting
      ? "Fix receipts or claims, then freeze it when it’s right (confirmed payments carry over)"
      : "The bill freezes by itself once everyone is done, then each person sees exactly who to pay"
    : correcting
      ? `${organizer} is fixing the bill, so check your claims and you’ll see what to pay once it’s frozen again`
      : "The bill freezes by itself once everyone is done, then you’ll see exactly who to pay";
  return (
    <>
      <SectionTitle>The group</SectionTitle>
      <Card className="space-y-3">
        <div>
          <p className="text-[17px] font-semibold">{correcting ? "Fix the bill, then freeze it again" : "Next: everyone pays"}</p>
          <p className="mt-0.5 text-[14px] text-muted">{detail}</p>
        </div>
        <Blockers items={freeze.blockers} title="Waiting on" limit={3} quiet />
        {owner && byHand && !freeze.ready && (
          <p className="text-[14px] text-muted">{correcting ? "“Freeze the corrected bill” appears above once everyone is done" : "“Freeze the bill now” appears above once everyone is done"}</p>
        )}
        {owner && event.phase !== "COLLECTING" && (
          <Disclosure summary="Need to fix a receipt? Reopen receipts" className="border-t border-line pt-1">
            <Button full variant="tonal" busy={busy} busyLabel="Reopening…" onClick={() => void move("COLLECTING", "Receipts reopened")}>
              Reopen receipts
            </Button>
          </Disclosure>
        )}
      </Card>
    </>
  );
}

/**
 * The per-transfer lines say it all; "X: a non-zero balance remains" only repeats them.
 * Likewise "Ben → Ana: PHP 400.00 not yet confirmed received." repeats the
 * "…PHP 400.00 awaiting confirmation." line for the same transfer and amount.
 */
function transferBlockers(blockers: string[]): string[] {
  const transfers = blockers.filter((b) => !/a non-zero balance remains/.test(b));
  const list = transfers.length ? transfers : blockers;
  const awaiting = new Set<string>();
  for (const b of list) {
    const m = /^(.*): (.*) awaiting confirmation\.$/.exec(b);
    if (m) awaiting.add(`${m[1]}|${m[2]}`);
  }
  return list.filter((b) => {
    const m = /^(.*): (.*) not yet confirmed received\.$/.exec(b);
    return !(m && awaiting.has(`${m[1]}|${m[2]}`));
  });
}

/**
 * Organizer, while people can still join: the join code up front, then
 * "Everyone's here", which closes joining for good (D49). Rare code controls
 * are one tap away.
 */
function InviteCard() {
  const { view, me, event, goTo } = useEvent();
  const act = useAction();
  const people = view.members.filter((m) => m.active).length;
  const noGuests = !view.members.some((m) => m.isGuest && m.active);
  const addGuest = me.canManageGuests && !event.cancelled && noGuests && (
    <button type="button" onClick={() => goTo("people", { addGuest: true })} className="flex min-h-11 w-full items-center gap-2 text-left text-[15px] font-semibold text-violet">
      <Icon name="user" size={18} className="shrink-0" />
      <span className="flex-1">Add someone without a phone</span>
      <Icon name="chevron" size={18} className="shrink-0" />
    </button>
  );
  // When "Everyone's here" is the organizer's next step, the Next card already shows it.
  const everyonesHere = view.next.kind !== "everyoneHere" && (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="text-[14px] text-muted">Closes joining for this event</p>
      <Button
        full
        variant="secondary"
        icon="lock"
        busyLabel="Closing…"
        disabled={event.cancelled}
        onClick={() => {
          if (!confirm(`Close joining? ${people} ${people === 1 ? "person is" : "people are"} in and nobody else can join after this`)) return;
          return act(() => api.post(`/api/events/${event.id}/lock`), "Joining closed");
        }}
      >
        Everyone’s here
      </Button>
    </div>
  );

  return (
    <>
      <div id="invite" className="scroll-mt-28">
        <SectionTitle>Invite people</SectionTitle>
      </div>
      <Card className="space-y-3">
        {event.joinsOpen && event.joinCode ? (
          <>
            <p className="tnum rounded-2xl bg-violet-soft py-3 text-center font-mono text-[24px] font-bold tracking-[0.12em] text-violet" data-testid="join-code" aria-label={`Join code ${event.joinCode}`}>
              {event.joinCode}
            </p>
            <ShareJoin code={event.joinCode} />
            <p className="text-[13px] text-muted">
              {people} of 20 joined · code expires {new Date(event.joinCodeExpiresAt!).toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: "Asia/Manila" })}
            </p>
            {addGuest}
            {everyonesHere}
            <Disclosure summary="More join options" className="border-t border-line pt-1">
              <p className="text-[14px] text-muted">A new code stops the old one from working</p>
              <Button full variant="tonal" onClick={() => act(() => api.post(`/api/events/${event.id}/code`), "New code created; the old one stopped working")}>
                New code
              </Button>
            </Disclosure>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[15px] text-muted">The join code is off · {people} people</p>
              {!event.cancelled && (
                <Button variant="secondary" onClick={() => act(() => api.post(`/api/events/${event.id}/code`), "Joining reopened with a new code")}>
                  New code
                </Button>
              )}
            </div>
            {addGuest}
            {everyonesHere}
          </>
        )}
      </Card>
    </>
  );
}

/** Organizer/admin: everyone added without a phone, what they're waiting on, and a one-tap way to act for them. */
function GuestsPanel() {
  const { view, me, name, actAs, showPerson, goTo } = useEvent();
  const guests = view.members.filter((m) => m.isGuest && m.active);
  if (guests.length === 0) {
    // The organizer gets this link inside "Invite people"; admins get it here.
    if (me.isOwner || view.event.phase !== "COLLECTING" || view.event.rosterLockedAt || view.event.cancelled) return null;
    return (
      <button type="button" onClick={() => goTo("people", { addGuest: true })} className="card flex min-h-14 w-full items-center gap-3 px-4 text-left text-[15px] font-semibold text-violet">
        <Icon name="user" size={20} className="shrink-0" />
        <span className="flex-1">Add someone without a phone</span>
        <Icon name="chevron" size={18} className="shrink-0" />
      </button>
    );
  }
  return (
    <>
      <SectionTitle>People without a phone</SectionTitle>
      <ul className="card divide-y divide-line p-0" data-testid="guests-panel">
        {guests.map((g) => {
          const todo = (view.group.members.find((x) => x.memberId === g.id)?.tasks ?? []).map((t) => taskLine(t, name, view.event.currency));
          return (
            <li key={g.id} className="space-y-2 px-4 py-3">
              {todo.length === 0 ? (
                <div className="flex min-h-11 items-center gap-2">
                  <p className="min-w-0 flex-1 truncate font-semibold">{g.displayName}</p>
                  <span className="text-[13px] font-semibold text-receive">✓ nothing to do</span>
                </div>
              ) : (
                <details className="group">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1 truncate font-semibold">{g.displayName}</span>
                    <span className="text-[13px] font-semibold text-coral-ink">{todo.length} to do</span>
                    <Icon name="chevron" size={16} className="shrink-0 text-muted transition-transform group-open:rotate-90" />
                  </summary>
                  <ul className="list-disc space-y-0.5 pt-1 pb-1 pl-5 text-[14px] text-muted">
                    {todo.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="tonal" onClick={() => showPerson(g.id)}>
                  Show amount
                </Button>
                <Button variant={todo.length ? "primary" : "secondary"} icon="hand" disabled={view.event.phase === "DONE"} onClick={() => actAs(g.id)}>
                  Act for {g.displayName.split(" ")[0]}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
