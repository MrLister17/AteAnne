import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, isSafeToRepeat, parseRetryAfter, retryDelayMs } from "@/ui/api";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("api client", () => {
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

  it("retries a read after a dropped connection and a 503", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(new Response("<html>busy</html>", { status: 503 })).mockResolvedValueOnce(json(200, { ok: 1 }));
    await expect(run(new ApiClient().get("/api/x"))).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("never repeats a plain write, and says it may not have saved", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = await run(new ApiClient().post("/api/receipts/1/claims", { lines: [] })).then(() => { throw new Error("expected a failure"); }, (e: ApiError) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.message).toMatch(/may not have saved/);
  });

  it("repeats a write that carries an idempotency key with the same body", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Bad gateway", { status: 502 })).mockResolvedValueOnce(json(200, { reportId: "r1" }));
    const body = { amount: "100.00", idempotencyKey: "abcdefgh12" };
    await expect(run(new ApiClient().post("/api/edges/e/reports", body))).resolves.toEqual({ reportId: "r1" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
  });

  it("does not retry a 500 on a write even with a key", async () => {
    fetchMock.mockResolvedValue(json(500, { error: { code: "internal", message: "Oops" } }));
    await expect(run(new ApiClient().post("/api/x", { idempotencyKey: "abcdefgh12" }))).rejects.toMatchObject({ status: 500, code: "internal" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives a human message for an HTML error page", async () => {
    fetchMock.mockResolvedValue(new Response("<html>An error occurred</html>", { status: 504 }));
    const err = await run(new ApiClient().get("/api/x", { retries: 0 })).then(() => { throw new Error("expected a failure"); }, (e: ApiError) => e);
    expect(err.message).toBe("That took too long, so check your connection and try again");
  });

  it("treats an HTML page with 200 as a bad reply (captive Wi-Fi portal)", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Sign in to Wi-Fi</html>", { status: 200 }));
    await expect(run(new ApiClient().get("/api/x"))).rejects.toMatchObject({ code: "bad_response" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("honours a short Retry-After and gives up on a long one", async () => {
    fetchMock.mockResolvedValueOnce(json(429, { error: { code: "rate_limited", message: "Slow down" } }, { "retry-after": "2" })).mockResolvedValueOnce(json(200, { ok: true }));
    await expect(run(new ApiClient().get("/api/x"))).resolves.toEqual({ ok: true });

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(json(429, { error: { code: "rate_limited", message: "Slow down" } }, { "retry-after": "120" }));
    const err = await run(new ApiClient().get("/api/x")).then(() => { throw new Error("expected a failure"); }, (e: ApiError) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err.data.retryAfterSeconds).toBe(120);
  });

  it("times out a request that never answers", async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const err = await run(new ApiClient().get("/api/x", { retries: 0, timeoutMs: 1000 })).then(() => { throw new Error("expected a failure"); }, (e: ApiError) => e);
    expect(err).toMatchObject({ status: 0, code: "timeout" });
  });

  it("reports a caller cancel as stopped without retrying", async () => {
    const ctl = new AbortController();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const p = new ApiClient().get("/api/x", { signal: ctl.signal });
    ctl.abort();
    await expect(run(p)).rejects.toMatchObject({ code: "aborted" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("turns a body that breaks half-way into an ApiError", async () => {
    const broken = new Response("{}", { status: 200 });
    vi.spyOn(broken, "text").mockRejectedValue(new TypeError("network error"));
    fetchMock.mockResolvedValue(broken);
    const err = await run(new ApiClient().get("/api/x", { retries: 0 })).then(() => { throw new Error("expected a failure"); }, (e: ApiError) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
  });

  it("fails fast without sending when the phone is offline", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    const err = await run(new ApiClient().post("/api/x", { a: 1 })).then(() => { throw new Error("expected a failure"); }, (e: ApiError) => e);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(err.message).toBe("You’re offline and nothing was saved, so try again when connected");
  });
});

describe("retry helpers", () => {
  it("knows which requests are safe to repeat", () => {
    expect(isSafeToRepeat("GET", undefined)).toBe(true);
    expect(isSafeToRepeat("POST", { idempotencyKey: "abcdefgh" })).toBe(true);
    expect(isSafeToRepeat("POST", { amount: "1" })).toBe(false);
    expect(isSafeToRepeat("PATCH", undefined)).toBe(false);
    expect(isSafeToRepeat("POST", new FormData())).toBe(false);
  });

  it("backs off with jitter inside a cap", () => {
    expect(retryDelayMs(0, null, () => 0)).toBe(250);
    expect(retryDelayMs(0, null, () => 1)).toBe(750);
    expect(retryDelayMs(10, null, () => 1)).toBe(4250);
    expect(retryDelayMs(0, 3)).toBe(3000);
    expect(retryDelayMs(0, 600)).toBe(8000);
  });

  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter("5")).toBe(5);
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("soon")).toBeNull();
    const now = Date.parse("2026-12-12T00:00:00Z");
    expect(parseRetryAfter("Sat, 12 Dec 2026 00:00:30 GMT", now)).toBe(30);
  });
});
