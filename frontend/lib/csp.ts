/**
 * The Content-Security-Policy every page is served with.
 *
 * Access and refresh tokens are persisted in localStorage, so a script that
 * runs on this origin can read them: any XSS is a stolen account. A nonce
 * policy is the strongest mitigation available. Only scripts Next.js emitted
 * for this one response carry the nonce, so injected markup, inline event
 * handlers and javascript: URLs are refused even if React's escaping or a
 * dependency is ever bypassed. A static policy would have to allow
 * 'unsafe-inline' for Next's own bootstrap scripts, which admits all of those.
 *
 * The price is that no page can be prerendered: the nonce must differ on every
 * response. See middleware.ts and app/layout.tsx.
 */

// Build-time, like every NEXT_PUBLIC_ value: next.config.ts derives the image
// allow-list from the same variable, and a rebuild is needed to change it.
const API_ORIGIN = new URL(
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1",
).origin;

const IS_DEV = process.env.NODE_ENV === "development";

export function contentSecurityPolicy(nonce: string): string {
  const directives: string[][] = [
    ["default-src", "'self'"],
    // 'strict-dynamic' trusts chunks loaded BY a nonced script, which is how
    // the bundler fetches route code; 'self' is only a fallback for browsers
    // that predate it. React's dev build evaluates code for its error overlay
    // and stack traces, so 'unsafe-eval' exists in development alone.
    [
      "script-src",
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(IS_DEV ? ["'unsafe-eval'"] : []),
    ],
    // Framer Motion, Recharts and Sonner write inline styles. Never add the
    // nonce here: a nonce makes browsers ignore 'unsafe-inline' for styles.
    ["style-src", "'self'", "'unsafe-inline'"],
    // blob: is the upload preview. Mockups and heatmaps come from Cloudinary,
    // or from the API's /storage mount when storage is local.
    ["img-src", "'self'", "data:", "blob:", "https://res.cloudinary.com", API_ORIGIN],
    ["font-src", "'self'", "data:"],
    // Reports, GIFs and videos are fetched from the API as blobs and saved via
    // an object URL, so no media-src or worker-src beyond 'self' is needed.
    ["connect-src", "'self'", API_ORIGIN],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
  ];
  return directives.map((directive) => directive.join(" ")).join("; ");
}
