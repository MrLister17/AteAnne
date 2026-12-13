import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy } from "@/server/security/contentSecurityPolicy";

export function proxy(request: NextRequest) {
  const policy = contentSecurityPolicy(randomBytes(16).toString("base64"));
  // Next reads the request policy to nonce its inline scripts. The browser needs the same policy.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

// Include unknown pages and the worker's fetch of /offline, even without an HTML Accept header.
export const config = {
  matcher: "/((?!api/|_next/static/|_next/image|_vercel/|icons/|icon\\.png$|manifest\\.webmanifest$|sw\\.js$).*)",
};
