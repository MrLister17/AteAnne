/** Site-wide security headers from next.config.ts (security review, 2026-12). */
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

async function siteHeaders() {
  const rules = await nextConfig.headers!();
  const all = rules.find((r) => r.source === "/:path*")!;
  return new Map(all.headers.map((h) => [h.key.toLowerCase(), h.value]));
}

describe("security headers", () => {
  it("sends HSTS, isolation and no-sniff headers on every path", async () => {
    const h = await siteHeaders();
    expect(h.get("strict-transport-security")).toMatch(/^max-age=\d{8,}/);
    expect(h.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(h.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("referrer-policy")).toBe("no-referrer");
    expect(h.get("x-frame-options")).toBe("DENY");
    expect(h.get("permissions-policy")).toContain("microphone=()");
  });

  it("has a CSP that loads only from Hatian itself and can't be framed", async () => {
    const csp = (await siteHeaders()).get("content-security-policy")!;
    const directives = new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("connect-src")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("frame-src")).toEqual(["'none'"]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("form-action")).toEqual(["'self'"]);
    expect(directives.get("script-src")).toEqual(["'self'"]);
    expect(directives.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    for (const [, sources] of directives) expect(sources.some((s) => s.startsWith("http") || s === "*")).toBe(false);
  });
});
