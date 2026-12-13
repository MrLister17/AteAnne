"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { EventActivity } from "@/server/services/QueryService";
import { startPolling } from "../net/poll";
import { api } from "../api";
import { CredentialReveal } from "../components/CredentialReveal";
import { Icon, type IconName } from "../components/Icon";
import {
  Avatar,
  Blockers,
  Button,
  Card,
  CopyButton,
  Disclosure,
  Field,
  Notice,
  SectionTitle,
  Sheet,
} from "../components/ui";
import { timeAgo } from "../format";
import { useAction, useEvent } from "./EventContext";
import { CURRENCY_CODES, currencyInfo } from "@/domain/money/Currency";
import { useTutorial } from "../tutorial/TutorialProvider";

const AUDIT_TEXT: Record<string, string> = {
  "event.created": "created the event",
  "member.joined": "joined",
  "member.removed": "removed a duplicate member",
  "member.recovered": "recovered access on a new device",
  "member.renamed": "changed a name",
  "member.guest_added": "added someone without a phone",
  "member.guest_key_issued": "made a key so a guest can use their own phone",
  "member.guest_took_over": "started using their own phone",
  "member.admin_added": "made someone an admin",
  "member.admin_removed": "removed an admin",
  "member.recovery_rotated": "rotated their recovery key",
  "member.access_reissued": "reissued access after an identity check",
  "member.deactivated": "deactivated access",
  "code.rotated": "made a new join code",
  "code.closed": "closed joining",
  "roster.locked": "said everyone’s here (joining closed)",
  "bill.correction_started": "reopened the bill to correct it",
  "entry.completed": "finished entering receipts",
  "entry.reopened": "reopened receipt entry",
  "receipt.created": "added a receipt",
  "receipt.updated": "edited a receipt",
  "receipt.organizer_correction": "corrected a receipt (organizer)",
  "receipt.deleted": "deleted a receipt",
  "receipt.scanned": "scanned a receipt photo",
  "funding.acknowledged": "confirmed paying a receipt",
  "claims.saved": "saved claims",
  "split.organizer_confirmed": "confirmed the split for everyone",
  "review.approved": "approved the split",
  "phase.changed": "moved the event to a new step",
  "snapshot.frozen": "froze the statement",
  "instructions.updated": "updated payment details",
  "payment.reported": "reported a payment",
  "payment.verified": "confirmed receiving a payment",
  "payment.rejected": "marked a payment not received",
  "payment.cancelled": "cancelled a pending report",
  "payment.verification_reversed": "reversed a confirmation",
  "payment.marked_settled": "marked a payment settled outside Hatian",
  "dispute.choice": "answered a dispute",
  "asset.uploaded": "uploaded a private image",
  "asset.removed": "removed a receipt photo",
  "event.cancelled": "cancelled the event",
  "event.uncancelled": "un-cancelled the event",
  "event.currency_changed": "changed the settle-up currency",
  "cash.reported": "recorded a cash payment",
  "cash.verified": "confirmed receiving cash",
  "cash.rejected": "said cash didn’t arrive",
  "cash.cancelled": "cancelled a cash payment",
  "cash.verification_reversed": "undid a cash confirmation",
  "cash.dispute_choice": "answered about a cash payment",
  "snapshot.replanned": "updated the payment plan after cash",
};

type Panel =
  | "person"
  | "add"
  | "profile"
  | "exports"
  | "settings"
  | "help"
  | "activity"
  | "guest-key"
  | "reissue"
  | "replacement"
  | "new-key"
  | "delete"
  | "deactivate";

export function PeopleTab() {
  const router = useRouter();
  const { view, me, event, actAs, showPerson, focus } = useEvent();
  const tutorial = useTutorial();
  const act = useAction();
  const acting = Boolean(view.actingFor);
  const canAdd =
    me.canManageGuests &&
    event.phase === "COLLECTING" &&
    !event.rosterLockedAt &&
    !event.cancelled;
  const [panel, setPanel] = useState<Panel | null>(() => (focus?.addGuest && canAdd ? "add" : null));
  const navigationGeneration = useRef(0);
  const navigate = (next: Panel | null) => {
    navigationGeneration.current += 1;
    setPanel(next);
  };
  const [personId, setPersonId] = useState<string | null>(null);
  const [guestKey, setGuestKey] = useState<string | null>(null);
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [reissuedKey, setReissuedKey] = useState<{
    key: string;
    expiresAt: string;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState(me.displayName);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [confirmTitle, setConfirmTitle] = useState("");
  const person = view.members.find((m) => m.id === personId);
  const hasReports = Boolean(
    view.settlement?.hasReports || view.paymentHistory.length,
  );
  const canManagePerson = Boolean(person?.active && !acting && !person.isOwner);
  const canRemove =
    canManagePerson &&
    person &&
    (me.isOwner || (me.canManageGuests && person.isGuest)) &&
    event.phase === "COLLECTING" &&
    !event.rosterLockedAt &&
    !person.referenced;
  const canAdmin =
    canManagePerson &&
    person &&
    me.isOwner &&
    !person.isGuest &&
    event.phase !== "DONE";
  const canReissue = canManagePerson && person && me.isOwner && !person.isGuest;
  const canHelp = Boolean(
    person?.active && person.isGuest && me.canManageGuests,
  );
  // Someone with money in the event (or past "Everyone's here") is deactivated
  // instead of removed (D76); the server says who may and what's still waiting.
  const canDeactivate = Boolean(
    canManagePerson && person && !canRemove && person.deactivationBlockers,
  );
  const close = () => {
    navigate(null);
    setEditing(false);
    setGuestKey(null);
    setNewKey(null);
    setReissuedKey(null);
    setIdentityConfirmed(false);
    setUnderstood(false);
    setConfirmTitle("");
  };
  const parent =
    panel === "reissue" || panel === "replacement" || panel === "guest-key" || panel === "deactivate"
      ? "person"
      : panel === "new-key"
        ? "profile"
        : panel === "delete"
          ? "settings"
          : null;
  const back = () => {
    navigate(parent);
    setGuestKey(null);
    setNewKey(null);
    setReissuedKey(null);
    setIdentityConfirmed(false);
    setUnderstood(false);
    setConfirmTitle("");
  };
  const titles: Record<Panel, string> = {
    person: person?.displayName ?? "Person details",
    add: "Add someone without a phone",
    profile: "Your profile & access",
    exports: "Download event record",
    settings: "Event settings",
    help: "Help & privacy",
    activity: "Activity",
    "guest-key": `Access for ${person?.displayName ?? "guest"}`,
    reissue: `Reissue access for ${person?.displayName ?? "member"}`,
    replacement: `Replacement key for ${person?.displayName ?? "member"}`,
    "new-key": "New recovery key",
    delete: "Delete event",
    deactivate: `Deactivate ${person?.displayName ?? "person"}`,
  };
  const showAmount = (memberId: string) => {
    close();
    showPerson(memberId);
  };

  return (
    <div className="space-y-4" data-testid="people-overview">
      <div className="px-1">
        <h2 className="text-[22px] font-bold">People</h2>
        <p className="text-[14px] text-muted">
          {view.members.filter((m) => m.active).length}{" "}
          {view.members.filter((m) => m.active).length === 1 ? "person" : "people"}
          {event.rosterLockedAt ? " · joining closed" : ""}
        </p>
      </div>
      <Card className="p-0">
        <ul className="divide-y divide-line" aria-label="Event members">
          {view.members.map((m) => {
            const role = m.isOwner
              ? "Organizer"
              : m.isAdmin
                ? "Admin"
                : m.isGuest
                  ? "No phone"
                  : null;
            const entry = m.entryComplete ? "Entry done" : "Still entering";
            const status = !m.active ? "Inactive" : event.phase === "COLLECTING" ? entry : null;
            const description = [role, status].filter(Boolean).join(" · ");
            return (
              <li key={m.id}>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className="flex min-h-14 w-full items-center gap-3 rounded-xl px-4 py-2 text-left active:bg-surface-2"
                  onClick={() => {
                    setPersonId(m.id);
                    setDisplayName(me.displayName);
                    navigate(m.isMe ? "profile" : "person");
                  }}
                >
                  <Avatar name={m.displayName} seq={m.seq} />
                  <span className="min-w-0 flex-1">
                    {/* The name comes from the visible text (WCAG 2.5.3), so "View Lola" also works for voice control. */}
                    <span className="block truncate font-semibold">
                      <span className="sr-only">View </span>
                      {m.displayName}
                      {m.isMe && (
                        <span className="font-normal text-muted"> (you)</span>
                      )}
                    </span>
                    {description && (
                      <span className="mt-0.5 block text-[13px] break-words text-muted">
                        {description}
                      </span>
                    )}
                  </span>
                  <Icon
                    name="chevron"
                    size={18}
                    className="shrink-0 text-muted"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </Card>
      {canAdd && (
        <Button
          full
          variant="secondary"
          icon="plus"
          aria-haspopup="dialog"
          onClick={() => navigate("add")}
        >
          Add someone without a phone
        </Button>
      )}

      <SectionTitle>Your details</SectionTitle>
      <Card className="p-0">
        <PeopleRow
          icon="user"
          title="Your profile & access"
          onClick={() => {
            setDisplayName(me.displayName);
            navigate("profile");
          }}
        />
      </Card>
      <SectionTitle>Event tools</SectionTitle>
      <Card className="divide-y divide-line p-0">
        {!acting && (
          <PeopleRow
            icon="download"
            title="Download event record"
            onClick={() => navigate("exports")}
          />
        )}
        <PeopleRow
          icon="clock"
          title="Activity"
          onClick={() => navigate("activity")}
        />
        {me.isOwner && !acting && event.phase !== "DONE" && (
          <PeopleRow
            icon="shield"
            title="Event settings"
            onClick={() => navigate("settings")}
          />
        )}
      </Card>
      <Card className="p-0">
        <PeopleRow
          icon="help"
          title="Help & privacy"
          onClick={() => navigate("help")}
        />
      </Card>

      <Sheet
        open={panel !== null}
        onClose={close}
        onBack={parent ? back : undefined}
        title={panel ? titles[panel] : "People"}
      >
        {panel === "person" && person && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <Avatar name={person.displayName} seq={person.seq} size={48} />
              <div className="min-w-0">
                <h3 className="break-words text-[22px] font-bold">
                  {person.displayName}
                </h3>
                <p className="text-[14px] text-muted">
                  {!person.active
                    ? "Inactive"
                    : person.isOwner
                      ? "Organizer"
                      : person.isAdmin
                        ? "Admin"
                        : person.isGuest
                          ? "Added without a phone"
                          : "Uses their own phone"}
                </p>
              </div>
            </div>
            {!person.active && (
              <Notice tone="info" title={`${person.displayName} was deactivated`}>
                They can’t open this event anymore, and their receipts, items and payments stay on the bill
              </Notice>
            )}
            {event.phase === "COLLECTING" && person.active && (
              <Card className="space-y-2 text-[15px]">
                <p>
                  {person.entryComplete
                    ? "✓ Finished entering receipts"
                    : "Still entering receipts"}
                </p>
              </Card>
            )}
            {(canHelp || !acting) && (
              <Button
                full
                variant="tonal"
                icon="eye"
                onClick={() => showAmount(person.id)}
              >
                Show amount
              </Button>
            )}
            {canHelp && (
              <>
                <Button
                  full
                  icon="hand"
                  disabled={event.phase === "DONE"}
                  onClick={() => {
                    close();
                    actAs(person.id);
                  }}
                >
                  Act for them
                </Button>
                <p className="text-[14px] text-muted">
                  Claim items or record payments for {person.displayName}
                </p>
                {event.phase !== "DONE" && (
                  <Button
                    full
                    variant="secondary"
                    icon="key"
                    onClick={async () => {
                      if (
                        !confirm(
                          `Give ${person.displayName} their own access? You’ll get a key for them to open on their own phone, and after that only they can make their choices`,
                        )
                      )
                        return;
                      const requestGeneration = navigationGeneration.current;
                      const r = await act(() =>
                        api.post<{ recoveryKey: string }>(
                          `/api/events/${event.id}/members/${person.id}/access-key`,
                        ),
                      );
                      if (
                        r &&
                        requestGeneration === navigationGeneration.current
                      ) {
                        setGuestKey(r.recoveryKey);
                        navigate("guest-key");
                      }
                    }}
                  >
                    They got a phone? Give them access
                  </Button>
                )}
              </>
            )}
            {(canAdmin || canReissue) && (
              <div className="space-y-3 border-t border-line pt-4">
                <p className="text-[13px] font-semibold text-muted">
                  Organizer options
                </p>
                {canAdmin && (
                  <Button
                    full
                    variant="secondary"
                    icon="shield"
                    onClick={() =>
                      act(
                        () =>
                          api.post(
                            `/api/events/${event.id}/members/${person.id}/admin`,
                            { isAdmin: !person.isAdmin },
                          ),
                        person.isAdmin
                          ? `${person.displayName} is no longer an admin`
                          : `${person.displayName} can now help with people without a phone`,
                      )
                    }
                  >
                    {person.isAdmin ? "Remove admin" : "Make admin"}
                  </Button>
                )}
                {canReissue && (
                  <Button
                    full
                    variant="secondary"
                    icon="key"
                    aria-label={`Reissue access for ${person.displayName}`}
                    onClick={() => {
                      setIdentityConfirmed(false);
                      navigate("reissue");
                    }}
                  >
                    Lost their key? Reissue access
                  </Button>
                )}
              </div>
            )}
            {canRemove && (
              <div className="border-t border-line pt-4">
                <Button
                  full
                  variant="danger"
                  icon="trash"
                  aria-label={`Remove ${person.displayName}`}
                  onClick={async () => {
                    if (
                      !confirm(
                        `Remove ${person.displayName}? Use this for duplicates or people added by mistake`,
                      )
                    )
                      return;
                    if (
                      await act(
                        () =>
                          api.del(
                            `/api/events/${event.id}/members/${person.id}`,
                          ),
                        "Removed",
                      )
                    )
                      close();
                  }}
                >
                  Remove from event
                </Button>
              </div>
            )}
            {canDeactivate && (
              <div className="space-y-2 border-t border-line pt-4">
                <Button
                  full
                  variant="danger"
                  icon="lock"
                  aria-label={`Deactivate ${person.displayName}`}
                  aria-haspopup="dialog"
                  onClick={() => {
                    setUnderstood(false);
                    navigate("deactivate");
                  }}
                >
                  Deactivate
                </Button>
                <p className="text-[14px] text-muted">
                  Ends their access to this event and keeps their money on the bill
                </p>
              </div>
            )}
          </div>
        )}
        {panel === "deactivate" && person && (
          canDeactivate && person.deactivationBlockers ? (
            <div className="space-y-4">
              <Notice tone="pay" title={`${person.displayName} loses access to this event`}>
                <ul className="list-disc space-y-1 pl-4">
                  <li>
                    {person.isGuest
                      ? "Nobody can act for them or give them a key anymore"
                      : "Their phone and recovery key stop opening this event"}
                  </li>
                  <li>Their receipts, items and payments stay, and deactivating doesn’t change any amount</li>
                  <li>Receipts they paid for or claimed from can’t be edited or deleted after this</li>
                  <li>Money they still owe or are owed stays on the bill, and once it’s sorted out outside Hatian the organizer marks it settled</li>
                  <li>This can’t be undone</li>
                </ul>
              </Notice>
              {person.deactivationBlockers.length > 0 ? (
                <>
                  <Blockers
                    items={person.deactivationBlockers}
                    title={`Before you can deactivate ${person.displayName}`}
                  />
                  <p className="text-[14px] text-muted">
                    Come back once these are done, since deactivating never changes anyone’s amounts
                  </p>
                </>
              ) : (
                <>
                  <label className="flex min-h-12 items-center gap-3 text-[15px]">
                    <input
                      type="checkbox"
                      className="size-5 shrink-0"
                      checked={understood}
                      onChange={(e) => setUnderstood(e.target.checked)}
                    />
                    I understand this can’t be undone
                  </label>
                  <Button
                    full
                    variant="danger"
                    icon="lock"
                    busyLabel="Deactivating…"
                    disabled={!understood}
                    onClick={async () => {
                      const requestGeneration = navigationGeneration.current;
                      const done = await act(
                        () =>
                          api.post<{ phase: string }>(
                            `/api/events/${event.id}/members/${person.id}/deactivate`,
                            { confirmed: true },
                          ),
                        `${person.displayName} was deactivated`,
                      );
                      if (done && requestGeneration === navigationGeneration.current) {
                        setUnderstood(false);
                        navigate("person");
                      }
                    }}
                  >
                    Deactivate {person.displayName}
                  </Button>
                </>
              )}
            </div>
          ) : (
            <Notice tone="warn">
              {person.active
                ? `You can’t deactivate ${person.displayName} right now`
                : `${person.displayName} was deactivated`}
            </Notice>
          )
        )}
        {panel === "add" && (
          canAdd ? <AddGuest onAdded={close} /> : <Notice tone="warn">You can’t add anyone right now</Notice>
        )}
        {panel === "profile" && (
          <div className="space-y-4">
            <Card className="space-y-3">
              {editing ? (
                <form
                  className="space-y-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (
                      await act(
                        () =>
                          api.patch(`/api/events/${event.id}/me`, {
                            displayName,
                          }),
                        "Name updated",
                      )
                    )
                      setEditing(false);
                  }}
                >
                  <Field label="Display name">
                    {(p) => (
                      <input
                        {...p}
                        className="field"
                        maxLength={40}
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        required
                      />
                    )}
                  </Field>
                  <div className="flex gap-2">
                    <Button type="submit">Save</Button>
                    <Button
                      variant="secondary"
                      onClick={() => setEditing(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="min-w-0 break-words">
                    Shown as <b>{me.displayName}</b>
                  </p>
                  {event.phase !== "DONE" && (
                    <Button
                      variant="secondary"
                      icon="edit"
                      onClick={() => setEditing(true)}
                    >
                      Rename
                    </Button>
                  )}
                </div>
              )}
              <Button
                full
                variant="tonal"
                icon="eye"
                onClick={() => showAmount(me.memberId)}
              >
                Show my amount in big text
              </Button>
            </Card>
            {!acting && (
              <Card className="space-y-3">
                <h3 className="font-semibold">Keep your access safe</h3>
                <p className="text-[14px] text-muted">
                  Your recovery key brings back the same you on another phone, so if
                  you lost it, make a replacement here and save it privately
                </p>
                <Button
                  full
                  variant="secondary"
                  icon="key"
                  onClick={async () => {
                    if (
                      !confirm(
                        "Make a new recovery key? Your old key stops working",
                      )
                    )
                      return;
                    const requestGeneration = navigationGeneration.current;
                    const r = await act(() =>
                      api.post<{ recoveryKey: string }>(
                        `/api/events/${event.id}/recovery-key`,
                      ),
                    );
                    if (
                      r &&
                      requestGeneration === navigationGeneration.current
                    ) {
                      setNewKey(r.recoveryKey);
                      navigate("new-key");
                    }
                  }}
                >
                  New recovery key
                </Button>
              </Card>
            )}
          </div>
        )}
        {panel === "exports" && !acting && (
          <div className="space-y-4">
            <p className="text-[15px] text-muted">
              Download the group’s receipts, split and manual payment history before
              this event is deleted (no images or recovery keys)
            </p>
            <Card className="divide-y divide-line p-0">
              <a
                href={`/api/events/${event.id}/export?format=csv`}
                className="flex min-h-18 items-center gap-3 px-4 py-3"
              >
                <Icon name="download" className="shrink-0 text-violet" />
                <span className="min-w-0">
                  <span className="block font-semibold">Spreadsheet (CSV)</span>
                  <span className="block text-[14px] text-muted">
                    Open in Excel or Google Sheets
                  </span>
                </span>
              </a>
              <a
                href={`/api/events/${event.id}/export?format=json`}
                className="flex min-h-18 items-center gap-3 px-4 py-3"
              >
                <Icon name="download" className="shrink-0 text-violet" />
                <span className="min-w-0">
                  <span className="block font-semibold">
                    Full record (JSON)
                  </span>
                  <span className="block text-[14px] text-muted">
                    Detailed data for safekeeping
                  </span>
                </span>
              </a>
            </Card>
            <Notice tone="info">
              Hatian’s manual record is not a bank statement, and every event is
              deleted {event.retentionDays} days after creation
            </Notice>
          </div>
        )}
        {panel === "settings" &&
          me.isOwner &&
          !acting &&
          event.phase !== "DONE" && (
            <div className="space-y-5">
              <SettleCurrencyCard hasReports={hasReports} />
              <Card className="space-y-3">
                <h3 className="font-semibold">
                  {event.cancelled ? "Reopen event" : "Cancel event"}
                </h3>
                <p className="text-[14px] text-muted">
                  Cancelling never forgives money, so costs or debts stay visible
                  and payments can still be confirmed
                </p>
                <Button
                  full
                  variant="secondary"
                  onClick={() =>
                    act(
                      () =>
                        api.post(`/api/events/${event.id}/cancel`, {
                          cancelled: !event.cancelled,
                        }),
                      event.cancelled ? "Event reopened" : "Event cancelled",
                    )
                  }
                >
                  {event.cancelled ? "Un-cancel event" : "Cancel event"}
                </Button>
              </Card>
              <Card className="space-y-3">
                <h3 className="font-semibold">Delete permanently</h3>
                <p className="text-[14px] text-muted">
                  Removes the event for everyone, including receipts and photos, so
                  download a copy first
                </p>
                {hasReports ? (
                  <Notice tone="warn">
                    A payment was reported, so this event’s history must be
                    kept (download its record instead)
                  </Notice>
                ) : (
                  <Button
                    full
                    variant="danger"
                    icon="trash"
                    onClick={() => navigate("delete")}
                  >
                    Delete event
                  </Button>
                )}
              </Card>
            </div>
          )}
        {panel === "help" && (
          <div className="space-y-5">
            <Card className="space-y-3">
              <h3 className="font-semibold">New to Hatian?</h3>
              <p className="text-[14px] text-muted">
                A one-minute walkthrough, from joining to settling
              </p>
              <Button
                full
                variant="secondary"
                icon="help"
                onClick={() => {
                  close();
                  tutorial.open();
                }}
              >
                Tutorial: how to use Hatian
              </Button>
            </Card>
            <Card className="space-y-3 text-[15px]">
              <h3 className="font-semibold">Access & recovery</h3>
              <p>
                This browser is you, and your personal recovery key moves the same
                membership to another phone without changing your receipts or
                payments
              </p>
              <p>
                Lost the key too? Ask the organizer in person for a replacement
                key, which expires in 15 minutes and grants access to your
                membership, including payment confirmations
              </p>
              <p className="text-muted">
                Keep keys private and never post one in the group chat
              </p>
            </Card>
            <Card className="py-1 text-[15px]">
              <Disclosure summary="How identity works here" icon="users">
                <ul className="list-disc space-y-2 pl-5">
                  <li>
                    A forwarded join code lets anyone join until the roster locks
                  </li>
                  <li>
                    The organizer checks names and removes duplicates first, since
                    names can repeat
                  </li>
                  <li>
                    A different browser joins as a new person unless you use your
                    recovery key
                  </li>
                  <li>
                    The organizer or an admin can help people explicitly added
                    without a phone, and the history records who helped
                  </li>
                  <li>
                    People with their own phone make their own choices
                  </li>
                  <li>
                    Payments happen outside Hatian, and only the recipient confirms
                    receiving money
                  </li>
                  <li>
                    Claiming is your agreement: the bill freezes once the
                    organizer says everyone’s here and everyone is done, so check
                    your claims before marking entry complete
                  </li>
                  <li>
                    Corrections keep confirmed money and prior statements: resolve
                    pending reports and disputes first, then the organizer freezes
                    the corrected bill
                  </li>
                </ul>
              </Disclosure>
            </Card>
            <Card className="py-1 text-[15px]">
              <Disclosure summary="Your data & privacy" icon="shield">
                <p>
                  Group members can see the shared financial statement, while receipts
                  and QR images stay private to authorized members
                </p>
                <p>
                  Hatian does not collect bank passwords or contacts
                </p>
                <p>
                  Every event is deleted {event.retentionDays} days after
                  creation, even if unfinished, so download its record before then
                </p>
                <p>
                  Deleting a record does not cancel real-world debt
                </p>
              </Disclosure>
            </Card>
          </div>
        )}
        {panel === "activity" && <Activity key={`${event.id}:${me.memberId}`} />}
        {panel === "guest-key" && guestKey && person && (
          <div className="space-y-4">
            <Notice tone="info" title={`On ${person.displayName}’s phone`}>
              Open Hatian, tap <b>I have a recovery key</b>, and paste this
              key, and from then on {person.displayName} makes their own choices
              with the same items and payments
            </Notice>
            <CredentialReveal
              recoveryKey={guestKey}
              onDone={back}
              doneLabel="Done"
            />
          </div>
        )}
        {panel === "reissue" && canReissue && person && (
          <div className="space-y-4">
            <Notice tone="pay" title="Check who you are giving access to">
              Only do this with {person.displayName} present, since anyone with
              this key can use their membership, including confirming payments
              (their receipts, items and payment history stay the same)
            </Notice>
            <p className="text-[14px] text-muted">
              The new key expires in 15 minutes and replaces their old recovery
              key, so their old phone loses access once it’s used (add Hatian to
              their Home Screen first, then enter the key there)
            </p>
            <label className="flex min-h-12 items-center gap-3 text-[15px]">
              <input
                type="checkbox"
                className="size-5 shrink-0"
                checked={identityConfirmed}
                onChange={(e) => setIdentityConfirmed(e.target.checked)}
              />
              I have checked that this is {person.displayName} in person
            </label>
            <Button
              full
              icon="key"
              disabled={!identityConfirmed}
              onClick={async () => {
                const requestGeneration = navigationGeneration.current;
                const r = await act(() =>
                  api.post<{ recoveryKey: string; expiresAt: string }>(
                    `/api/events/${event.id}/members/${person.id}/recovery-key`,
                    { identityConfirmed: true },
                  ),
                );
                if (r && requestGeneration === navigationGeneration.current) {
                  setReissuedKey({
                    key: r.recoveryKey,
                    expiresAt: r.expiresAt,
                  });
                  navigate("replacement");
                }
              }}
            >
              Make replacement key
            </Button>
          </div>
        )}
        {panel === "replacement" && reissuedKey && person && (
          <div className="space-y-4">
            <Notice tone="info" title={`On ${person.displayName}’s phone`}>
              Open Hatian from the Home Screen, tap{" "}
              <b>I have a recovery key</b>, and paste this key before{" "}
              {new Date(reissuedKey.expiresAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
              , and they’ll then get their own new recovery key to save
            </Notice>
            <p
              className="rounded-xl border border-dashed border-line bg-surface-2 p-3 font-mono text-[14px] break-all select-all"
              data-testid="replacement-key"
            >
              {reissuedKey.key}
            </p>
            <CopyButton text={reissuedKey.key} label="Copy replacement key" />
            <Notice tone="warn">
              Give this key privately to {person.displayName}, since it grants
              their access, and don’t post it in the group chat or keep a copy
            </Notice>
            <Button full onClick={back}>
              Done
            </Button>
          </div>
        )}
        {panel === "new-key" && newKey && !acting && (
          <CredentialReveal
            recoveryKey={newKey}
            onDone={back}
            doneLabel="Done"
          />
        )}
        {panel === "delete" &&
          me.isOwner &&
          !acting &&
          !hasReports &&
          event.phase !== "DONE" && (
            <div className="space-y-4">
              <Notice
                tone="pay"
                title="This permanently deletes the event for everyone"
              >
                Receipts, claims, photos and history are destroyed, but real-world
                debt isn’t cancelled and exported files or backups may still
                exist
              </Notice>
              <Field label={`Type “${event.title}” to confirm`}>
                {(p) => (
                  <input
                    {...p}
                    className="field"
                    value={confirmTitle}
                    onChange={(e) => setConfirmTitle(e.target.value)}
                  />
                )}
              </Field>
              <Button
                full
                variant="danger"
                disabled={confirmTitle.trim() !== event.title}
                onClick={async () => {
                  if (
                    await act(
                      () =>
                        api.del(`/api/events/${event.id}`, { confirmTitle }),
                      "Event deleted",
                    )
                  )
                    router.replace("/");
                }}
              >
                Delete forever
              </Button>
            </div>
          )}
      </Sheet>
    </div>
  );
}

/** Mounting the sheet is the only thing that requests the log. Closing it cancels even a retry. */
function Activity() {
  const { event, name } = useEvent();
  const [rows, setRows] = useState<EventActivity | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const read = async () => {
      try {
        const { value: next } = await api.getIfChanged<EventActivity>(`/api/events/${event.id}/activity`, { signal, quiet: true });
        if (!signal.aborted) setRows(next);
        return true;
      } catch {
        if (!signal.aborted) setRows("failed");
        return false;
      }
    };
    let stop: (() => void) | undefined;
    void read().then((ok) => {
      if (ok && !signal.aborted && event.phase !== "DONE" && !event.cancelled) {
        stop = startPolling({ run: read, everyMs: 15_000 });
      }
    });
    return () => {
      controller.abort();
      stop?.();
    };
  }, [event.id, event.phase, event.cancelled, attempt]);

  if (rows === null) return <p role="status" className="text-muted">Loading activity…</p>;
  if (rows === "failed") return (
    <div className="space-y-3">
      <p role="alert">Couldn’t load activity</p>
      <Button onClick={() => { setRows(null); setAttempt((n) => n + 1); }}>Try again</Button>
    </div>
  );
  return (
    <div className="space-y-3">
      <p className="text-[14px] text-muted">Recent changes, newest first</p>
      <Card className="p-0">
        <ul className="divide-y divide-line text-[14px]">
          {rows.map((a) => (
            <li key={a.id} className="flex items-start gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 break-words">
                <b>{a.actorMemberId ? name(a.actorMemberId) : "Hatian"}</b>{" "}
                {AUDIT_TEXT[a.type] ?? a.type}
                {a.forMemberId && <span> for {name(a.forMemberId)}</span>}
                {a.onBehalfOf && <span> for {name(a.onBehalfOf)}</span>}
              </span>
              <span className="shrink-0 text-[12px] text-muted">{timeAgo(a.createdAt)}</span>
            </li>
          ))}
        </ul>
        {!rows.length && <p className="p-4 text-muted">No changes yet</p>}
      </Card>
    </div>
  );
}

/** A settings row that opens its details in a sheet. */
function PeopleRow({
  icon,
  title,
  onClick,
}: {
  icon: IconName;
  title: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      aria-haspopup="dialog"
      onClick={onClick}
      className="flex min-h-14 w-full items-center gap-3 rounded-xl px-4 py-2 text-left active:bg-surface-2"
    >
      <Icon name={icon} className="shrink-0 text-violet" />
      <span className="min-w-0 flex-1 font-semibold">{title}</span>
      <Icon name="chevron" size={18} className="shrink-0 text-muted" />
    </button>
  );
}

function AddGuest({ onAdded }: { onAdded: () => void }) {
  const { event, view } = useEvent();
  const act = useAction();
  const [name, setName] = useState("");
  const full = view.members.filter((m) => m.active).length >= 20;
  return (
    <div className="space-y-4">
      <p className="text-[15px] text-muted">
        For a kid, a grandparent, or anyone without a phone, so you can claim
        items and record payments for them
      </p>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          if (
            await act(
              () =>
                api.post(`/api/events/${event.id}/guests`, {
                  displayName: name.trim(),
                }),
              `${name.trim()} added`,
            )
          )
            onAdded();
        }}
      >
        <Field label="Name of person without a phone">
          {(p) => (
            <input
              {...p}
              className="field"
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Grandma Rose"
              disabled={full}
              required
            />
          )}
        </Field>
        {full && <Notice tone="warn">This event already has 20 people</Notice>}
        <Button full type="submit" icon="plus" disabled={full || !name.trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}

/**
 * Settle-up currency (D58/D59): what every share, balance and transfer is in.
 * Receipts keep their own currency and numbers; changing this only changes
 * what they convert to. Only during Add & claim (a correction returns there)
 * and only before anyone reports a payment.
 */
function SettleCurrencyCard({ hasReports }: { hasReports: boolean }) {
  const { view, event } = useEvent();
  const act = useAction();
  const [code, setCode] = useState(event.currency);
  const [busy, setBusy] = useState(false);
  const canChange = event.phase === "COLLECTING" && !event.cancelled && !hasReports;
  const codes = [...new Set([event.currency, ...view.fx.used, ...CURRENCY_CODES])];
  return (
    <Card className="space-y-3" data-testid="settle-currency">
      <h3 className="font-semibold">Settle-up currency</h3>
      <p className="text-[14px] text-muted">
        Everyone’s share and every transfer is in {currencyInfo(event.currency).name} ({event.currency}), and receipts in other currencies are converted at the ECB rate of the day they were bought
      </p>
      {canChange ? (
        <>
          <label className="block text-[14px] font-semibold text-muted">
            Settle up in
            <select aria-label="Settle-up currency" className="field mt-1" value={code} onChange={(e) => setCode(e.target.value)}>
              {codes.map((c) => (
                <option key={c} value={c}>
                  {c} · {currencyInfo(c).name}
                </option>
              ))}
            </select>
          </label>
          <Button
            full
            variant="secondary"
            busy={busy}
            busyLabel="Saving…"
            disabled={code === event.currency}
            onClick={async () => {
              setBusy(true);
              await act(() => api.post(`/api/events/${event.id}/currency`, { currency: code, expectedFinancialVersion: event.financialVersion }), `Totals are now in ${code}`);
              setBusy(false);
            }}
          >
            Settle up in {code}
          </Button>
          <p className="text-[13px] text-muted">Receipts keep the numbers people typed, and only the currency everyone settles in changes</p>
        </>
      ) : (
        <Notice tone="info">
          {hasReports
            ? "Payments were already reported in this currency, so it can’t change"
            : event.phase === "COLLECTING"
              ? "Reopen the event to change it"
              : "The bill is frozen, so use “Something wrong with the bill?” on Home before changing its currency (only before anyone reports a payment)"}
        </Notice>
      )}
    </Card>
  );
}
