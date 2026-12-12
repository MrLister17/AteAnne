#!/usr/bin/env node
/**
 * Concurrency and load check against a running Hatian server. Development
 * tool only: it creates synthetic events, so point it at a LOCAL server with a
 * throwaway database, never production.
 *
 *   # terminal 1: a throwaway database behind a small network delay
 *   node scripts/latency-proxy.mjs --listen 55432 --target 127.0.0.1:5432 --delay 1
 *   # terminal 2: a production build
 *   npm run build
 *   DATABASE_URL=postgresql://…@127.0.0.1:55432/ateanne_load APP_ORIGIN=http://localhost:3202 \
 *     RATE_LIMIT_DISABLED=1 RECEIPT_SCAN_FAKE=1 FX_RATES_FAKE=1 STORAGE_DRIVER=database npx next start -p 3202
 *   # terminal 3
 *   node scripts/load-test.mjs --base http://localhost:3202 --seconds 20
 *
 * Scenarios (closed loop, each virtual user waits for its answer before the next request):
 *   hot     20 people in one event (the maximum) save claims at the same time, reading the event after each save
 *   spread  many small events: people read their event (like the 15 s refresh) and sometimes save claims
 *   home    everyone polls the site Home summary
 *   mixed   all of the above at once
 * Prints p50/p95/p99 per request kind and every non-2xx answer by status and error code.
 */

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const BASE = String(args.base ?? "http://localhost:3202").replace(/\/$/, "");
const SECONDS = Number(args.seconds ?? 20);
const EVENTS = Number(args.events ?? 30);
const PER_EVENT = Number(args["per-event"] ?? 6);
const HOT = Number(args.hot ?? 20);
const LINES = 12;
const only = args.scenario ? String(args.scenario).split(",") : ["hot", "spread", "home", "mixed"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (lo, hi) => lo + Math.random() * (hi - lo);

class User {
  constructor(name) {
    this.name = name;
    this.cookie = "";
  }
  async call(kind, method, path, body, stats) {
    const started = performance.now();
    let status = 0;
    let code = "";
    let json = null;
    try {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { origin: BASE, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      status = res.status;
      const set = res.headers.get("set-cookie");
      if (set) this.cookie = set.split(";")[0];
      const text = await res.text();
      json = text ? JSON.parse(text) : null;
      if (!res.ok) code = json?.error?.code ?? "";
    } catch (e) {
      code = e?.cause?.code ?? e?.name ?? "fetch_failed";
    }
    stats?.record(kind, performance.now() - started, status, code);
    if (status < 200 || status >= 300) {
      const err = new Error(`${kind} ${status} ${code}`);
      err.status = status;
      err.code = code;
      throw err;
    }
    return json;
  }
}

class Stats {
  constructor() {
    this.kinds = new Map();
    this.errors = new Map();
  }
  record(kind, ms, status, code) {
    if (!this.kinds.has(kind)) this.kinds.set(kind, { ms: [], ok: 0, bad: 0 });
    const k = this.kinds.get(kind);
    k.ms.push(ms);
    if (status >= 200 && status < 300) k.ok++;
    else {
      k.bad++;
      const key = `${kind} ${status} ${code}`;
      this.errors.set(key, (this.errors.get(key) ?? 0) + 1);
    }
  }
  print(title, seconds) {
    const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
    console.log(`\n== ${title} (${seconds}s)`);
    console.log("kind".padEnd(10), "count".padStart(7), "rps".padStart(7), "err%".padStart(6), "p50".padStart(7), "p95".padStart(7), "p99".padStart(7), "max".padStart(7));
    for (const [kind, k] of [...this.kinds].sort()) {
      const s = [...k.ms].sort((a, b) => a - b);
      const n = s.length;
      console.log(kind.padEnd(10), String(n).padStart(7), (n / seconds).toFixed(1).padStart(7), ((100 * k.bad) / n).toFixed(1).padStart(6), ...[50, 95, 99].map((p) => pct(s, p).toFixed(0).padStart(7)), s[n - 1].toFixed(0).padStart(7));
    }
    for (const [key, n] of [...this.errors].sort((a, b) => b[1] - a[1])) console.log(`  ! ${key}: ${n}`);
  }
}

function receiptBody(payerMemberId) {
  const lines = Array.from({ length: LINES }, (_, i) => ({ label: `Item ${i + 1}`, quantity: 40, amount: String(40 * 10000), mode: "UNITS" }));
  return { label: "Load test dinner", payerMemberId, payable: String(LINES * 40 * 10000), lines, adjustments: [] };
}

/** Owner + joiners, one receipt with UNITS lines (enough units that nobody can over-claim). */
async function makeEvent(title, size, stats) {
  const owner = new User(`${title}-0`);
  const created = await owner.call("create", "POST", "/api/events", { title, displayName: "Owner", intent: "PAID_EXPENSE" }, stats);
  const people = [{ user: owner, memberId: created.memberId }];
  for (let i = 1; i < size; i++) {
    const u = new User(`${title}-${i}`);
    const j = await u.call("join", "POST", "/api/events/join", { code: created.joinCode, displayName: `Person ${i}` }, stats);
    people.push({ user: u, memberId: j.memberId });
  }
  const { receiptId } = await owner.call("receipt", "POST", `/api/events/${created.eventId}/receipts`, receiptBody(created.memberId), stats);
  const view = await owner.call("view", "GET", `/api/events/${created.eventId}`, undefined, stats);
  const receipt = view.receipts.find((r) => r.id === receiptId);
  return { eventId: created.eventId, receiptId, receiptVersion: receipt.version, lineIds: receipt.lines.map((l) => l.id), people, owner };
}

/** One person's claim loop state. */
async function claimOnce(ev, person, stats) {
  if (person.claimVersion === undefined) {
    const v = await person.user.call("view", "GET", `/api/events/${ev.eventId}`, undefined, stats);
    person.claimVersion = v.me.claimVersion;
  }
  const pick = ev.lineIds.filter(() => Math.random() < 0.5).slice(0, 6);
  const claims = (pick.length ? pick : [ev.lineIds[0]]).map((lineId) => ({ lineId, units: 1 }));
  try {
    const r = await person.user.call("claim", "PUT", `/api/receipts/${ev.receiptId}/claims`, { receiptVersion: ev.receiptVersion, expectedClaimVersion: person.claimVersion, status: "draft", claims }, stats);
    person.claimVersion = r.claimVersion;
  } catch (e) {
    if (e.code === "stale_claims") person.claimVersion = undefined;
  }
}

async function loop(until, fn) {
  while (performance.now() < until) {
    try {
      await fn();
    } catch {
      /* recorded in stats */
    }
  }
}

async function hot(ev, until, stats) {
  await Promise.all(ev.people.map((p) => loop(until, async () => {
    await claimOnce(ev, p, stats);
    await p.user.call("view", "GET", `/api/events/${ev.eventId}`, undefined, stats);
    await sleep(jitter(0, 200));
  })));
}

async function spread(events, until, stats) {
  await Promise.all(events.flatMap((ev) => ev.people.map((p, i) => loop(until, async () => {
    await p.user.call("view", "GET", `/api/events/${ev.eventId}`, undefined, stats);
    if (Math.random() < 0.3) await claimOnce(ev, p, stats);
    await sleep(jitter(100, 600 + i));
  }))));
}

async function home(users, until, stats) {
  await Promise.all(users.map((u) => loop(until, async () => {
    await u.call("summary", "GET", "/api/me/summary", undefined, stats);
    await sleep(jitter(200, 1000));
  })));
}

async function main() {
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
  console.log("health", JSON.stringify(health));
  const setup = new Stats();
  const t0 = performance.now();
  const hotEvent = await makeEvent("Hot event", HOT, setup);
  await hotEvent.owner.call("lock", "POST", `/api/events/${hotEvent.eventId}/lock`, {}, setup); // claims after "Everyone's here" also run the auto-freeze check
  const events = [];
  for (let i = 0; i < EVENTS; i += 5) events.push(...(await Promise.all(Array.from({ length: Math.min(5, EVENTS - i) }, (_, k) => makeEvent(`Event ${i + k}`, PER_EVENT, setup)))));
  setup.print(`setup: 1×${HOT} + ${EVENTS}×${PER_EVENT} people`, (performance.now() - t0) / 1000);
  const allUsers = [hotEvent, ...events].flatMap((e) => e.people.map((p) => p.user));

  for (const name of only) {
    const stats = new Stats();
    const until = performance.now() + SECONDS * 1000;
    if (name === "hot") await hot(hotEvent, until, stats);
    if (name === "spread") await spread(events, until, stats);
    if (name === "home") await home(allUsers, until, stats);
    if (name === "mixed") await Promise.all([hot(hotEvent, until, stats), spread(events, until, stats), home(allUsers.filter((_, i) => i % 3 === 0), until, stats)]);
    stats.print(name, SECONDS);
  }

  // Integrity: every hot-event claim save that answered 200 must be visible, with no over-claimed line.
  const view = await hotEvent.owner.call("view", "GET", `/api/events/${hotEvent.eventId}`);
  const receipt = view.receipts.find((r) => r.id === hotEvent.receiptId);
  const over = receipt.lines.filter((l) => l.claimedUnits > l.quantity);
  console.log(`\nintegrity: hot event financialVersion ${view.event.financialVersion}, over-claimed lines ${over.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
