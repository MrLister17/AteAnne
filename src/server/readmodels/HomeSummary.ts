import { toWire, type Task, type Wire } from "@/domain/event/NextAction";
import type { EventAggregate } from "../aggregate/EventAggregate";
import { eventActionGates, eventActions } from "./EventActions";

type EventLink = { eventId: string; title: string; currency: string };

export type HomeAction =
  /** `people` names everyone the task mentions, by member ID; `counterparty` is the first of them. */
  | (EventLink & { kind: "task"; task: Wire<Task>; counterparty: string | null; people: Record<string, string> })
  | (EventLink & { kind: "reminder"; amount: string; people: string[] });

export type HomeSummary = {
  balances: { currency: string; incoming: string; outgoing: string; events: number }[];
  actions: HomeAction[];
};

const actionPriority: Record<Task["kind"] | "reminder", number> = {
  confirmCash: 0,
  confirmReceived: 0,
  sortOutCash: 1,
  sortOut: 1,
  confirmPaid: 2,
  recheck: 3,
  claim: 3,
  fixReceipt: 3,
  pay: 4,
  shareDetails: 4,
  markSettled: 4,
  doneAdding: 5,
  everyoneHere: 5,
  freeze: 5,
  reminder: 6,
};

/** Project only amounts and actionable information for the browser's current memberships. */
export function buildHomeSummary(
  events: EventAggregate[],
  actorId: string,
  withPaymentDetails: ReadonlySet<string>,
): HomeSummary {
  const totals = new Map<string, { incoming: bigint; outgoing: bigint; events: number }>();
  const actions: HomeAction[] = [];
  for (const agg of events) {
    const event = agg.record;
    const me = event.members.find((m) => m.actorId === actorId && m.active);
    if (!me || event.cancelled || event.phase === "DONE") continue;
    const link = { eventId: event.id, title: event.title, currency: event.currency };
    const snapshot = agg.activeSnapshot();
    if (event.phase === "SETTLING" && snapshot) {
      const positions = snapshot.shares.map((share) => [share.memberId, share.netCentavos] as const);
      const remaining = agg.remainingNets(positions).get(me.id) ?? 0n;
      if (remaining !== 0n) {
        const balance = totals.get(event.currency) ?? { incoming: 0n, outgoing: 0n, events: 0 };
        if (remaining > 0n) balance.incoming += remaining;
        else balance.outgoing -= remaining;
        balance.events++;
        totals.set(event.currency, balance);
      }
    }

    const paymentDetails = event.members.filter((m) => withPaymentDetails.has(m.id)).map((m) => m.id);
    const next = eventActions(agg, paymentDetails, eventActionGates(agg));
    const paused = event.phase === "SETTLING" && agg.hasCashOutstanding();
    const task = next.tasksFor(me.id)[0];
    if (task && (task.kind !== "pay" || !paused)) {
      const ids = [..."fromId" in task ? [task.fromId] : [], ..."toId" in task ? [task.toId] : [], ..."withId" in task ? [task.withId] : []];
      const people = Object.fromEntries(ids.map((id) => [id, agg.member(id).displayName]));
      const counterparty = ids.length ? people[ids[0]] : null;
      actions.push({ ...link, kind: "task", task: toWire(task), counterparty, people });
    }

    if (event.phase === "SETTLING" && !paused) {
      const waiting = next.group().flatMap((person) => {
        const amount = person.tasks.reduce((sum, item) => item.kind === "pay" && item.toId === me.id ? sum + item.amount : sum, 0n);
        return amount > 0n ? [{ name: agg.member(person.memberId).displayName, amount }] : [];
      });
      if (waiting.length) {
        waiting.sort((a, b) => a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1);
        const amount = waiting.reduce((sum, person) => sum + person.amount, 0n).toString();
        actions.push({ ...link, kind: "reminder", amount, people: waiting.map((person) => person.name) });
      }
    }
  }

  const priority = (action: HomeAction) => actionPriority[action.kind === "task" ? action.task.kind : "reminder"];
  return {
    balances: [...totals].map(([currency, total]) => ({ currency, ...toWire(total) }))
      .sort((a, b) => a.currency === "PHP" ? -1 : b.currency === "PHP" ? 1 : a.currency.localeCompare(b.currency)),
    actions: actions.sort((a, b) => priority(a) - priority(b)),
  };
}
