/**
 * Page views only need to say which screen was opened (D70). Join codes travel
 * in the hash, and event ids in the path and `?event=`, so the hash and query
 * are dropped and the event id is replaced before Vercel sees the URL. The
 * `source` query is kept so launches from the installed app (`/?source=pwa`)
 * still show up.
 */
const KEPT_PARAMS = ["source"];

export function redactAnalyticsUrl(href: string): string {
  const url = new URL(href);
  const path = url.pathname.replace(/^\/e\/[^/]+/, "/e/[eventId]");
  const kept = new URLSearchParams();
  for (const key of KEPT_PARAMS) {
    const value = url.searchParams.get(key);
    if (value !== null) kept.set(key, value);
  }
  const query = kept.toString();
  return `${url.origin}${path}${query ? `?${query}` : ""}`;
}
