import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Runs public/sw.js against an in-memory Cache Storage and a fake network. */
const SOURCE = readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");
const ORIGIN = "http://localhost:3204";
const keyOf = (r: Request | string) => new URL(typeof r === "string" ? r : r.url, ORIGIN).href;

class FakeCache {
  store = new Map<string, Response>();
  async put(r: Request | string, res: Response) {
    this.store.delete(keyOf(r)); // re-put moves to the end, like insertion order in real caches
    this.store.set(keyOf(r), res.clone());
  }
  async match(r: Request | string) {
    return this.store.get(keyOf(r))?.clone();
  }
  async keys() {
    return [...this.store.keys()].map((u) => new Request(u));
  }
  async delete(r: Request | string) {
    return this.store.delete(keyOf(r));
  }
}

function setup(network: (url: string) => Response | Promise<Response>) {
  const named = new Map<string, FakeCache>();
  const caches = {
    open: async (n: string) => (named.get(n) ?? named.set(n, new FakeCache()).get(n))!,
    keys: async () => [...named.keys()],
    delete: async (n: string) => named.delete(n),
    match: async (r: Request | string) => {
      for (const c of named.values()) {
        const hit = await c.match(r);
        if (hit) return hit;
      }
      return undefined;
    },
  };
  const handlers: Record<string, (e: unknown) => void> = {};
  const fetchMock = vi.fn(async (input: Request | string) => network(keyOf(input).replace(ORIGIN, "")));
  const self = {
    location: new URL(ORIGIN),
    registration: { navigationPreload: { enable: vi.fn(async () => undefined) } },
    clients: { claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(async () => undefined),
    addEventListener: (k: string, f: (e: unknown) => void) => (handlers[k] = f),
  };
  vm.runInNewContext(SOURCE, { self, caches, fetch: fetchMock, Response, Request, URL, Promise, Date, Number, String, Math, Error, Set });

  async function lifecycle(kind: "install" | "activate") {
    let wait: Promise<unknown> = Promise.resolve();
    handlers[kind]({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  }
  /** Dispatch a fetch; returns the response, or null when the worker lets the browser handle it. */
  async function dispatch(url: string, init: { method?: string; mode?: string; preload?: Response } = {}) {
    let responded = null as Promise<Response> | null;
    const waits: Promise<unknown>[] = [];
    const request = { url: ORIGIN + url, method: init.method ?? "GET", mode: init.mode ?? "cors" };
    handlers.fetch({ request, preloadResponse: Promise.resolve(init.preload), respondWith: (p: Promise<Response>) => (responded = p), waitUntil: (p: Promise<unknown>) => waits.push(p) });
    const res = responded ? await responded : null;
    await Promise.all(waits);
    return res;
  }
  return { named, caches, self, fetchMock, lifecycle, dispatch };
}

const OFFLINE_HTML = `<html><head><link rel="stylesheet" href="/_next/static/chunks/app.css"/><script src="/_next/static/chunks/main.js" async=""></script><script src="/_next/static/chunks/polyfill.js" noModule=""></script></head><body>offline</body></html>`;
const ok = (body: string, type = "text/html") => new Response(body, { status: 200, headers: { "content-type": type } });

describe("service worker", () => {
  let net: Map<string, () => Response>;
  let sw: ReturnType<typeof setup>;
  beforeEach(() => {
    net = new Map<string, () => Response>([
      ["/offline", () => ok(OFFLINE_HTML)],
      ["/_next/static/chunks/app.css", () => ok("css", "text/css")],
      ["/_next/static/chunks/main.js", () => ok("js", "text/javascript")],
      ["/_next/static/chunks/polyfill.js", () => ok("poly", "text/javascript")],
    ]);
    sw = setup((u) => {
      const f = net.get(u);
      if (!f) throw new TypeError("Failed to fetch");
      return f();
    });
  });

  it("installs the offline page with its scripts and styles, skipping the noModule polyfill", async () => {
    await sw.lifecycle("install");
    const shell = sw.named.get("hatian-shell-v4")!;
    expect(await (await shell.match("/offline"))!.text()).toContain("offline");
    expect(await shell.match("/_next/static/chunks/main.js")).toBeTruthy();
    expect(await shell.match("/_next/static/chunks/app.css")).toBeTruthy();
    expect(await sw.caches.match("/_next/static/chunks/polyfill.js")).toBeUndefined();
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });

  it("removes old shells on activate but keeps the static cache", async () => {
    await (await sw.caches.open("ateanne-shell-v2")).put("/offline", ok("old"));
    await (await sw.caches.open("hatian-static")).put("/_next/static/chunks/x.js", ok("x"));
    await sw.lifecycle("activate");
    expect(await sw.caches.keys()).toEqual(["hatian-static"]);
    expect(sw.self.registration.navigationPreload.enable).toHaveBeenCalled();
  });

  it("replaces the old offline page with the new document and its matching policy", async () => {
    await (await sw.caches.open("hatian-shell-v3")).put("/offline", ok("old"));
    const policy = "script-src 'self' 'nonce-dGVzdA=='";
    const html = OFFLINE_HTML.replace("<script ", '<script nonce="dGVzdA==" ');
    net.set("/offline", () => new Response(html, { headers: { "Content-Security-Policy": policy } }));
    await sw.lifecycle("install");
    await sw.lifecycle("activate");

    const fallback = await sw.dispatch("/join", { mode: "navigate" });
    expect(fallback!.headers.get("Content-Security-Policy")).toBe(policy);
    expect(await fallback!.text()).toBe(html);
  });

  it("never touches API calls or writes", async () => {
    expect(await sw.dispatch("/api/events/abc")).toBeNull();
    expect(await sw.dispatch("/api/events", { method: "POST" })).toBeNull();
    expect(await sw.dispatch("/join", { method: "POST", mode: "navigate" })).toBeNull();
  });

  it("serves the offline page when a page can't load", async () => {
    await sw.lifecycle("install");
    const res = await sw.dispatch("/e/abc", { mode: "navigate" });
    expect(await res!.text()).toContain("offline");
  });

  it("uses the preloaded page request instead of sending a second one", async () => {
    const res = await sw.dispatch("/api/events/abc/export", { mode: "navigate", preload: ok("csv") });
    expect(await res!.text()).toBe("csv");
    expect(sw.fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("export"));
  });

  it("serves hashed build files from cache after the first download and trims old ones", async () => {
    net.set("/_next/static/chunks/a.js", () => ok("a", "text/javascript"));
    expect(await (await sw.dispatch("/_next/static/chunks/a.js"))!.text()).toBe("a");
    net.delete("/_next/static/chunks/a.js"); // gone from the server after a deploy
    expect(await (await sw.dispatch("/_next/static/chunks/a.js"))!.text()).toBe("a");

    for (let i = 0; i < 170; i++) {
      net.set(`/_next/static/chunks/n${i}.js`, () => ok(String(i), "text/javascript"));
      await sw.dispatch(`/_next/static/chunks/n${i}.js`);
    }
    const kept = await sw.named.get("hatian-static")!.keys();
    expect(kept.length).toBe(160);
    expect(kept.some((k) => k.url.endsWith("/a.js"))).toBe(false);
  });

  it("refreshes a stale offline page after a successful page load", async () => {
    await sw.lifecycle("install");
    const shell = sw.named.get("hatian-shell-v4")!;
    await shell.put("/__hatian-shell-refreshed", new Response("0"));
    net.set("/offline", () => ok(OFFLINE_HTML.replace("main.js", "main2.js")));
    net.set("/_next/static/chunks/main2.js", () => ok("js2", "text/javascript"));
    net.set("/", () => ok("home"));
    await sw.dispatch("/", { mode: "navigate" });
    expect(await shell.match("/_next/static/chunks/main2.js")).toBeTruthy();
    expect(await shell.match("/_next/static/chunks/main.js")).toBeUndefined();
  });
});
