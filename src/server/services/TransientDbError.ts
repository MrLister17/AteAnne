import { HttpError } from "../http/HttpError";

/**
 * Database failures that say nothing about the request itself, only that the
 * database was too busy at that moment. Nothing was committed when they
 * happen (the whole transaction rolled back), so the same request is safe to
 * send again.
 *
 * - `conflict`: deadlock (40P01) or serialization failure (40001). Postgres
 *   picked this transaction to abort; trying again right away usually works.
 * - `busy`: waited too long for the event's row lock (55P03), a statement ran
 *   past its timeout (57014), the pool had no free connection in time, or the
 *   transaction ran past Prisma's limit (P2028). Trying again immediately
 *   would only add load, so the caller is told to wait a moment instead.
 */
export type TransientKind = "conflict" | "busy";

const CONFLICT_CODES = new Set(["40001", "40P01"]);
const BUSY_CODES = new Set(["55P03", "57014", "53300"]);

type ErrorLike = {
  code?: unknown;
  message?: unknown;
  meta?: { driverAdapterError?: { cause?: { code?: unknown; originalCode?: unknown; kind?: unknown } } };
  cause?: unknown;
};

/** The PostgreSQL SQLSTATE behind a Prisma or node-postgres error, if there is one. */
export function sqlState(error: unknown): string | null {
  const e = error as ErrorLike | null;
  if (!e || typeof e !== "object") return null;
  const cause = e.meta?.driverAdapterError?.cause;
  for (const code of [cause?.originalCode, cause?.code]) if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) && !e.code.startsWith("P")) return e.code;
  return e.cause && e.cause !== error ? sqlState(e.cause) : null;
}

export function transientKind(error: unknown): TransientKind | null {
  const e = error as ErrorLike | null;
  if (!e || typeof e !== "object") return null;
  if (e.code === "P2034") return "conflict"; // Prisma's name for 40001/40P01 ("write conflict or a deadlock")
  if (e.code === "P2028" || e.code === "P2037") return "busy"; // transaction start/expiry timeout; too many connections
  const state = sqlState(error);
  if (state && CONFLICT_CODES.has(state)) return "conflict";
  if (state && BUSY_CODES.has(state)) return "busy";
  // node-postgres pool: no free connection within connectionTimeoutMillis.
  if (typeof e.message === "string" && /timeout exceeded when trying to connect/i.test(e.message)) return "busy";
  return null;
}

/** 503 that the app can show as-is; nothing was saved, so trying again is safe. */
export class BusyError extends HttpError {
  constructor() {
    super(503, "busy", "Too many people are saving at once, so nothing was saved and you can try again in a moment", { retryAfterSeconds: 2 });
  }
}
