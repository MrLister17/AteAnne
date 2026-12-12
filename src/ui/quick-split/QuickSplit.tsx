"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { allocator } from "@/domain/allocation/LargestRemainderAllocator";
import { addDays, CURRENCIES, formatMinor, formatMinorNumber, manilaDay } from "@/domain/money/Currency";
import { parseQuickSplitDraft } from "@/domain/receipt/QuickSplitDraft";
import { api, ApiError, newIdempotencyKey } from "../api";
import { CredentialReveal } from "../components/CredentialReveal";
import { PageShell } from "../components/Shell";
import { ActionError, Button, Card, Disclosure, Field, Notice } from "../components/ui";
import { actionErrorMessage, type View } from "../event/EventContext";
import { toMinor } from "../format";
import { InstallFirst } from "../pwa/InstallFirst";

type EventChoice = { eventId: string; title: string; phase: string; cancelled: boolean };
type Person = { id: string; name: string };
type Created = { eventId: string; joinCode: string | null; recoveryKey: string | null; recoveryVersion?: string };
type Review = {
  label: string;
  amount: string;
  currency: string;
  date: string;
  guests: string[];
  payer: string;
  selected: string[];
  unresolved: string[];
  count: number | null;
  amountIssue: string | null;
};

const SELF = "self";
const normalized = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
const guestId = (name: string) => `guest:${normalized(name)}`;
const isSelf = (name: string) => /^(me|myself|you|ako|ko)$/i.test(name);

function findPerson(hint: string, roster: Person[], self: string) {
  if (isSelf(hint)) return self;
  const matching = roster.filter((person) => normalized(person.name) === normalized(hint));
  return matching.length === 1 ? matching[0].id : "";
}

function draftReview(line: string, view: View | null): Review {
  const parsed = parseQuickSplitDraft(line, view?.event.currency ?? "PHP");
  const names = [...parsed.participants, ...(parsed.payer ? [parsed.payer] : [])];
  const guests = view ? [] : [...new Map(names.filter((name) => !isSelf(name)).map((name) => [normalized(name), name])).values()];
  const self = view?.me.memberId ?? SELF;
  const roster = view ? eventPeople(view) : [{ id: SELF, name: "You" }, ...guests.map((name) => ({ id: guestId(name), name }))];
  const payer = parsed.payer ? findPerson(parsed.payer, roster, self) : self;
  const unresolved = parsed.participants.filter((name) => !findPerson(name, roster, self));
  const matched = parsed.participants.map((name) => findPerson(name, roster, self)).filter(Boolean);
  const selected = parsed.treat
    ? payer ? [payer] : []
    : parsed.participants.length
      ? [...new Set(matched)]
      : parsed.peopleCount !== null ? [] : roster.map((person) => person.id);
  return {
    label: parsed.label,
    amount: parsed.amount ?? "",
    currency: parsed.currency,
    date: manilaDay(),
    guests,
    payer,
    selected,
    unresolved,
    count: parsed.treat ? null : parsed.peopleCount,
    amountIssue: parsed.amountIssue,
  };
}

function eventPeople(view: View): Person[] {
  return view.members.filter((member) => member.active).sort((a, b) => a.seq - b.seq)
    .map((member) => ({ id: member.id, name: member.displayName }));
}

export function QuickSplit({ initialEvent }: { initialEvent: string }) {
  const [eventId, setEventId] = useState(initialEvent);
  const [choices, setChoices] = useState<EventChoice[]>([]);
  const [loaded, setLoaded] = useState<{ id: string; view: View | null } | null>(null);
  const [line, setLine] = useState("");
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let current = true;
    void api.get<{ events: EventChoice[] }>("/api/me")
      .then(({ events }) => {
        if (current) setChoices(events.filter((event) => event.phase === "COLLECTING" && !event.cancelled));
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!eventId) return;
    let current = true;
    void api.get<View>(`/api/events/${eventId}`).then((view) => {
      if (current) setLoaded({ id: eventId, view: view.event.phase === "COLLECTING" && !view.event.cancelled && !view.actingFor ? view : null });
    }).catch(() => {
      if (current) setLoaded({ id: eventId, view: null });
    });
    return () => { current = false; };
  }, [eventId]);

  const view = loaded?.id === eventId ? loaded.view : null;
  const eventUnavailable = Boolean(eventId && loaded?.id === eventId && !view);
  const options = choices.some((event) => event.eventId === eventId) || !eventId
    ? choices
    : [{ eventId, title: view?.event.title ?? "Selected event" }, ...choices];

  return (
    <PageShell title={eventId ? "Quick split" : "Split one expense"} back={locked ? null : eventId ? `/e/${eventId}` : "/"}>
      {options.length > 0 && (
        <div className="mb-4">
          <Field label="Event">
            {(field) => <select {...field} className="field" disabled={locked} value={eventId} onChange={(event) => setEventId(event.target.value)}>
              <option value="">Start a new split</option>
              {options.map((event) => <option key={event.eventId} value={event.eventId}>{event.title}</option>)}
            </select>}
          </Field>
        </div>
      )}
      {eventUnavailable ? (
        <Notice tone="warn">This event isn’t available for new expenses, so choose another event or start a new split</Notice>
      ) : eventId && !view ? (
        <p role="status" className="mt-4 text-muted">Opening event…</p>
      ) : (
        <Composer key={eventId} view={view} line={line} setLine={setLine} lockEvent={setLocked} />
      )}
    </PageShell>
  );
}

function Composer({ view, line, setLine, lockEvent }: {
  view: View | null;
  line: string;
  setLine: (line: string) => void;
  lockEvent: (locked: boolean) => void;
}) {
  const router = useRouter();
  const [reviewedLine, setReviewedLine] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [organizer, setOrganizer] = useState("");
  const [guest, setGuest] = useState("");
  const [eventTitle, setEventTitle] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retryRequired, setRetryRequired] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [uncertainKey, setUncertainKey] = useState(false);
  const requestKeys = useRef(new Map<string, string>());
  const pending = useRef(false);
  const summary = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const roster = view ? eventPeople(view) : [
    { id: SELF, name: organizer.trim() || "You" },
    ...(review?.guests ?? []).map((name) => ({ id: guestId(name), name })),
  ];
  const self = view?.me.memberId ?? SELF;
  const nameOf = (person: Person) => {
    if (person.id === self) return "You";
    const duplicate = roster.some((other) => other.id !== person.id && normalized(other.name) === normalized(person.name));
    return duplicate ? `${person.name} · Person ${roster.indexOf(person) + 1}` : person.name;
  };
  const selectedPeople = review ? roster.filter((person) => review.selected.includes(person.id)) : [];
  const minor = review && toMinor(review.amount, review.currency);
  const validAmount = minor !== null && minor !== "0";
  const exactShares = minor && validAmount && selectedPeople.length
    ? allocator.allocate(BigInt(minor), selectedPeople.map((person) => ({ key: person.id, weight: 1 })))
    : null;
  const dateToday = manilaDay();
  const oldestDate = addDays(dateToday, -366);

  useEffect(() => { input.current?.focus(); }, []);

  function patch(fields: Partial<Review>) {
    setReview((current) => current && { ...current, ...fields });
    setError("");
  }

  function preview(source: string) {
    const next = draftReview(source, view);
    setReview(next);
    setReviewedLine(source);
    setEventTitle(next.label.slice(0, 80));
    setError("");
    requestAnimationFrame(() => summary.current?.focus());
  }

  function addGuest() {
    if (!review) return;
    const name = guest.trim().replace(/\s+/g, " ");
    if (!name || isSelf(name) || review.guests.some((existing) => normalized(existing) === normalized(name)) || normalized(organizer) === normalized(name)) {
      setError("Enter a different name for this guest");
      return;
    }
    if (review.guests.length >= 19) {
      setError("An event can have up to 20 people");
      return;
    }
    patch({ guests: [...review.guests, name], selected: [...review.selected, guestId(name)], unresolved: [] });
    setGuest("");
  }

  function removeGuest(person: Person) {
    if (!review) return;
    patch({
      guests: review.guests.filter((name) => guestId(name) !== person.id),
      selected: review.selected.filter((id) => id !== person.id),
      payer: review.payer === person.id ? "" : review.payer,
    });
  }

  async function save() {
    if (!review || line !== reviewedLine || pending.current) return false;
    const label = review.label.trim();
    const title = eventTitle.trim() || label;
    if (!label || label.length > 80) { setError("Enter an expense name up to 80 characters"); return false; }
    if (!minor || !validAmount) { setError("Enter a positive amount in the selected currency"); return false; }
    if (!roster.some((person) => person.id === review.payer)) { setError("Choose who paid"); return false; }
    if (!selectedPeople.length || review.unresolved.length || (review.count !== null && review.count !== selectedPeople.length)) {
      setError("Review who shares this expense"); return false;
    }
    if (!review.date || review.date < oldestDate || review.date > dateToday) { setError("Choose a purchase date within the last year"); return false; }
    if (!view && !organizer.trim()) { setError("Enter your name to create the event"); return false; }
    if (!view && review.guests.some((name) => normalized(name) === normalized(organizer))) {
      setError("Use a different name for each person"); return false;
    }

    const expense = { label, amount: minor, currency: review.currency, purchasedOn: review.date };
    const body = view
      ? { ...expense, payerMemberId: review.payer, participantMemberIds: selectedPeople.map((person) => person.id) }
      : {
        ...expense, title, displayName: organizer.trim(), guestNames: review.guests,
        payerIndex: roster.findIndex((person) => person.id === review.payer),
        participantIndexes: selectedPeople.map((person) => roster.findIndex((entry) => entry.id === person.id)),
      };
    const serialized = JSON.stringify(body);
    const key = requestKeys.current.get(serialized) ?? newIdempotencyKey();
    requestKeys.current.set(serialized, key);
    const payload = { ...body, idempotencyKey: key };
    pending.current = true;
    lockEvent(true);
    setSaving(true);
    setError("");
    try {
      if (view) {
        await api.post(`/api/events/${view.event.id}/quick-split`, payload);
        router.replace(`/e/${view.event.id}`);
      } else {
        await api.post("/api/events/quick-split/session");
        const result = await api.post<Created>("/api/events/quick-split", payload);
        setCreated(result);
      }
      return true;
    } catch (cause) {
      const uncertain = cause instanceof ApiError && (cause.status === 0 || cause.status === 408 || cause.status >= 500 || cause.code === "bad_response" || (retryRequired && cause.status === 429));
      setRetryRequired(uncertain);
      lockEvent(uncertain);
      setError(uncertain ? "Couldn’t check whether it saved, so retry this split to check without adding a duplicate" : actionErrorMessage(cause));
      return false;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  // A replay never discloses the original key. An explicit replacement is
  // separate from the idempotent Save and must never be retried automatically.
  async function replaceKey() {
    if (!created?.recoveryVersion || created.recoveryKey || pending.current) return;
    if (!confirm("Replace your recovery key? The previous key for this event will stop working")) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const result = await api.post<{ recoveryKey?: string }>(`/api/events/${created.eventId}/recovery-key`, { expectedVersion: created.recoveryVersion });
      // The server issues a 32-byte base64url token. Don't display an incomplete reply.
      if (typeof result?.recoveryKey !== "string" || !/^AA-[A-Za-z0-9_-]{43}$/.test(result.recoveryKey)) {
        setUncertainKey(true);
        return;
      }
      setCreated({ ...created, recoveryKey: result.recoveryKey });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "recovery_changed" && typeof cause.data.recoveryVersion === "string") {
        setCreated({ ...created, recoveryVersion: cause.data.recoveryVersion });
        setUncertainKey(true);
        setError(cause.message);
      } else if (!(cause instanceof ApiError) || cause.status === 0 || cause.status === 408 || cause.status >= 500 || cause.code === "bad_response") {
        setUncertainKey(true);
      } else {
        setError(actionErrorMessage(cause));
      }
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  if (created) {
    const eventUrl = `/e/${created.eventId}`;
    const joinCode = created.joinCode?.replace(/^(.{5})(.{5})$/, "$1-$2") ?? null;
    return (
      <div className="space-y-4">
        <Notice tone="receive" title="Your split is saved">
          {review?.guests.length ? "Open People to give each guest their own access key if they’ll use a phone" : "Your event is ready to share"}
        </Notice>
        {created.recoveryKey ? (
          <CredentialReveal recoveryKey={created.recoveryKey} joinCode={joinCode} doneLabel="Open my event" onDone={() => router.replace(eventUrl)} />
        ) : (
          <Card className="space-y-3">
            <h2 className="font-semibold">Need a recovery key?</h2>
            <p>The save was retried, so the original key can’t be shown again</p>
            {uncertainKey && !error ? (
              <p role="alert">Your key may have changed, so stay in this browser and make a new key before switching devices</p>
            ) : !uncertainKey && !saving && (
              <p className="text-[15px] text-muted">If you already saved a key, keep it and open your event instead</p>
            )}
            <ActionError message={error} />
            {created.recoveryVersion ? (
              <Button full icon="key" busy={saving} busyLabel="Making key…" onClick={replaceKey}>Make a replacement key</Button>
            ) : (
              <p>Open People and choose Your profile &amp; access to make a new recovery key</p>
            )}
            <Button full variant="secondary" disabled={saving} onClick={() => router.replace(eventUrl)}>Open my event</Button>
          </Card>
        )}
      </div>
    );
  }

  const reviewAmount = minor && validAmount
    ? review?.currency === "PHP" ? `₱${formatMinorNumber(BigInt(minor), "PHP")}` : formatMinor(BigInt(minor), review!.currency)
    : null;

  return (
    <div className="space-y-5">
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (!saving && !retryRequired) preview(line); }}>
        <Field label="What did you split?" hint="For example, Dinner ₱2,400 with Anne and Mark">
          {(field) => <textarea {...field} ref={input} className="field min-h-24" rows={2} value={line} maxLength={300} disabled={saving || retryRequired} onChange={(event) => setLine(event.target.value)} />}
        </Field>
        <Button full type="submit" variant={review ? "secondary" : "primary"} disabled={saving || retryRequired}>
          {review ? "Update preview" : "Review split"}
        </Button>
        {!review && <button type="button" className="min-h-11 w-full text-[15px] font-semibold text-violet" onClick={() => { setLine(""); preview(""); }}>Enter details manually</button>}
      </form>

      {review && line === reviewedLine && (
        <div className="space-y-4">
          <Card className="space-y-4">
            <fieldset aria-labelledby="quick-split-preview" disabled={saving || retryRequired} className="min-w-0 space-y-4">
              <div>
                <h2 id="quick-split-preview" ref={summary} tabIndex={-1} className="text-[14px] font-bold tracking-wide text-muted uppercase">Split preview</h2>
                {reviewAmount && <p className="tnum wrap-break-word text-[36px] font-extrabold tracking-tight text-violet">{reviewAmount}</p>}
              </div>
              <Field label="Expense">
                {(field) => <input {...field} className="field" value={review.label} maxLength={80} onChange={(event) => patch({ label: event.target.value })} />}
              </Field>
              <div className="grid grid-cols-[1fr_minmax(6rem,auto)] gap-2">
                <Field label="Amount" hint={review.amountIssue === "ambiguous" ? "More than one amount found, so enter the total for this expense" : undefined}>
                  {(field) => <input {...field} className="field" inputMode="decimal" value={review.amount} onChange={(event) => patch({ amount: event.target.value, amountIssue: null })} />}
                </Field>
                <Field label="Currency">
                  {(field) => <select {...field} className="field" value={review.currency} onChange={(event) => patch({ currency: event.target.value })}>
                    {CURRENCIES.map((currency) => <option key={currency.code}>{currency.code}</option>)}
                  </select>}
                </Field>
              </div>

              {!view && <>
                <Field label="Your name">
                  {(field) => <input {...field} className="field" autoComplete="nickname" maxLength={40} value={organizer} onChange={(event) => { setOrganizer(event.target.value); setError(""); }} />}
                </Field>
                <Disclosure summary="Event name and purchase date">
                  <Field label="Event name">
                    {(field) => <input {...field} className="field" value={eventTitle} maxLength={80} onChange={(event) => { setEventTitle(event.target.value); setError(""); }} />}
                  </Field>
                  <PurchaseDate value={review.date} min={oldestDate} max={dateToday} onChange={(date) => patch({ date })} />
                </Disclosure>
                <div className="space-y-2 border-t border-line pt-3">
                  <Field label="Add a guest" hint="You can manage guests and give each person their own access key later">
                    {(field) => <div className="flex gap-2">
                      <input {...field} className="field min-w-0" maxLength={40} value={guest} onChange={(event) => setGuest(event.target.value)}
                        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addGuest(); } }} />
                      <Button variant="secondary" onClick={addGuest}>Add</Button>
                    </div>}
                  </Field>
                  {roster.filter((person) => person.id !== self).map((person) => (
                    <div key={person.id} className="flex min-h-11 items-center justify-between gap-2">
                      <span className="min-w-0 text-[15px] break-words">{person.name}</span>
                      <button type="button" className="min-h-11 shrink-0 px-2 text-[14px] font-semibold text-violet" aria-label={`Remove guest ${person.name}`} onClick={() => removeGuest(person)}>Remove</button>
                    </div>
                  ))}
                </div>
              </>}

              <Field label="Paid by">
                {(field) => <select {...field} className="field" value={review.payer} onChange={(event) => patch({ payer: event.target.value })}>
                  <option value="">Choose who paid</option>
                  {roster.map((person) => <option key={person.id} value={person.id}>{nameOf(person)}</option>)}
                </select>}
              </Field>
              <div className="space-y-1.5">
                <h3 className="text-[15px] font-semibold">Who shares this expense?</h3>
                {review.unresolved.length > 0 && <p className="text-[14px] text-muted">Couldn’t match {review.unresolved.join(", ")}, so check the people below</p>}
                {review.count !== null && review.count !== selectedPeople.length && <p className="text-[14px] text-muted">Your line asked for {review.count} people</p>}
                {roster.map((person) => (
                  <label key={person.id} className="flex min-h-11 items-center gap-3 rounded-xl bg-surface-2 px-3 py-2">
                    <input type="checkbox" className="size-5 shrink-0 accent-[var(--violet)]" checked={review.selected.includes(person.id)}
                      onChange={(event) => patch({
                        selected: event.target.checked ? [...review.selected, person.id] : review.selected.filter((id) => id !== person.id),
                        unresolved: [],
                      })} />
                    <span className="min-w-0 flex-1 wrap-break-word text-[15px]">{nameOf(person)}</span>
                    {exactShares?.has(person.id) && <span className="tnum shrink-0 text-[14px] font-semibold">{formatMinor(exactShares.get(person.id)!, review.currency)}</span>}
                  </label>
                ))}
                {(review.unresolved.length > 0 || (review.count !== null && review.count !== selectedPeople.length)) && (
                  <Button variant="secondary" onClick={() => patch({ unresolved: [], count: null })}>Use selected people</Button>
                )}
                {selectedPeople.length === 1 && selectedPeople[0].id === review.payer && <p className="text-[14px] text-muted">The payer covers the full amount and nobody owes a share</p>}
              </div>
              {view && (
                <Disclosure summary="Purchase date">
                  <PurchaseDate value={review.date} min={oldestDate} max={dateToday} onChange={(date) => patch({ date })} />
                </Disclosure>
              )}
            </fieldset>
          </Card>
          <ActionError message={error} />
          {view ? <Button full busy={saving} busyLabel="Saving split…" onClick={save}>Save split</Button> : (
            <InstallFirst><Button full busy={saving} busyLabel="Saving split…" onClick={save}>Save split</Button></InstallFirst>
          )}
        </div>
      )}
    </div>
  );
}

function PurchaseDate({ value, min, max, onChange }: { value: string; min: string; max: string; onChange: (date: string) => void }) {
  return (
    <Field label="Bought on">
      {(field) => <input {...field} className="field" type="date" value={value} min={min} max={max} onChange={(event) => onChange(event.target.value)} />}
    </Field>
  );
}
