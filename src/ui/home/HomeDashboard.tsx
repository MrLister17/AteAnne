"use client";

import Link from "next/link";
import { useState } from "react";
import { formatMinorNumber } from "@/domain/money/Currency";
import type { HomeAction, HomeSummary } from "@/server/readmodels/HomeSummary";
import { Card } from "../components/ui";
import { myTaskLine, type TaskView } from "../event/next";

const taskLabels: Record<TaskView["kind"], string> = {
  confirmCash: "Confirm receipt",
  confirmReceived: "Confirm receipt",
  sortOutCash: "Open payment",
  sortOut: "Open payment",
  confirmPaid: "Review receipt",
  recheck: "Review receipt",
  claim: "Claim items",
  fixReceipt: "Review receipt",
  pay: "Settle up",
  shareDetails: "Set payment details",
  markSettled: "Open payment",
  doneAdding: "Open event",
  everyoneHere: "Open event",
  freeze: "Review split",
};

const actionTitle = (action: HomeAction) =>
  action.kind === "reminder"
    ? `Awaiting payment from ${action.people.length === 1 ? action.people[0] : `${action.people.length} people`}`
    : myTaskLine(action.task, (id) => action.people?.[id] ?? action.counterparty ?? "someone", action.currency);

function displayBalance(amount: string, currency: string) {
  const number = formatMinorNumber(BigInt(amount), currency);
  return currency === "PHP" ? `₱${number}` : `${currency} ${number}`;
}

function ActionLink({ action, primary = false }: { action: HomeAction; primary?: boolean }) {
  const reminder = action.kind === "reminder";
  const label = reminder ? "Copy reminder" : taskLabels[action.task.kind];
  return (
    <Link
      href={`/e/${action.eventId}?focus=${reminder ? "reminder" : "attention"}`}
      aria-label={`${label} in ${action.title}`}
      className={primary
        ? "inline-flex min-h-12 w-full items-center justify-center rounded-2xl bg-violet px-4 py-3 text-center font-semibold text-violet-ink"
        : "inline-flex min-h-11 shrink-0 items-center px-1 text-sm font-semibold text-violet underline underline-offset-2"}
    >
      {label}
    </Link>
  );
}

function AttentionRow({ action }: { action: HomeAction }) {
  return (
    <li className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 px-4 py-2">
      <div className="min-w-36 flex-1">
        <p className="wrap-anywhere font-semibold">{actionTitle(action)}</p>
        <p className="wrap-anywhere text-sm text-muted">
          {action.title}{action.kind === "reminder" && ` · ${displayBalance(action.amount, action.currency)}`}
        </p>
      </div>
      <ActionLink action={action} />
    </li>
  );
}

export function HomeDashboard({ summary }: { summary: HomeSummary }) {
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);
  const balance = summary.balances.find((item) => item.currency === selectedCurrency) ?? summary.balances[0];
  const featuredIndex = balance ? summary.actions.findIndex((action) => action.currency === balance.currency) : -1;
  const featured = summary.actions[featuredIndex];
  const queue = summary.actions.filter((_, index) => index !== featuredIndex);
  return (
    <div className="space-y-4">
      {balance && (
        <Card as="div">
          <section aria-labelledby="your-balances" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <h2 id="your-balances" className="text-[13px] font-bold tracking-wide text-muted uppercase">Your balances</h2>
              {summary.balances.length > 1 && (
                <select
                  aria-label="Balance currency"
                  value={balance.currency}
                  onChange={(event) => setSelectedCurrency(event.target.value)}
                  className="field min-h-11 w-auto"
                >
                  {summary.balances.map(({ currency }) => <option key={currency}>{currency}</option>)}
                </select>
              )}
            </div>
            <div className="space-y-2" aria-live="polite">
              {balance.incoming !== "0" && (
                <p>
                  <span className="block text-sm font-semibold text-muted">You’re owed</span>
                  <strong className="tnum block wrap-anywhere text-3xl leading-tight text-receive">{displayBalance(balance.incoming, balance.currency)}</strong>
                </p>
              )}
              {balance.outgoing !== "0" && (
                <p>
                  <span className="block text-sm font-semibold text-muted">You owe</span>
                  <strong className="tnum block wrap-anywhere text-3xl leading-tight">{displayBalance(balance.outgoing, balance.currency)}</strong>
                </p>
              )}
              <p className="text-sm text-muted">Across {balance.events} {balance.events === 1 ? "event" : "events"} in Pay</p>
            </div>
            {featured && (
              <div className="space-y-2">
                <p className="wrap-anywhere text-sm text-muted">{featured.title} · {actionTitle(featured)}</p>
                <ActionLink action={featured} primary />
              </div>
            )}
          </section>
        </Card>
      )}
      {queue.length > 0 && (
        <section aria-labelledby="home-attention">
          <h2 id="home-attention" className="mb-2 px-1 text-[13px] font-bold tracking-wide text-muted uppercase">Needs your attention</h2>
          <ul className="card divide-y divide-line overflow-hidden p-0">
            {queue.slice(0, 3).map((action) => <AttentionRow key={`${action.eventId}-${action.kind}`} action={action} />)}
          </ul>
          {queue.length > 3 && (
            <details className="mt-2">
              <summary className="inline-flex min-h-11 cursor-pointer items-center px-1 font-semibold text-violet">Show {queue.length - 3} more</summary>
              <ul className="card divide-y divide-line overflow-hidden p-0">
                {queue.slice(3).map((action) => <AttentionRow key={`${action.eventId}-${action.kind}`} action={action} />)}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
