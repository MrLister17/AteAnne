/**
 * Security review (2026-12): the HTTP edge through real route handlers.
 * - JSON and multipart bodies are cut off at their byte cap even when they
 *   arrive chunked with no Content-Length (or a false one).
 * - Receipt scans and QR uploads are also capped per network, so making new
 *   throwaway events doesn't multiply the paid scan budget or storage.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomInt } from "node:crypto";
import { NextRequest } from "next/server";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { prisma } from "@/server/db";
import { POST as createEvent } from "@/app/api/events/route";
import { POST as scanReceipt } from "@/app/api/events/[eventId]/receipts/scan/route";
import { POST as uploadAsset } from "@/app/api/events/[eventId]/assets/route";
import { RATE_RULES } from "@/server/security/RateLimiter";
import { resetDb } from "./helpers";

const origin = () => config().APP_ORIGIN;
const randomIp = () => `198.18.${randomInt(256)}.${randomInt(1, 255)}`;

function chunked(bytes: number, headers: Record<string, string>) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= bytes) return c.close();
      const n = Math.min(16 * 1024, bytes - sent);
      sent += n;
      c.enqueue(new Uint8Array(n).fill(32));
    },
  });
  return { body, sent: () => sent, headers };
}

async function newEvent(ip: string) {
  const res = await createEvent(
    new NextRequest(`${origin()}/api/events`, { method: "POST", headers: { origin: origin(), "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ title: "Dinner", displayName: "Mark" }) }),
    { params: Promise.resolve({}) },
  );
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const { eventId } = (await res.json()) as { eventId: string };
  return { eventId, cookie };
}

function multipart(url: string, cookie: string, ip: string, fields: Record<string, string | Blob>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return new NextRequest(url, { method: "POST", headers: { origin: origin(), cookie, "x-forwarded-for": ip }, body: form });
}

beforeAll(async () => {
  await resetDb(prisma());
});
afterAll(() => {
  process.env.RATE_LIMIT_DISABLED = "1";
});

describe("request bodies are capped while they stream", () => {
  it("a chunked JSON body with no Content-Length gets 413 without being read to the end", async () => {
    const big = chunked(5 * 1024 * 1024, {});
    const req = new NextRequest(`${origin()}/api/events`, { method: "POST", headers: { origin: origin(), "content-type": "application/json" }, body: big.body, duplex: "half" } as never);
    const res = await createEvent(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("body_too_large");
    expect(big.sent()).toBeLessThan(1024 * 1024);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("a multipart upload that lies about its Content-Length is cut off at the cap", async () => {
    const { eventId, cookie } = await newEvent(randomIp());
    const big = chunked(20 * 1024 * 1024, {});
    const req = new NextRequest(`${origin()}/api/events/${eventId}/assets`, {
      method: "POST",
      headers: { origin: origin(), cookie, "content-type": "multipart/form-data; boundary=x", "content-length": "100" },
      body: big.body,
      duplex: "half",
    } as never);
    const res = await uploadAsset(req, { params: Promise.resolve({ eventId }) });
    expect([400, 413]).toContain(res.status);
    expect(big.sent()).toBeLessThan(10 * 1024 * 1024);
  });

  it("an ordinary QR upload still works through the capped reader", async () => {
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#fff" } }).png().toBuffer();
    const ip = randomIp();
    const { eventId, cookie } = await newEvent(ip);
    const res = await uploadAsset(multipart(`${origin()}/api/events/${eventId}/assets`, cookie, ip, { kind: "QR", file: new Blob([new Uint8Array(png)], { type: "image/png" }), acceptsCash: "true" }), { params: Promise.resolve({ eventId }) });
    expect(res.status).toBe(200);
    expect((await res.json()).assetId).toBeTruthy();
  });
});

describe("per-network caps on paid and stored work", () => {
  it("scans from one network stop at the per-IP cap even across new events", async () => {
    const ip = randomIp();
    // Enough events that no per-member or per-event limit is reached first.
    const events = [];
    for (let i = 0; i < 6; i++) events.push(await newEvent(ip));
    delete process.env.RATE_LIMIT_DISABLED;
    try {
      const statuses: number[] = [];
      for (let i = 0; i <= RATE_RULES.scansPerIp.limit; i++) {
        const { eventId, cookie } = events[i % events.length];
        const res = await scanReceipt(multipart(`${origin()}/api/events/${eventId}/receipts/scan`, cookie, ip, { file: new Blob([new Uint8Array([1, 2, 3])]) }), { params: Promise.resolve({ eventId }) });
        statuses.push(res.status);
      }
      expect(statuses.slice(0, -1)).not.toContain(429);
      expect(statuses.at(-1)).toBe(429);
      // Another network is unaffected.
      const other = await scanReceipt(multipart(`${origin()}/api/events/${events[0].eventId}/receipts/scan`, events[0].cookie, randomIp(), { file: new Blob([new Uint8Array([1])]) }), { params: Promise.resolve({ eventId: events[0].eventId }) });
      expect(other.status).not.toBe(429);
    } finally {
      process.env.RATE_LIMIT_DISABLED = "1";
    }
  });

  it("QR uploads from one network stop at the per-IP cap", async () => {
    const ip = randomIp();
    const { eventId, cookie } = await newEvent(ip);
    const key = `${RATE_RULES.uploadsPerIp.name}:`;
    // Fill the bucket directly (each real upload decodes an image), then the next upload gets 429.
    const ipHash = (await import("node:crypto")).createHash("sha256").update(`ip:${ip}`).digest("hex").slice(0, 32);
    await container().db.rateLimitBucket.create({ data: { key: `${key}${ipHash}`, windowStart: new Date(), count: RATE_RULES.uploadsPerIp.limit } });
    delete process.env.RATE_LIMIT_DISABLED;
    try {
      const res = await uploadAsset(multipart(`${origin()}/api/events/${eventId}/assets`, cookie, ip, { kind: "QR", file: new Blob([new Uint8Array([1])]) }), { params: Promise.resolve({ eventId }) });
      expect(res.status).toBe(429);
    } finally {
      process.env.RATE_LIMIT_DISABLED = "1";
    }
  });
});
