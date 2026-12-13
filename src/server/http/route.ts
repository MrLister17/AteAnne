import { randomUUID, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { DomainError } from "@/domain/errors";
import { config, configProblems } from "../config";
import { container, AppContainer } from "../container";
import { RATE_RULES } from "../security/RateLimiter";
import { SESSION_COOKIE, SESSION_TTL_MS } from "../auth/SessionManager";
import { HttpError, RateLimitedError, UnauthenticatedError, statusFor } from "./HttpError";

export const MAX_JSON_BYTES = 64 * 1024;

/** Sent by the app while the organizer or an admin is acting for a guest (someone without a phone). */
export const ACT_AS_HEADER = "x-ateanne-act-as";

export interface RouteContext<P> {
  req: NextRequest;
  params: P;
  app: AppContainer;
  requestId: string;
  ipHash: string;
  /** Current actor or throws 401. Refuses requests that ask to act for a guest. */
  actor(): Promise<string>;
  /**
   * Current actor plus the guest they are acting for, if any. Only routes for
   * a participant's own actions (claims, approvals, payments…) use this; the
   * service checks the caller may act for that guest.
   */
  caller(): Promise<{ actorId: string; asMemberId?: string }>;
  /** Current actor, creating a new browser identity + session if needed. */
  actorOrCreate(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  /** Multipart body, read with a hard byte cap before parsing (a missing or false Content-Length can't get past it). */
  formData(maxBytes: number): Promise<FormData>;
}

type Handler<P> = (ctx: RouteContext<P>) => Promise<unknown>;

export interface RouteOptions {
  /**
   * Conditional GET (D73). The 200 answer carries a strong ETag of this
   * caller's own body, and a request whose If-None-Match already names it
   * gets 304 with no body (same ETag and private no-store headers), so a
   * refresh that brings nothing new costs a few bytes instead of the whole
   * body. Only for GET handlers that return plain data, never a Response.
   * Errors are never conditional.
   */
  etag?: boolean;
}

/** Serialise bigint as decimal strings (never lossy numbers). */
function serialize(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

/**
 * Strong validator for one JSON body (D73): the quoted base64url SHA-256 of
 * the exact text sent. `scope` (who the body was built for: the signed-in
 * actor and the guest they act for) is hashed in too, so two people never get
 * the same tag, even for bodies that happen to match.
 */
export function entityTag(body: string, scope = ""): string {
  return `"${createHash("sha256").update(scope).update("\n").update(body).digest("base64url")}"`;
}

/**
 * If-None-Match (RFC 9110 §13.1.2) is "*" or a list of entity tags, compared
 * weakly: a W/ prefix on either side is ignored. True when the client's copy
 * is still the current one, so the answer can be 304 with no body.
 */
export function ifNoneMatchHits(header: string | null, tag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const opaque = tag.replace(/^W\//, "");
  for (const m of header.matchAll(/(?:W\/)?("[^"]*")/g)) if (m[1] === opaque) return true;
  return false;
}

export function privateHeaders(headers: Headers) {
  headers.set("Cache-Control", "private, no-store, max-age=0");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
}

/** Same-origin check for every state-changing request (CSRF defence with SameSite cookies). */
function assertSameOrigin(req: NextRequest) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  const allowed = new Set([config().APP_ORIGIN, req.nextUrl.origin]);
  // Behind a proxy (Vercel, preview tools) the public host arrives as X-Forwarded-Host.
  // Browsers cannot set this header cross-site without a CORS preflight we never grant.
  const fwdHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (fwdHost) allowed.add(`${req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https"}://${fwdHost}`);
  if (!origin || !allowed.has(origin)) throw new HttpError(403, "bad_origin", "Cross-site request blocked");
}

/**
 * The client address used for rate limits. On Vercel the platform overwrites
 * X-Real-IP / X-Forwarded-For with the real client address. Elsewhere only
 * the right-most X-Forwarded-For entry (added by the nearest proxy) can be
 * trusted: everything to its left is whatever the client sent. IPv6 clients
 * usually control a whole /64, so they share one bucket per /64.
 */
export function clientIp(headers: Headers, onVercel = process.env.VERCEL === "1"): string {
  const forwarded = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const raw = onVercel
    ? headers.get("x-real-ip")?.trim() || forwarded[0]
    : forwarded[forwarded.length - 1] || headers.get("x-real-ip")?.trim();
  return raw ? rateLimitAddress(raw) : "local";
}

/** IPv4 as is; IPv6 cut to its /64 network (IPv4-mapped IPv6 back to IPv4). */
export function rateLimitAddress(raw: string): string {
  const ip = raw.replace(/^\[|\](:\d+)?$/g, "").replace(/%.*$/, "").toLowerCase().slice(0, 64);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped) return mapped[1];
  if (/^\d{1,3}(?:\.\d{1,3}){3}(:\d+)?$/.test(ip)) return ip.replace(/:\d+$/, "");
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => (g || "0").replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

function clientIpHash(req: NextRequest): string {
  return createHash("sha256").update(`ip:${clientIp(req.headers)}`).digest("hex").slice(0, 32);
}

/**
 * Read the request body with a hard byte cap. A Content-Length above the cap
 * is refused before reading; a chunked or understated body is cut off as
 * soon as it passes the cap, so a huge upload never sits in memory.
 */
export async function readBodyLimited(req: Request, maxBytes: number, tooLarge: () => Error): Promise<Uint8Array<ArrayBuffer>> {
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw tooLarge();
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Wrap a route handler: origin/CSRF check, session resolution, size-limited
 * JSON parsing, domain-error → HTTP mapping, no-store private caching and a
 * safe request ID on unexpected errors. Logs never include bodies or secrets.
 * `options.etag` turns on conditional GET for that one route (D73).
 */
export function route<P = Record<string, string>>(handler: Handler<P>, options: RouteOptions = {}) {
  return async (req: NextRequest, segment: { params: Promise<P> }) => {
    const requestId = randomUUID();
    let newSession: { token: string; expiresAt: Date } | null = null;
    try {
      if (configProblems().length) {
        throw new HttpError(503, "not_configured", "Hatian isn't connected to its database yet, so nothing can be saved until setup is finished");
      }
      assertSameOrigin(req);
      const app = container();
      const cookieToken = req.cookies.get(SESSION_COOKIE)?.value;
      const rawActAs = req.headers.get(ACT_AS_HEADER)?.trim() || null;
      if (rawActAs && !/^[a-z0-9]{1,40}$/i.test(rawActAs)) throw new HttpError(400, "bad_act_as", "Unknown person");
      const actAs = rawActAs;
      // Count the signed-in person once, not each event, guest or call to a
      // context helper. Resolve lazily: wrong join/recovery codes must not make
      // identities. This runs before any event lock or transaction.
      let budget: Promise<void> | undefined;
      const admit = async (actorId: string) => {
        if (req.method !== "GET" && req.method !== "HEAD") {
          budget ??= app.limiter.hit(RATE_RULES.writesPerActor, createHash("sha256").update(`actor:${actorId}`).digest("hex"));
          await budget;
        }
        return actorId;
      };
      let actorCache: string | null | undefined;
      const resolveActor = async () => {
        if (actorCache === undefined) actorCache = await app.sessions.resolve(cookieToken);
        return actorCache ? admit(actorCache) : null;
      };
      const ctx: RouteContext<P> = {
        req,
        params: (await segment?.params) ?? ({} as P),
        app,
        requestId,
        ipHash: clientIpHash(req),
        async actor() {
          if (actAs) throw new HttpError(400, "acting_not_supported", "Stop acting for this person first, then try again as yourself");
          const a = await resolveActor();
          if (!a) throw new UnauthenticatedError();
          return a;
        },
        async caller() {
          const a = await resolveActor();
          if (!a) throw new UnauthenticatedError();
          return actAs ? { actorId: a, asMemberId: actAs } : { actorId: a };
        },
        async actorOrCreate() {
          const a = await resolveActor();
          if (a) return a;
          const issued = await app.sessions.issueForNewActor();
          newSession = issued;
          actorCache = issued.actorId;
          return admit(issued.actorId);
        },
        async json<T>() {
          const type = req.headers.get("content-type") ?? "";
          if (!type.includes("application/json")) throw new HttpError(415, "json_required", "Send JSON");
          const bytes = await readBodyLimited(req, MAX_JSON_BYTES, () => new HttpError(413, "body_too_large", "Request is too large"));
          let text: string;
          try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            return (text.trim() ? JSON.parse(text) : {}) as T;
          } catch {
            throw new HttpError(400, "bad_json", "Malformed JSON");
          }
        },
        async formData(maxBytes: number) {
          const type = req.headers.get("content-type") ?? "";
          if (!type.toLowerCase().startsWith("multipart/form-data")) throw new HttpError(415, "form_required", "Upload a file");
          const bytes = await readBodyLimited(req, maxBytes, () => new HttpError(413, "file_too_large", "Images must be 8 MB or smaller"));
          try {
            return await new Response(bytes, { headers: { "content-type": type } }).formData();
          } catch {
            throw new HttpError(400, "bad_form", "Upload a file");
          }
        },
      };
      const result = await handler(ctx);
      let res: NextResponse;
      if (result instanceof Response) res = result as NextResponse;
      else {
        const body = serialize(result ?? { ok: true });
        // Hashed from this caller's own body after the handler ran, so it can never vouch for anyone else's copy.
        const tag = options.etag && (req.method === "GET" || req.method === "HEAD") ? entityTag(body, `${actorCache ?? ""} ${actAs ?? ""}`) : null;
        if (tag && ifNoneMatchHits(req.headers.get("if-none-match"), tag)) res = new NextResponse(null, { status: 304, headers: { etag: tag } });
        else res = new NextResponse(body, { status: 200, headers: { "content-type": "application/json", ...(tag ? { etag: tag } : {}) } });
      }
      privateHeaders(res.headers);
      if (newSession) setSessionCookie(res, newSession);
      return res;
    } catch (error) {
      const res = errorResponse(error, requestId);
      if (newSession) setSessionCookie(res, newSession);
      return res;
    }
  };
}

export function setSessionCookie(res: NextResponse, session: { token: string; expiresAt: Date }) {
  res.cookies.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config().secureCookies,
    path: "/",
    expires: session.expiresAt,
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

function errorResponse(error: unknown, requestId: string): NextResponse {
  let status = 500;
  let body: Record<string, unknown> = { error: { code: "internal", message: "Something went wrong, please try again", requestId } };
  if (error instanceof ZodError) {
    status = 400;
    body = { error: { code: "invalid_input", message: error.issues[0]?.message ?? "Invalid input", issues: error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) } };
  } else if (error instanceof DomainError) {
    status = statusFor(error);
    body = { error: { code: error.code, message: error.message, ...(error.details ?? {}) } };
  } else {
    // Redacted: no request body, cookies or stack traces with secrets reach the client.
    console.error(`[ateanne] ${requestId}`, error instanceof Error ? `${error.name}: ${error.message}` : "unknown error");
  }
  const res = new NextResponse(serialize(body), { status, headers: { "content-type": "application/json" } });
  privateHeaders(res.headers);
  if (error instanceof RateLimitedError) res.headers.set("Retry-After", String(error.retryAfterSeconds));
  // A busy database (503 busy) says when to try again too, so the client waits instead of hammering it.
  else if (error instanceof HttpError && typeof error.details?.retryAfterSeconds === "number") res.headers.set("Retry-After", String(error.details.retryAfterSeconds));
  return res;
}
