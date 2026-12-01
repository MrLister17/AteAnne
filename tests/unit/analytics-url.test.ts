import { describe, expect, it } from "vitest";
import { redactAnalyticsUrl } from "@/ui/analytics/redactAnalyticsUrl";

const ORIGIN = "https://ateanne.vercel.app";

describe("redactAnalyticsUrl (D70)", () => {
  it("drops the join code carried in the hash", () => {
    expect(redactAnalyticsUrl(`${ORIGIN}/join#code=K7MPQ2XRTA`)).toBe(`${ORIGIN}/join`);
  });

  it("replaces the event id in the path", () => {
    expect(redactAnalyticsUrl(`${ORIGIN}/e/cm4abc123xyz`)).toBe(`${ORIGIN}/e/[eventId]`);
    expect(redactAnalyticsUrl(`${ORIGIN}/e/cm4abc123xyz/pay?tab=people#top`)).toBe(`${ORIGIN}/e/[eventId]/pay`);
  });

  it("drops the event id passed as a query", () => {
    expect(redactAnalyticsUrl(`${ORIGIN}/quick-split?event=cm4abc123xyz`)).toBe(`${ORIGIN}/quick-split`);
  });

  it("keeps the installed-app source", () => {
    expect(redactAnalyticsUrl(`${ORIGIN}/?source=pwa&ref=x`)).toBe(`${ORIGIN}/?source=pwa`);
  });

  it("leaves plain screens unchanged", () => {
    expect(redactAnalyticsUrl(`${ORIGIN}/`)).toBe(`${ORIGIN}/`);
    expect(redactAnalyticsUrl(`${ORIGIN}/new`)).toBe(`${ORIGIN}/new`);
    expect(redactAnalyticsUrl(`${ORIGIN}/recover`)).toBe(`${ORIGIN}/recover`);
  });
});
