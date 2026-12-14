import { NextResponse, type NextRequest } from "next/server";

import { contentSecurityPolicy } from "@/lib/csp";

/**
 * Mints a fresh CSP nonce for every page request.
 *
 * The policy goes on the REQUEST as well as the response: Next.js reads the
 * nonce back out of the request's Content-Security-Policy header and stamps it
 * on every script tag it renders. x-nonce is for code of ours that injects a
 * script, which today is only next-themes (see app/layout.tsx).
 */
export function middleware(request: NextRequest) {
  const nonce = createNonce();
  const policy = contentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

/** 128 random bits, base64: the CSP spec asks for at least 128. */
function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

export const config = {
  matcher: [
    {
      // Documents only. Build chunks, optimised images and public files hold no
      // inline script, and the router's own prefetches return RSC payloads, not
      // HTML. A browser prefetch (Purpose: prefetch) is NOT skipped, unlike in
      // Next's example: that one fetches the HTML document itself, and a copy
      // served without a policy could later be shown without one.
      source:
        "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|zip|txt|xml)$).*)",
      missing: [{ type: "header", key: "next-router-prefetch" }],
    },
  ],
};
