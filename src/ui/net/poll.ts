/**
 * Background refresh loop for live screens, written to be kind to the server
 * when many phones have the same event open:
 * - only while the screen is visible and the phone is online,
 * - never two refreshes at once (the next one is planned after the last finishes),
 * - jitter, so phones that opened together don't refresh in lockstep,
 * - backs off after failures (15 s, 30 s, 60 s, up to 2 min) and snaps back
 *   to normal after a success,
 * - refreshes right away when the connection comes back.
 */
export interface PollOptions {
  /** Refresh; resolves true when it worked. Must not throw. */
  run: () => Promise<boolean>;
  /** Normal gap between refreshes. */
  everyMs: number;
  /** Longest gap after repeated failures. */
  maxMs?: number;
}

/** Gap before the next refresh after `failures` failures in a row, with ±15% jitter. */
export function pollDelayMs(everyMs: number, failures: number, maxMs = 120_000, random: () => number = Math.random): number {
  const base = Math.min(everyMs * 2 ** Math.min(failures, 10), Math.max(maxMs, everyMs));
  return Math.round(base * (0.85 + random() * 0.3));
}

/** Starts the loop; returns a stop function. Browser only. */
export function startPolling({ run, everyMs, maxMs = 120_000 }: PollOptions): () => void {
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  const canRun = () => document.visibilityState === "visible" && navigator.onLine !== false;

  const schedule = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(tick, pollDelayMs(everyMs, failures, maxMs));
  };

  async function tick() {
    if (stopped || running) return;
    // Hidden or offline: skip this round without counting it as a failure; coming back triggers a refresh elsewhere.
    if (!canRun()) return schedule();
    running = true;
    let ok = false;
    try {
      ok = await run();
    } catch {
      ok = false;
    }
    running = false;
    failures = ok ? 0 : failures + 1;
    schedule();
  }

  const onOnline = () => {
    failures = 0;
    clearTimeout(timer);
    void tick();
  };
  window.addEventListener("online", onOnline);
  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener("online", onOnline);
  };
}
