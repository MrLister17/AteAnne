import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollDelayMs, startPolling } from "@/ui/net/poll";

describe("pollDelayMs", () => {
  it("backs off after failures and stays within the cap", () => {
    const mid = () => 0.5;
    expect(pollDelayMs(15_000, 0, 120_000, mid)).toBe(15_000);
    expect(pollDelayMs(15_000, 1, 120_000, mid)).toBe(30_000);
    expect(pollDelayMs(15_000, 3, 120_000, mid)).toBe(120_000);
    expect(pollDelayMs(15_000, 50, 120_000, mid)).toBe(120_000);
  });
  it("spreads phones apart by up to 15% either way", () => {
    expect(pollDelayMs(10_000, 0, 120_000, () => 0)).toBe(8_500);
    expect(pollDelayMs(10_000, 0, 120_000, () => 1)).toBe(11_500);
  });
});

describe("startPolling", () => {
  const listeners = new Map<string, () => void>();
  let visible = "visible";
  let online = true;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    vi.stubGlobal("document", { get visibilityState() { return visible; } });
    vi.stubGlobal("navigator", { get onLine() { return online; } });
    vi.stubGlobal("window", { addEventListener: (k: string, f: () => void) => listeners.set(k, f), removeEventListener: (k: string) => listeners.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    visible = "visible";
    online = true;
  });

  it("never overlaps, backs off on failure and resets on success", async () => {
    let calls = 0;
    let ok = false;
    const run = vi.fn(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20_000)); // slower than the gap
      return ok;
    });
    const stop = startPolling({ run, everyMs: 15_000 });
    await vi.advanceTimersByTimeAsync(15_000); // first refresh starts
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(20_000); // finishes (failed); next is planned 30 s later
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(calls).toBe(1);
    ok = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(20_000 + 15_000); // success: back to 15 s
    expect(calls).toBe(3);
    stop();
  });

  it("skips while hidden or offline and refreshes when the connection returns", async () => {
    const run = vi.fn(async () => true);
    visible = "hidden";
    const stop = startPolling({ run, everyMs: 15_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).not.toHaveBeenCalled();
    visible = "visible";
    online = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).not.toHaveBeenCalled();
    online = true;
    listeners.get("online")!();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
    expect(listeners.has("online")).toBe(false);
  });
});
