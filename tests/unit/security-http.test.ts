/**
 * Security hardening at the HTTP edge (security review, 2026-12):
 * - rate-limit addresses can't be spoofed with a forged X-Forwarded-For entry
 *   and an IPv6 client can't dodge limits by cycling through its /64,
 * - RATE_LIMIT_DISABLED is ignored on a Vercel production deployment,
 * - request bodies are read with a hard byte cap, whatever Content-Length says.
 */
import { describe, expect, it } from "vitest";
import { clientIp, rateLimitAddress, readBodyLimited } from "@/server/http/route";
import { rateLimitsDisabled } from "@/server/security/RateLimiter";

const h = (init: Record<string, string>) => new Headers(init);

describe("client address for rate limits", () => {
  it("off Vercel, trusts only the right-most X-Forwarded-For entry (the nearest proxy's)", () => {
    expect(clientIp(h({ "x-forwarded-for": "1.1.1.1, 203.0.113.9" }), false)).toBe("203.0.113.9");
    expect(clientIp(h({ "x-forwarded-for": "203.0.113.9" }), false)).toBe("203.0.113.9");
    // A forged left-most entry does not move the client to a fresh bucket.
    const a = clientIp(h({ "x-forwarded-for": "9.9.9.1, 203.0.113.9" }), false);
    const b = clientIp(h({ "x-forwarded-for": "9.9.9.2, 203.0.113.9" }), false);
    expect(a).toBe(b);
    expect(clientIp(h({ "x-real-ip": "198.51.100.4" }), false)).toBe("198.51.100.4");
    expect(clientIp(h({}), false)).toBe("local");
  });

  it("on Vercel, uses the platform-set address", () => {
    expect(clientIp(h({ "x-real-ip": "198.51.100.4", "x-forwarded-for": "198.51.100.4" }), true)).toBe("198.51.100.4");
    expect(clientIp(h({ "x-forwarded-for": "198.51.100.7" }), true)).toBe("198.51.100.7");
  });

  it("groups IPv6 clients by /64 and unwraps IPv4-mapped and bracketed forms", () => {
    expect(rateLimitAddress("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(rateLimitAddress("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(rateLimitAddress("2001:DB8:1:2:ffff::9")).toBe("2001:db8:1:2::/64");
    expect(rateLimitAddress("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(rateLimitAddress("[2001:db8:1:2::1]:443")).toBe("2001:db8:1:2::/64");
    expect(rateLimitAddress("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(rateLimitAddress("203.0.113.9:51234")).toBe("203.0.113.9");
    expect(rateLimitAddress("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });
});

describe("RATE_LIMIT_DISABLED", () => {
  it("works in tests and previews but never on Vercel production", () => {
    expect(rateLimitsDisabled({ RATE_LIMIT_DISABLED: "1" })).toBe(true);
    expect(rateLimitsDisabled({ RATE_LIMIT_DISABLED: "1", VERCEL_ENV: "preview" })).toBe(true);
    expect(rateLimitsDisabled({ RATE_LIMIT_DISABLED: "1", VERCEL_ENV: "production" })).toBe(false);
    expect(rateLimitsDisabled({ RATE_LIMIT_DISABLED: "true" })).toBe(false);
    expect(rateLimitsDisabled({})).toBe(false);
  });
});

/** A streamed body with no Content-Length, like a chunked upload. */
function streamed(chunks: number, chunkSize: number, headers: Record<string, string> = {}) {
  let sent = 0;
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      if (sent >= chunks) return controller.close();
      sent++;
      controller.enqueue(new Uint8Array(chunkSize).fill(97));
    },
  });
  const req = new Request("http://localhost/api/x", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  return { req, pulls: () => pulls };
}

describe("readBodyLimited", () => {
  const tooLarge = () => new Error("too large");

  it("returns the whole body when it fits", async () => {
    const req = new Request("http://localhost/api/x", { method: "POST", body: "hello" });
    expect(new TextDecoder().decode(await readBodyLimited(req, 10, tooLarge))).toBe("hello");
  });

  it("refuses a declared Content-Length over the cap before reading anything", async () => {
    const { req, pulls } = streamed(1, 10, { "content-length": "999999999" });
    await expect(readBodyLimited(req, 100, tooLarge)).rejects.toThrow("too large");
    expect(pulls()).toBeLessThanOrEqual(1);
  });

  it("refuses a malformed Content-Length", async () => {
    const req = new Request("http://localhost/api/x", { method: "POST", body: "x", headers: { "content-length": "1e9" } });
    await expect(readBodyLimited(req, 100, tooLarge)).rejects.toThrow("too large");
  });

  it("stops a chunked body as soon as it passes the cap instead of buffering all of it", async () => {
    const { req, pulls } = streamed(10_000, 1024);
    await expect(readBodyLimited(req, 4 * 1024, tooLarge)).rejects.toThrow("too large");
    expect(pulls()).toBeLessThan(10);
  });
});
