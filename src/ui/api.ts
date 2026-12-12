"use client";

/** Error returned by the Hatian API, with machine code and optional gate blockers. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
  get blockers(): string[] {
    return Array.isArray(this.data.blockers) ? (this.data.blockers as string[]) : [];
  }
}

/** How many requests are in flight; drives the thin "working…" bar so every tap shows it was received. */
let inFlight = 0;
const listeners = new Set<(busy: boolean) => void>();
function track(delta: number) {
  inFlight = Math.max(0, inFlight + delta);
  for (const l of listeners) l(inFlight > 0);
}
export function onActivity(listener: (busy: boolean) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Hosting platforms answer some failures with plain text/HTML instead of our JSON; give those a human message. */
function fallbackMessage(status: number, retryAfterSeconds: number | null): string {
  if (status === 413) return "That photo is too large to upload, so try a smaller photo or a screenshot of it";
  if (status === 504 || status === 408) return "That took too long, so check your connection and try again";
  if (status === 429) {
    if (retryAfterSeconds && retryAfterSeconds > 90) return `Too many tries in a short time, so wait ${Math.ceil(retryAfterSeconds / 60)} minutes and try again`;
    return "Too many tries in a short time, so wait a minute and try again";
  }
  if (status >= 500) return "The server had a problem, so try again in a moment";
  return "Something went wrong";
}

/** Must match ACT_AS_HEADER on the server. */
const ACT_AS_HEADER = "x-ateanne-act-as";

/** No answer within this long counts as a failed request (phones on weak data can otherwise hang for minutes). */
export const DEFAULT_TIMEOUT_MS = 20_000;
/** Uploads (receipt photos) get longer on slow uplinks. */
export const UPLOAD_TIMEOUT_MS = 60_000;
/** Never wait longer than this between automatic retries; a longer Retry-After is shown to the person instead. */
export const MAX_RETRY_WAIT_MS = 8_000;
/** Conditional reads keep one answer per URL and person acted for, for a few event screens at most (D73). */
export const MAX_KEPT_ANSWERS = 8;

/** Answer to a conditional read (D73). */
export interface Conditional<T> {
  value: T;
  /**
   * False when the server answered 304: nothing changed since the last answer
   * to the same URL for the same person, and `value` is that answer's object.
   */
  changed: boolean;
}

/** An entity tag that is safe to send back as If-None-Match (RFC 9110 etagc, ASCII only). */
const ENTITY_TAG = /^(?:W\/)?"[\x21\x23-\x7E]*"$/;

/** A conditional read's kept answer belongs to one URL asked as one person: switching who you act for never shares it. */
function keptKey(actingAs: string | null, path: string): string {
  return JSON.stringify([actingAs, path]);
}

const UNEXPECTED_REPLY = "Got an unexpected reply, so check your connection (public Wi-Fi may need a sign-in) and try again";

export interface RequestOptions {
  signal?: AbortSignal;
  /** Don't flash the activity bar (background refreshes). */
  quiet?: boolean;
  /** Give up after this long; defaults to 20 s (60 s for uploads). */
  timeoutMs?: number;
  /**
   * How many times to try again after a dropped connection, a timeout or a
   * 502/503/504/429. Defaults to 2 for reads and for writes the server
   * de-duplicates (a JSON body with an `idempotencyKey`), and 0 for every other write.
   */
  retries?: number;
}

/** Reads, and writes carrying an idempotency key, can be sent twice without doing anything twice. */
export function isSafeToRepeat(method: string, body: unknown): boolean {
  if (method === "GET" || method === "HEAD") return true;
  if (typeof body !== "object" || body === null) return false;
  if (typeof FormData !== "undefined" && body instanceof FormData) return false;
  return typeof (body as { idempotencyKey?: unknown }).idempotencyKey === "string";
}

/**
 * Wait before retry number `attempt` (0-based): exponential backoff with full
 * jitter so a crowd of phones that lost signal together don't all come back
 * in the same second. A server Retry-After wins when it's given.
 */
export function retryDelayMs(attempt: number, retryAfterSeconds: number | null = null, random: () => number = Math.random): number {
  if (retryAfterSeconds !== null && retryAfterSeconds >= 0) return Math.min(retryAfterSeconds * 1000, MAX_RETRY_WAIT_MS);
  const ceiling = Math.min(500 * 2 ** attempt, 4_000);
  return Math.round(250 + random() * ceiling);
}

/** Retry-After in seconds (number or HTTP date), or null. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, n);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now) / 1000));
}

function offlineNow(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError(0, "aborted", "Stopped"));
    const onAbort = () => {
      clearTimeout(t);
      reject(new ApiError(0, "aborted", "Stopped"));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Why there was no usable answer, worded for whether anything could have been saved. */
function noAnswerError(kind: "offline" | "timeout" | "dropped", unsureWrite: boolean): ApiError {
  if (kind === "offline") return new ApiError(0, "offline", unsureWrite ? "You’re offline and it may not have saved, so refresh and check once you’re connected" : "You’re offline, so check your connection and try again");
  if (kind === "timeout") return new ApiError(0, "timeout", unsureWrite ? "No answer in time and it may not have saved, so refresh and check before trying again" : "That took too long, so check your connection and try again");
  return new ApiError(0, "offline", unsureWrite ? "The connection dropped and it may not have saved, so refresh and check before trying again" : "Couldn’t reach Hatian, so check your connection and try again");
}

type Outcome<T> = { ok: true; value: T; changed: boolean } | { ok: false; error: ApiError; retry: boolean; retryAfter: number | null };

/** Small typed client: JSON in/out, same-origin cookies, no caching, timeouts and careful retries. */
export class ApiClient {
  /**
   * While the organizer or an admin is acting for a guest (someone without a
   * phone), every request says so. The server checks it is allowed, and
   * refuses it on anything that isn't one of the guest's own actions.
   */
  private actingAs: string | null = null;

  /**
   * The last answer to each conditional read and its ETag, keyed by URL and by
   * who is being acted for (D73), oldest first. Only ever sent back as
   * If-None-Match by the same person for the same URL; the server compares it
   * with that caller's own current view, so a 304 can't hand anyone else's copy.
   */
  private readonly kept = new Map<string, { etag: string; value: unknown }>();

  setActingAs(memberId: string | null) {
    this.actingAs = memberId;
  }

  async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
    return (await this.send<T>(method, path, body, opts, false)).value;
  }

  private async send<T>(method: string, path: string, body: unknown, opts: RequestOptions, conditional: boolean): Promise<Conditional<T>> {
    const repeatable = isSafeToRepeat(method, body);
    const retries = repeatable ? (opts.retries ?? 2) : 0;
    if (!opts.quiet) track(1);
    try {
      for (let attempt = 0; ; attempt++) {
        const out = await this.once<T>(method, path, body, opts, repeatable, conditional);
        if (out.ok) return { value: out.value, changed: out.changed };
        const canRetry = out.retry && attempt < retries && !opts.signal?.aborted && !offlineNow();
        // A long Retry-After is the person's to wait out, not ours.
        if (!canRetry || (out.retryAfter !== null && out.retryAfter * 1000 > MAX_RETRY_WAIT_MS)) throw out.error;
        await sleep(retryDelayMs(attempt, out.retryAfter), opts.signal);
      }
    } finally {
      if (!opts.quiet) track(-1);
    }
  }

  /** Remember a conditional read's answer under its ETag; an answer without a usable ETag isn't kept. */
  private keep(key: string, etag: string | null, value: unknown) {
    this.kept.delete(key);
    if (!etag || !ENTITY_TAG.test(etag)) return;
    this.kept.set(key, { etag, value });
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT_ANSWERS) break;
      this.kept.delete(oldest);
    }
  }

  private async once<T>(method: string, path: string, body: unknown, opts: RequestOptions, repeatable: boolean, conditional: boolean): Promise<Outcome<T>> {
    const write = !(method === "GET" || method === "HEAD");
    const upload = typeof FormData !== "undefined" && body instanceof FormData;
    // Nothing leaves the phone, so nothing could have been saved.
    if (offlineNow()) return { ok: false, error: write ? new ApiError(0, "offline", "You’re offline and nothing was saved, so try again when connected") : noAnswerError("offline", false), retry: false, retryAfter: null };

    // Read once: the acting-as header, and the kept copy it selects, always describe the same person.
    const actingAs = this.actingAs;
    const key = conditional && method === "GET" ? keptKey(actingAs, path) : null;
    const copy = key ? this.kept.get(key) : undefined;

    // One controller for both the caller's cancel and our timeout.
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, opts.timeoutMs ?? (upload ? UPLOAD_TIMEOUT_MS : DEFAULT_TIMEOUT_MS));
    const forward = () => ctl.abort();
    if (opts.signal?.aborted) ctl.abort();
    else opts.signal?.addEventListener("abort", forward, { once: true });

    try {
      let res: Response;
      let text: string;
      try {
        res = await fetch(path, {
          method,
          credentials: "same-origin",
          cache: "no-store",
          signal: ctl.signal,
          headers: {
            accept: "application/json",
            ...(body !== undefined && !upload ? { "content-type": "application/json" } : {}),
            ...(actingAs ? { [ACT_AS_HEADER]: actingAs } : {}),
            ...(copy ? { "if-none-match": copy.etag } : {}),
          },
          body: upload ? (body as FormData) : body !== undefined ? JSON.stringify(body) : undefined,
        });
        // The body can fail half-way on a weak signal too, so read it inside the same guard.
        text = await res.text();
      } catch {
        if (opts.signal?.aborted) return { ok: false, error: new ApiError(0, "aborted", "Stopped"), retry: false, retryAfter: null };
        const kind = timedOut ? "timeout" : offlineNow() ? "offline" : "dropped";
        // A plain write may have arrived before the line dropped: say so instead of claiming nothing was saved.
        return { ok: false, error: noAnswerError(kind, write && !repeatable), retry: true, retryAfter: null };
      }

      // 304: the server still has exactly the copy whose ETag went out, so that copy is the answer.
      if (res.status === 304) {
        if (!key || !copy) return { ok: false, error: new ApiError(304, "bad_response", UNEXPECTED_REPLY), retry: false, retryAfter: null };
        // Most recently used now, unless a newer answer replaced it meanwhile.
        if (this.kept.get(key) === copy) {
          this.kept.delete(key);
          this.kept.set(key, copy);
        }
        return { ok: true, value: copy.value as T, changed: false };
      }

      let data: Record<string, unknown> & { error?: { code?: string; message?: string } } = {};
      let parsed = true;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        parsed = false;
      }
      if (res.ok) {
        // e.g. a public Wi-Fi sign-in page answering instead of us
        if (!parsed) return { ok: false, error: new ApiError(res.status, "bad_response", UNEXPECTED_REPLY), retry: false, retryAfter: null };
        if (key) this.keep(key, res.headers.get("etag"), data);
        return { ok: true, value: data as T, changed: true };
      }
      // No access any more (removed, signed out, not found): stop keeping that person's copy.
      if (key && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) this.kept.delete(key);

      const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
      const e = (parsed && data && typeof data === "object" ? data.error : undefined) ?? {};
      const extra: Record<string, unknown> = { ...e };
      if (retryAfter !== null && extra.retryAfterSeconds === undefined) extra.retryAfterSeconds = retryAfter;
      const error = new ApiError(res.status, e.code ?? "error", e.message ?? fallbackMessage(res.status, retryAfter), extra);
      // Gateways and overload are worth another go; a 500 only for reads (a write may have half-run before failing).
      const retry = res.status === 502 || res.status === 503 || res.status === 504 || res.status === 429 || (res.status === 500 && !write);
      return { ok: false, error, retry, retryAfter };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", forward);
    }
  }

  /** Reads are quiet by default: background refreshes don't flash the activity bar. */
  get<T>(path: string, opts: RequestOptions = {}) {
    return this.request<T>("GET", path, undefined, { quiet: true, ...opts });
  }
  /**
   * A read that downloads only what changed (D73). The ETag of the last answer
   * to this URL, asked as the same person (acting-as included), goes out as
   * If-None-Match, and a 304 resolves with that answer's object and
   * `changed: false`. A route that sends no ETag answers in full every time.
   */
  getIfChanged<T>(path: string, opts: RequestOptions = {}): Promise<Conditional<T>> {
    return this.send<T>("GET", path, undefined, { quiet: true, ...opts }, true);
  }
  post<T>(path: string, body: unknown = {}, opts?: RequestOptions) {
    return this.request<T>("POST", path, body, opts);
  }
  put<T>(path: string, body: unknown, opts?: RequestOptions) {
    return this.request<T>("PUT", path, body, opts);
  }
  patch<T>(path: string, body: unknown, opts?: RequestOptions) {
    return this.request<T>("PATCH", path, body, opts);
  }
  del<T>(path: string, body: unknown = {}, opts?: RequestOptions) {
    return this.request<T>("DELETE", path, body, opts);
  }
}

export const api = new ApiClient();

/** Stable per-attempt idempotency key (reused if the user retries the same submission). */
export function newIdempotencyKey(): string {
  return (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, "");
}
