/**
 * Conditional GET for the event screen's background refresh (D73):
 * - the server's entity tags and If-None-Match matching,
 * - the client keeps one answer per URL and per person acted for, sends its
 *   ETag back, and turns a 304 into that same answer with `changed: false`,
 * - the event screen re-renders only when what it shows really changed.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, MAX_KEPT_ANSWERS } from "@/ui/api";
import { LastShown } from "@/ui/net/lastShown";
import { entityTag, ifNoneMatchHits } from "@/server/http/route";

describe("entity tags", () => {
  it("is the quoted base64url SHA-256 of who it's for and the exact body", () => {
    const body = JSON.stringify({ event: { id: "e1" }, amount: "1250" });
    const tag = entityTag(body, "actor1 ");
    expect(tag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(tag).toBe(`"${createHash("sha256").update("actor1 \n" + body).digest("base64url")}"`);
    expect(entityTag(body, "actor1 ")).toBe(tag);
  });

  it("changes with any change to the body", () => {
    expect(entityTag('{"a":"1250"}')).not.toBe(entityTag('{"a":"1251"}'));
    expect(entityTag('{"a":1}')).not.toBe(entityTag('{"a":1} '));
  });

  it("differs per person and per guest acted for, even for the same body", () => {
    const body = '{"same":true}';
    const tags = new Set([entityTag(body, "mark "), entityTag(body, "juan "), entityTag(body, "mark lola"), entityTag(body, "mark tito")]);
    expect(tags.size).toBe(4);
  });

  it("matches If-None-Match weakly, in lists and for *", () => {
    const tag = '"abc_-123"';
    expect(ifNoneMatchHits(tag, tag)).toBe(true);
    expect(ifNoneMatchHits(`W/${tag}`, tag)).toBe(true);
    expect(ifNoneMatchHits(tag, `W/${tag}`)).toBe(true);
    expect(ifNoneMatchHits(`"old", W/"older" ,${tag}`, tag)).toBe(true);
    expect(ifNoneMatchHits(" * ", tag)).toBe(true);
  });

  it("doesn't match a different, missing or malformed tag", () => {
    const tag = '"abc"';
    expect(ifNoneMatchHits(null, tag)).toBe(false);
    expect(ifNoneMatchHits("", tag)).toBe(false);
    expect(ifNoneMatchHits('"abcd"', tag)).toBe(false);
    expect(ifNoneMatchHits('"ab"', tag)).toBe(false);
    expect(ifNoneMatchHits("abc", tag)).toBe(false);
    expect(ifNoneMatchHits('"x", "y"', tag)).toBe(false);
  });
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const notModified = (etag: string) => new Response(null, { status: 304, headers: { etag } });

describe("conditional reads", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Run a request while letting retry waits pass instantly. */
  async function run<T>(p: Promise<T>): Promise<T> {
    const settled = p.then(
      (v) => ({ v }),
      (e) => ({ e }),
    );
    await vi.runAllTimersAsync();
    const out = (await settled) as { v?: T; e?: unknown };
    if ("e" in out) throw out.e;
    return out.v as T;
  }
  /** Headers of the n-th request sent. */
  const sent = (n: number) => fetchMock.mock.calls[n][1].headers as Record<string, string>;

  it("sends no ETag the first time, then the kept one, and a 304 resolves with the same object", async () => {
    const api = new ApiClient();
    fetchMock.mockResolvedValueOnce(json(200, { event: { id: "e1" }, total: "1250" }, { etag: '"v1"' })).mockResolvedValueOnce(notModified('"v1"'));
    const first = await run(api.getIfChanged<{ total: string }>("/api/events/e1"));
    expect(first.changed).toBe(true);
    expect(first.value.total).toBe("1250");
    expect(sent(0)["if-none-match"]).toBeUndefined();

    const second = await run(api.getIfChanged<{ total: string }>("/api/events/e1"));
    expect(sent(1)["if-none-match"]).toBe('"v1"');
    expect(second.changed).toBe(false);
    expect(second.value).toBe(first.value); // nothing to download, compare or re-render
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("replaces the kept answer when the server sends a new one", async () => {
    const api = new ApiClient();
    fetchMock.mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' })).mockResolvedValueOnce(json(200, { n: 2 }, { etag: '"v2"' })).mockResolvedValueOnce(notModified('"v2"'));
    await run(api.getIfChanged("/api/events/e1"));
    const changed = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(1)["if-none-match"]).toBe('"v1"');
    expect(changed).toEqual({ value: { n: 2 }, changed: true });
    const same = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(2)["if-none-match"]).toBe('"v2"');
    expect(same.value).toBe(changed.value);
  });

  it("keeps a separate answer per person acted for and never sends one person's ETag as another", async () => {
    const api = new ApiClient();
    fetchMock
      .mockResolvedValueOnce(json(200, { me: "mark" }, { etag: '"mark1"' }))
      .mockResolvedValueOnce(json(200, { me: "lola" }, { etag: '"lola1"' }))
      .mockResolvedValueOnce(notModified('"mark1"'))
      .mockResolvedValueOnce(notModified('"lola1"'));
    const mark = await run(api.getIfChanged("/api/events/e1"));

    api.setActingAs("lola");
    const lola = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(1)["x-ateanne-act-as"]).toBe("lola");
    expect(sent(1)["if-none-match"]).toBeUndefined();
    expect(lola.value).toEqual({ me: "lola" });

    api.setActingAs(null);
    const markAgain = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(2)["x-ateanne-act-as"]).toBeUndefined();
    expect(sent(2)["if-none-match"]).toBe('"mark1"');
    expect(markAgain).toEqual({ value: mark.value, changed: false });
    expect(markAgain.value).toBe(mark.value);

    api.setActingAs("lola");
    const lolaAgain = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(3)["x-ateanne-act-as"]).toBe("lola");
    expect(sent(3)["if-none-match"]).toBe('"lola1"');
    expect(lolaAgain.value).toBe(lola.value);
  });

  it("treats a 304 with nothing kept as an unexpected reply, never as data", async () => {
    fetchMock.mockResolvedValue(notModified('"v1"'));
    const err = await run(new ApiClient().getIfChanged("/api/events/e1")).then(
      () => {
        throw new Error("expected a failure");
      },
      (e: ApiError) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 304, code: "bad_response" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("plain reads never send an ETag or keep an answer", async () => {
    const api = new ApiClient();
    fetchMock.mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' })).mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' })).mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' }));
    await expect(run(api.get("/api/events/e1"))).resolves.toEqual({ n: 1 });
    await run(api.get("/api/events/e1"));
    expect(sent(1)["if-none-match"]).toBeUndefined();
    await run(api.getIfChanged("/api/events/e1"));
    expect(sent(2)["if-none-match"]).toBeUndefined();
  });

  it("doesn't keep an answer that came without a usable ETag", async () => {
    const api = new ApiClient();
    fetchMock
      .mockResolvedValueOnce(json(200, { n: 1 }))
      .mockResolvedValueOnce(json(200, { n: 1 }, { etag: "not-quoted" }))
      .mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' }))
      .mockResolvedValueOnce(json(200, { n: 1 }))
      .mockResolvedValueOnce(json(200, { n: 1 }));
    await run(api.getIfChanged("/api/events/e1"));
    await run(api.getIfChanged("/api/events/e1"));
    expect(sent(1)["if-none-match"]).toBeUndefined();
    await run(api.getIfChanged("/api/events/e1"));
    expect(sent(2)["if-none-match"]).toBeUndefined();
    // A kept answer is dropped once the route stops sending an ETag.
    await run(api.getIfChanged("/api/events/e1"));
    expect(sent(3)["if-none-match"]).toBe('"v1"');
    await run(api.getIfChanged("/api/events/e1"));
    expect(sent(4)["if-none-match"]).toBeUndefined();
  });

  it("sends a weakened ETag back exactly as received", async () => {
    const api = new ApiClient();
    fetchMock.mockResolvedValueOnce(json(200, { n: 1 }, { etag: 'W/"v1"' })).mockResolvedValueOnce(notModified('W/"v1"'));
    await run(api.getIfChanged("/api/events/e1"));
    const again = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(1)["if-none-match"]).toBe('W/"v1"');
    expect(again.changed).toBe(false);
  });

  it("forgets the kept answer when access is gone", async () => {
    const api = new ApiClient();
    fetchMock
      .mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' }))
      .mockResolvedValueOnce(json(404, { error: { code: "not_found", message: "Event not found" } }))
      .mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' }));
    await run(api.getIfChanged("/api/events/e1"));
    await expect(run(api.getIfChanged("/api/events/e1"))).rejects.toMatchObject({ status: 404 });
    await run(api.getIfChanged("/api/events/e1"));
    expect(sent(2)["if-none-match"]).toBeUndefined();
  });

  it("keeps the answer through a busy server and retries with its ETag", async () => {
    const api = new ApiClient();
    fetchMock
      .mockResolvedValueOnce(json(200, { n: 1 }, { etag: '"v1"' }))
      .mockResolvedValueOnce(json(503, { error: { code: "busy", message: "Busy" } }))
      .mockResolvedValueOnce(notModified('"v1"'));
    const first = await run(api.getIfChanged("/api/events/e1"));
    const again = await run(api.getIfChanged("/api/events/e1"));
    expect(sent(1)["if-none-match"]).toBe('"v1"');
    expect(sent(2)["if-none-match"]).toBe('"v1"');
    expect(again).toEqual({ value: first.value, changed: false });
  });

  it(`keeps at most ${MAX_KEPT_ANSWERS} answers and drops the least recently used`, async () => {
    const api = new ApiClient();
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      const tag = `"${url.split("/").pop()}"`;
      return (init.headers as Record<string, string>)["if-none-match"] === tag ? notModified(tag) : json(200, { url }, { etag: tag });
    });
    for (let i = 0; i < MAX_KEPT_ANSWERS; i++) await run(api.getIfChanged(`/api/events/e${i}`));
    // Using e0 again makes it the most recent, so e1 is the oldest when one more comes in.
    expect((await run(api.getIfChanged("/api/events/e0"))).changed).toBe(false);
    await run(api.getIfChanged(`/api/events/e${MAX_KEPT_ANSWERS}`));
    expect((await run(api.getIfChanged("/api/events/e0"))).changed).toBe(false);
    expect((await run(api.getIfChanged("/api/events/e1"))).changed).toBe(true);
  });
});

describe("what the event screen re-renders", () => {
  it("renders a new answer, and not the same object or the same JSON again", () => {
    const shown = new LastShown<{ n: number }>();
    const a = { n: 1 };
    expect(shown.update(a)).toBe(true);
    expect(shown.update(a)).toBe(false); // a 304 hands back the object on screen
    expect(shown.update({ n: 1 })).toBe(false); // a full answer that matches
    const b = { n: 2 };
    expect(shown.update(b)).toBe(true);
    expect(shown.update(b)).toBe(false);
  });

  it("renders again after forgetting what was on screen (switching who you act for)", () => {
    const shown = new LastShown<{ n: number }>();
    const a = { n: 1 };
    shown.update(a);
    shown.forget();
    expect(shown.update(a)).toBe(true);
  });

  it("renders a kept answer for another person even when it is a 304", () => {
    const shown = new LastShown<{ me: string }>();
    const mark = { me: "mark" };
    const lola = { me: "lola" };
    shown.update(mark);
    expect(shown.update(lola)).toBe(true);
    // Back to Mark: his kept answer comes back as a 304, a different object from what's on screen.
    expect(shown.update(mark)).toBe(true);
  });
});
