/* Hatian service worker.
 * Caches only the public app shell (static build assets, icons, offline page)
 * so the installed app opens instantly and shows a friendly offline screen.
 * NEVER caches /api/* responses or private images: financial data must
 * always come fresh from the server (they are sent with Cache-Control: no-store).
 *
 * Caches:
 * - SHELL (versioned): the offline page, its scripts and styles, icons, manifest.
 *   Bump SHELL_VERSION when the shell list changes; old shells are deleted on activate.
 * - STATIC: hashed /_next/static files, kept across versions (an app left open
 *   during a deploy can still load the screens it hasn't opened yet) and
 *   trimmed to the newest STATIC_MAX entries.
 */
// Install the offline document and its new script policy together on upgrade.
const SHELL_VERSION = "hatian-shell-v4";
const STATIC_CACHE = "hatian-static";
const STATIC_MAX = 160;
const OFFLINE_URL = "/offline";
const SHELL = [OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png", "/manifest.webmanifest"];
const KEEP = [SHELL_VERSION, STATIC_CACHE];
const SHELL_STAMP = "/__hatian-shell-refreshed";
const SHELL_REFRESH_MS = 6 * 60 * 60 * 1000;

/** Cache the offline page and the scripts/styles it needs, so it looks right and its Try again works with no signal. */
async function precache() {
  const shell = await caches.open(SHELL_VERSION);
  const offline = await fetch(OFFLINE_URL, { cache: "reload" });
  if (!offline.ok) throw new Error("offline page unavailable");
  const html = await offline.clone().text();
  // Script and style tags only, skipping the old-browser polyfill (noModule) that modern phones never load.
  const tags = [...html.matchAll(/<(?:script|link)\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/nomodule/i.test(t));
  const assets = [...new Set(tags.map((t) => /(?:src|href)="(\/_next\/static\/[^"?#]+)"/.exec(t)?.[1]).filter(Boolean))];
  // The page's own files live in the shell cache, so trimming the static cache never breaks the offline page.
  const got = await Promise.all(
    assets.map(async (u) => {
      const hit = await caches.match(u);
      const res = hit || (await fetch(u));
      if (!res.ok) throw new Error(`missing ${u}`);
      await shell.put(u, res);
    }),
  );
  await shell.put(OFFLINE_URL, offline);
  await shell.put(SHELL_STAMP, new Response(String(Date.now())));
  // Drop the files of an older offline page.
  for (const key of await shell.keys()) {
    const path = new URL(key.url).pathname;
    if (path.startsWith("/_next/") && !assets.includes(path)) await shell.delete(key);
  }
  // Icons and manifest are best-effort: a weak signal during install must not stop the worker from installing.
  await Promise.allSettled(SHELL.filter((u) => u !== OFFLINE_URL).map((u) => fetch(u, { cache: "reload" }).then((r) => r.ok && shell.put(u, r))));
  return got.length;
}

/** After a deploy the cached offline page points at old files, so refresh it now and then (sw.js itself doesn't change per deploy). */
async function refreshShellIfOld() {
  const shell = await caches.open(SHELL_VERSION);
  const stamp = await shell.match(SHELL_STAMP);
  const at = stamp ? Number(await stamp.text()) : 0;
  if (Date.now() - at > SHELL_REFRESH_MS) await precache().catch(() => undefined);
}

async function trimStatic() {
  const cache = await caches.open(STATIC_CACHE);
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - STATIC_MAX)).map((k) => cache.delete(k)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !KEEP.includes(k)).map((k) => caches.delete(k)));
      // Start page requests while the worker boots, so network-first pages aren't slowed down by it.
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable().catch(() => undefined);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Pages: network-first, offline fallback. Pages hold no private data (it is fetched client-side).
  // Handled before the /api check so an opened download uses the preloaded request instead of sending a second one.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = (await event.preloadResponse) || (await fetch(req));
          if (res.ok) event.waitUntil(refreshShellIfOld());
          return res;
        } catch {
          const offline = await caches.match(OFFLINE_URL);
          return offline || Response.error();
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/api/")) return; // private, always network

  // Immutable hashed build assets: cache-first.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              event.waitUntil(
                caches
                  .open(STATIC_CACHE)
                  .then((c) => c.put(req, copy))
                  .then(trimStatic),
              );
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Icons and manifest: from the shell cache, refreshed in the background.
  if (url.pathname.startsWith("/icons/") || url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      caches.open(SHELL_VERSION).then(async (cache) => {
        const hit = await cache.match(req);
        const fresh = fetch(req)
          .then((res) => {
            if (res.ok) event.waitUntil(cache.put(req, res.clone()));
            return res;
          })
          .catch(() => undefined);
        if (hit) {
          event.waitUntil(fresh);
          return hit;
        }
        return (await fresh) || Response.error();
      }),
    );
    return;
  }

});
