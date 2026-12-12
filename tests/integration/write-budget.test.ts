import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as create } from "@/app/api/events/route";
import { GET as view } from "@/app/api/events/[eventId]/route";
import { PATCH as edit } from "@/app/api/events/[eventId]/me/route";
import { SESSION_COOKIE } from "@/server/auth/SessionManager";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { ACT_AS_HEADER, route } from "@/server/http/route";
import { RATE_RULES } from "@/server/security/RateLimiter";
import { eventWith, resetDb } from "./helpers";

const app = container();
const db = app.db;
const rule = RATE_RULES.writesPerActor;
const actors = { key: { startsWith: rule.name + ":" } };

beforeEach(async () => {
  await resetDb(db);
  delete process.env.RATE_LIMIT_DISABLED;
});
afterAll(() => {
  process.env.RATE_LIMIT_DISABLED = "1";
});

function request(path: string, method: string, token?: string, data?: object, guest?: string) {
  const origin = config().APP_ORIGIN;
  const headers = new Headers({ origin, "content-type": "application/json" });
  if (token) headers.set("cookie", `${SESSION_COOKIE}=${token}`);
  if (guest) headers.set(ACT_AS_HEADER, guest);
  return new NextRequest(origin + path, { method, headers, body: JSON.stringify(data) });
}

describe("one write budget per signed-in actor", () => {
  it("charges a new identity once, charges repeated lookups once, and ignores reads", async () => {
    const res = await create(request("/api/events", "POST", undefined, { title: "Picnic", displayName: "Mia" }), { params: Promise.resolve({}) });
    const { eventId } = await res.json();
    expect(res.status).toBe(200);
    const token = res.headers.get("set-cookie")!.split(";")[0].split("=")[1];
    const bucket = await db.rateLimitBucket.findFirstOrThrow({ where: actors });
    expect(bucket.count).toBe(1);
    const actorId = await app.sessions.resolve(token);
    expect(actorId).toBeTruthy();
    expect(bucket.key).not.toContain(actorId!);
    const handler = route(async (ctx) => {
      await Promise.all([ctx.actor(), ctx.caller(), ctx.actorOrCreate()]);
      return { ok: true };
    });
    expect((await handler(request("/api/test", "POST", token), { params: Promise.resolve({}) })).status).toBe(200);
    expect((await view(request(`/api/events/${eventId}`, "GET", token), { params: Promise.resolve({ eventId }) })).status).toBe(200);
    expect((await db.rateLimitBucket.findUniqueOrThrow({ where: { key: bucket.key } })).count).toBe(2);
  });

  it("shares an atomic ceiling across sessions, events and guests without blocking reads or other people", async () => {
    const { eventId, people, owner } = await eventWith(app, ["Bea", "Ray"]);
    const guest = await app.events.addGuest(owner, eventId, { displayName: "Kay" });
    const second = await app.events.create(owner, { title: "Trip", displayName: "Bea" });
    const one = (await app.sessions.issue(owner)).token;
    const two = (await app.sessions.issue(owner)).token;
    const friend = (await app.sessions.issue(people.Ray.actorId)).token;
    const rename = (id: string, token: string, displayName: string, as?: string) =>
      edit(request(`/api/events/${id}/me`, "PATCH", token, { displayName }, as), { params: Promise.resolve({ eventId: id }) });
    expect((await rename(eventId, one, "Bess")).status).toBe(200);
    const bucket = await db.rateLimitBucket.findFirstOrThrow({ where: { ...actors, count: 1 } });
    const where = { key: bucket.key };
    await db.rateLimitBucket.update({ where, data: { count: rule.limit - 1 } });
    const burst = await Promise.all([
      rename(eventId, one, "Sue", guest.memberId),
      rename(second.eventId, two, "Rey"),
      rename(eventId, two, "Dee"),
    ]);
    expect(burst.map((r) => r.status).sort()).toEqual([200, 429, 429]);
    const rejected = burst.find((r) => r.status === 429)!;
    const seconds = Number(rejected.headers.get("retry-after"));
    expect(seconds).toBeGreaterThan(0);
    expect((await rejected.json()).error.retryAfterSeconds).toBe(seconds);
    expect((await rename(eventId, one, "Not allowed", guest.memberId)).status).toBe(429);
    expect((await db.member.findUniqueOrThrow({ where: { id: guest.memberId } })).displayName).not.toBe("Not allowed");
    expect((await view(request(`/api/events/${eventId}`, "GET", one), { params: Promise.resolve({ eventId }) })).status).toBe(200);
    expect((await rename(eventId, friend, "Rai")).status).toBe(200);
    await db.rateLimitBucket.update({ where, data: { windowStart: new Date(Date.now() - rule.windowMs - 1000) } });
    expect((await rename(eventId, two, "Bia")).status).toBe(200);
  });
});
