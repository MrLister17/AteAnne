import { createHash } from "node:crypto";
import { THEME_SCRIPT } from "../../ui/theme/theme";

// The pre-paint script is identical on every page. Keep its permission tied to the exact bytes (D75).
const themeHash = createHash("sha256").update(THEME_SCRIPT).digest("base64");

export function contentSecurityPolicy(nonce?: string): string {
  const scripts = ["'self'"]; // Next chunks and same-origin Web Analytics
  if (nonce) scripts.push(`'nonce-${nonce}'`, `'sha256-${themeHash}'`);
  if (process.env.NODE_ENV === "development") scripts.push("'unsafe-eval'");
  return [
    "default-src 'self'",
    "img-src 'self' blob: data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src ${scripts.join(" ")}`,
    "connect-src 'self'",
    "font-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-src 'none'",
  ].join("; ");
}
