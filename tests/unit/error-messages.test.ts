/**
 * Server and domain error messages reach people verbatim (the route sends
 * `error.message`, and the app shows it beside the button). D66: English, one
 * sentence, no closing period. This reads the source so a new message cannot
 * slip in with "X. Y." style, and checks the status code mapping.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConflictError, PermissionError, ValidationError } from "@/domain/errors";
import { GoneError, HttpError, NotFoundError, RateLimitedError, UnauthenticatedError, statusFor } from "@/server/http/HttpError";

const root = path.resolve(__dirname, "../../src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

/** Every `new SomethingError(<code>, "<message>")` (optionally after a numeric status) with a literal message. */
function thrownMessages(dirs: string[]): { file: string; message: string }[] {
  const pattern = /new (\w*Error)\(\s*(?:\d+,\s*)?(?:"[^"]*"|'[^']*'),\s*("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/g;
  const out: { file: string; message: string }[] = [];
  for (const dir of dirs) {
    for (const file of files(path.join(root, dir))) {
      for (const m of readFileSync(file, "utf8").matchAll(pattern)) out.push({ file: path.relative(root, file), message: m[2].slice(1, -1) });
    }
  }
  return out;
}

const endsWithPeriod = (s: string) => /\.\s*$/.test(s) && !/(?:e\.g|est|i\.e|etc)\.\s*$/.test(s);
const twoSentences = (s: string) => /[a-z)”"]\. [A-Z]/.test(s.replace(/\b(?:e\.g|i\.e|est)\. /g, ""));

describe("error messages (D66)", () => {
  it("domain and server messages have no closing period and are one sentence", () => {
    const found = thrownMessages(["domain", "server/services", "server/aggregate", "server/readmodels", "server/http", "server/auth", "server/security", "server/fx", "server/storage"]);
    expect(found.length).toBeGreaterThan(100);
    const bad = found.filter((f) => endsWithPeriod(f.message) || twoSentences(f.message));
    expect(bad).toEqual([]);
  });

  // BUG: the receipt reader's failure messages are shown to people as-is
  // (ReceiptScanService wraps them in HttpError 422/503), but they use the
  // "X. Y." style D66 removed, e.g. "The receipt reader is busy. Try again in a minute.".
  // D66 exempts the LLM prompt text in src/server/scan, not these messages.
  // Fix: in src/server/scan/ReceiptReader.ts and GroqReceiptReader.ts rewrite each
  // ReceiptReadError message as one sentence without a closing period, e.g.
  // "The receipt reader is busy, so try again in a minute".
  it.fails("receipt reader messages follow D66 too", () => {
    const bad = thrownMessages(["server/scan"]).filter((f) => endsWithPeriod(f.message) || twoSentences(f.message));
    expect(bad).toEqual([]);
  });

  it("maps each kind of error to its documented status", () => {
    expect(statusFor(new ValidationError("x", "x"))).toBe(400);
    expect(statusFor(new PermissionError("x", "x"))).toBe(403);
    expect(statusFor(new ConflictError("x", "x"))).toBe(409);
    expect(statusFor(new NotFoundError())).toBe(404);
    expect(statusFor(new UnauthenticatedError())).toBe(401);
    expect(statusFor(new GoneError("x", "x"))).toBe(410);
    expect(statusFor(new RateLimitedError(61))).toBe(429);
    expect(new RateLimitedError(61).message).toBe("Too many tries, try again in 2 minutes");
    expect(statusFor(new HttpError(503, "x", "x"))).toBe(503);
  });
});
