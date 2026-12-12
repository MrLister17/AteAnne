/**
 * True when a script for this screen failed to download: usually a new
 * version went live while the app was open (the old files are gone), or the
 * signal dropped mid-download. A full reload fixes both, React's reset doesn't.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === "ChunkLoadError") return true;
  const text = typeof message === "string" ? message : "";
  return /Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to load chunk/i.test(text);
}

const RELOAD_KEY = "ateanne:chunk-reload-at";

/**
 * Reload once to pick up the new version, but never loop: a second chunk
 * failure within a minute is left for the person to retry by hand.
 */
export function reloadOnceForNewVersion(now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (now - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(now));
  } catch {
    return false; // private mode: no way to know we already tried, so don't risk a loop
  }
  window.location.reload();
  return true;
}
