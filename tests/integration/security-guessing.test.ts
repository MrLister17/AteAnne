/**
 * Security review (2026-12): join codes and recovery keys can't be tried
 * faster than a per-IP attempt limit, even by firing requests in parallel.
 * The failure counters are checked first and counted only after a miss, so
 * parallel requests on separate instances can all pass the check and each
 * get their code looked at (a later 429 hides a miss, but a hit still
 * succeeds). The attempt counters are counted atomically before the code or
 * key is looked at, so once they're used up nothing is evaluated.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomInt } from "node:crypto";
import { NextRequest } from "next/server";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { prisma } from "@/server/db";
import { POST as join } from "@/app/api/events/join/route";
import { POST as recover } from "@/app/api/recover/route";
import { RATE_RULES, type RateRule } from "@/server/security/RateLimiter";
import { resetDb } from "./helpers";

const origin = () => config().APP_ORIGIN;
const randomIp = () => `198.19.${randomInt(256)}.${randomInt(1, 255)}`;
const ipHash = (ip: string) => createHash("sha256").update(`ip:${ip}`).digest("hex").slice(0, 32);

function post(path: string, ip: string, body: unknown) {
  return new NextRequest(`${origin()}${path}`, { method: "POST", headers: { origin: origin(), "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
}

async function exhaust(rule: RateRule, ip: string) {
  await container().db.rateLimitBucket.create({ data: { key: `${rule.name}:${ipHash(ip)}`, windowStart: new Date(), count: rule.limit } });
}

beforeAll(async () => {
  await resetDb(prisma());
  delete process.env.RATE_LIMIT_DISABLED;
});
afterAll(() => {
  process.env.RATE_LIMIT_DISABLED = "1";
});

describe("attempt limits are counted before the code or key is looked at", () => {
  it("once an IP's join attempts are used up, even the right code isn't accepted", async () => {
    const owner = await container().sessions.issueForNewActor();
    const created = await container().events.create(owner.actorId, { title: "Dinner", displayName: "Mark" });
    const ip = randomIp();
    await exhaust(RATE_RULES.joinAttemptsPerIp, ip);
    const res = await join(post("/api/events/join", ip, { code: created.joinCode, displayName: "Ana" }), { params: Promise.resolve({}) });
    expect(res.status).toBe(429);
    expect(res.headers.get("set-cookie")).toBeNull();
    // Another network still joins with the same code.
    const ok = await join(post("/api/events/join", randomIp(), { code: created.joinCode, displayName: "Ana" }), { params: Promise.resolve({}) });
    expect(ok.status).toBe(200);
  });

  it("once an IP's recovery attempts are used up, even a valid key isn't redeemed", async () => {
    const owner = await container().sessions.issueForNewActor();
    const created = await container().events.create(owner.actorId, { title: "Dinner", displayName: "Mark" });
    const ip = randomIp();
    await exhaust(RATE_RULES.recoveryAttemptsPerIp, ip);
    const res = await recover(post("/api/recover", ip, { key: created.recoveryKey }), { params: Promise.resolve({}) });
    expect(res.status).toBe(429);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("a burst of wrong codes creates no browser identities and ends in 429s", async () => {
    const ip = randomIp();
    const burst = RATE_RULES.joinAttemptsPerIp.limit + 5;
    const responses = await Promise.all(Array.from({ length: burst }, () => join(post("/api/events/join", ip, { code: "ABCDE-FGHJK", displayName: "Guess" }), { params: Promise.resolve({}) })));
    expect(responses.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(5);
    expect(responses.some((r) => r.headers.get("set-cookie"))).toBe(false);
  });
});
