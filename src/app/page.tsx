"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/ui/api";
import { Brand, PageShell } from "@/ui/components/Shell";
import { Badge, Notice, SectionTitle } from "@/ui/components/ui";
import { Icon } from "@/ui/components/Icon";
import { InstallPrompt } from "@/ui/pwa/InstallPrompt";
import { HomeDashboard } from "@/ui/home/HomeDashboard";
import { TutorialButton } from "@/ui/tutorial/TutorialProvider";
import { AppearancePicker } from "@/ui/theme/Appearance";
import { timeAgo } from "@/ui/format";
import { PHASE_LABEL, type Phase } from "@/domain/event/PhaseMachine";
import { isInstalledApp } from "@/ui/recovery";
import type { HomeSummary } from "@/server/readmodels/HomeSummary";

type MyEvent = { eventId: string; title: string; phase: Phase; cancelled: boolean; isOwner: boolean; displayName: string; currency?: string; updatedAt: string };

/**
 * Returning people see their balances, actions and events. New visitors can
 * draft a quick split, start a manual split, join or recover an event.
 */
export default function Home() {
  const [events, setEvents] = useState<MyEvent[] | null>(null);
  const [installed, setInstalled] = useState(false);
  const [summary, setSummary] = useState<HomeSummary | null>(null);
  const [summaryError, setSummaryError] = useState(false);
  const [retrySummary, setRetrySummary] = useState(0);
  // A failed load must not look like "no events" (people thought their splits were gone on weak data).
  const [eventsError, setEventsError] = useState(false);
  const [retryEvents, setRetryEvents] = useState(0);
  useEffect(() => {
    api.get<{ events: MyEvent[] }>("/api/me").then((r) => { setEvents(r.events); setEventsError(false); }).catch(() => { setEvents((e) => e ?? []); setEventsError(true); });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only value read after hydration
    setInstalled(isInstalledApp());
  }, [retryEvents]);
  const returning = Boolean(events?.length);
  const showDashboard = returning && summary !== null && (summary.balances.length > 0 || summary.actions.length > 0);
  // The dashboard's own violet button is then this screen's main action.
  const featured = showDashboard && summary!.balances.length > 0 && summary!.actions.some((a) => a.currency === summary!.balances[0].currency);
  useEffect(() => {
    if (!returning) return;
    let current = true;
    let request = 0;
    async function loadSummary() {
      const id = ++request;
      try {
        const next = await api.get<HomeSummary>("/api/me/summary");
        if (!current || id !== request) return;
        setSummary(next);
        setSummaryError(false);
      } catch {
        if (!current || id !== request) return;
        setSummary(null);
        setSummaryError(true);
      }
    }
    const onVisible = () => { if (!document.hidden) void loadSummary(); };
    void loadSummary();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [returning, retrySummary]);

  return (
    <PageShell>
      <div className="flex items-start justify-between pt-8 pb-2">
        <Brand />
        <TutorialButton variant="icon" />
      </div>

      {showDashboard && <HomeDashboard summary={summary!} />}
      {eventsError && !returning && (
        <Notice tone="info">
          Couldn’t load your events on this phone
          <button type="button" className="ml-2 inline-flex min-h-11 items-center font-semibold text-violet underline" onClick={() => setRetryEvents((n) => n + 1)}>Try again</button>
        </Notice>
      )}
      {returning && summaryError && (
        <Notice tone="info">
          Couldn’t load your balances and actions
          <button type="button" className="ml-2 inline-flex min-h-11 items-center font-semibold text-violet underline" onClick={() => setRetrySummary((n) => n + 1)}>Try again</button>
        </Notice>
      )}

      {/* One primary action per screen: when Home already leads with your next step, starting a new split steps back to a card. */}
      <Link
        href="/quick-split"
        className={
          featured
            ? "card mt-4 mb-6 flex min-h-14 items-center gap-3 px-5 py-3 text-[17px] font-semibold active:bg-surface-2"
            : "mt-4 mb-6 flex min-h-14 items-center gap-3 rounded-2xl bg-violet px-5 py-3 text-[17px] font-semibold text-violet-ink shadow-sm active:opacity-90"
        }
      >
        <Icon name="plus" className={`shrink-0 ${featured ? "text-violet" : ""}`} />
        <span>Split one expense<span className={`block text-sm font-normal ${featured ? "text-muted" : ""}`}>Share one total among friends</span></span>
      </Link>

      {!returning && (
        <Link href="/quick-split?demo=1" className="-mt-4 mb-2 flex min-h-11 items-center px-1 text-sm font-semibold text-violet underline underline-offset-2">Try a sample split</Link>
      )}

      {returning && (
        <>
          <SectionTitle>Your events on this phone</SectionTitle>
          <ul className="card divide-y divide-line overflow-hidden p-0">
            {events!.map((e) => (
              <li key={e.eventId}>
                <Link href={`/e/${e.eventId}`} className="flex min-h-16 items-center gap-3 px-4 py-3 active:bg-surface-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{e.title}</p>
                    <p className="text-[14px] text-muted">
                      as {e.displayName}
                      {e.isOwner ? " · organizer" : ""}
                      {e.currency && e.currency !== "PHP" ? ` · ${e.currency}` : ""} · {timeAgo(e.updatedAt)}
                    </p>
                  </div>
                  {e.cancelled ? <Badge tone="warn">Cancelled</Badge> : <Badge tone={e.phase === "DONE" ? "receive" : "violet"}>{PHASE_LABEL[e.phase]}</Badge>}
                  <Icon name="chevron" className="text-muted" size={18} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="mt-6 grid gap-3">
        <Link href="/new" className="card flex min-h-14 items-center gap-3 px-5 text-[17px] font-semibold active:bg-surface-2">
          <Icon name="receipt" className="shrink-0 text-violet" />
          <span>Split an itemized receipt<span className="block text-sm font-normal text-muted">Let everyone claim what they had</span></span>
        </Link>
        <Link href="/join" className="card flex min-h-14 items-center gap-3 px-5 text-[17px] font-semibold active:bg-surface-2">
          <Icon name="users" className="shrink-0 text-violet" />
          <span>Join with a code<span className="block text-sm font-normal text-muted">Open a split someone shared</span></span>
        </Link>
        <Link href="/recover" className="flex min-h-12 items-center gap-3 rounded-2xl px-5 text-[16px] font-semibold active:bg-surface-2">
          <Icon name="key" className="text-coral" />
          <span className="flex-1">I have a recovery key</span>
          <Icon name="chevron" size={18} className="text-muted" />
        </Link>
      </div>

      {installed && events !== null && events.length === 0 && (
        <div className="mt-3">
          <Notice tone="info" title="Missing an event you joined in the browser?">
            Tap <b>I have a recovery key</b> and paste the key you saved
          </Notice>
        </div>
      )}

      {/* Newcomers see the steps; people who already have events can open them. Remounts when that changes. */}
      <details key={returning ? "returning" : "new"} className="group mt-6" open={!returning}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 [&::-webkit-details-marker]:hidden">
          <h2 className="flex-1 text-[13px] font-bold tracking-wide text-muted uppercase">How it works</h2>
          <Icon name="chevron" size={18} className="text-muted transition-transform group-open:rotate-90" />
        </summary>
        <div className="card mt-1 space-y-4 p-4">
          <ol className="space-y-3 text-[15px]">
            {[
              ["receipt", "Add & claim", "Whoever paid adds the receipt, then everyone ticks what they had"],
              ["wallet", "Pay", "Pay by cash or QR, and the receiver confirms it arrived"],
              ["check", "Done", "When everyone has paid, the split closes"],
            ].map(([icon, title, text], i) => (
              <li key={title} className="flex gap-3">
                <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-violet-soft text-violet">
                  <Icon name={icon as "receipt"} size={18} />
                </span>
                <p>
                  <b>
                    {i + 1}. {title}
                  </b>{" "}
                  <span className="text-muted">{text}</span>
                </p>
              </li>
            ))}
          </ol>
          <TutorialButton variant="inline" />
        </div>
      </details>

      <div className="mt-6">
        <InstallPrompt quiet existingEvents={returning} />
      </div>

      {/* Match my phone, Light or Dark (D75): a setting for this phone, so it sits at the bottom, out of the way of splitting. */}
      <AppearancePicker className="mt-6" />

      <p className="mt-6 text-center text-[13px] text-muted">Money moves outside the app, with no bank logins or payment processing</p>
    </PageShell>
  );
}
