import type { NextConfig } from "next";

// Images on local storage are served by the API's /storage mount, so the API's
// own host has to be on the optimiser's allow-list. It used to be hard-coded to
// localhost:8000, which broke every avatar on a deployed site with local
// storage. NEXT_PUBLIC_API_URL is a build-time value, read here at build time.
const api = new URL(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1");
const apiStorage = {
  protocol: api.protocol.replace(":", "") as "http" | "https",
  hostname: api.hostname,
  port: api.port,
  pathname: "/storage/**",
};

// The Content-Security-Policy is not here: it carries a per-request nonce, so
// middleware.ts sets it. A second, static CSP added here would be enforced
// alongside it and block every nonced script.
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  // Superseded by CSP frame-ancestors in current browsers; kept for older ones.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // browsing-topics is the Topics API that replaced FLoC's interest-cohort.
  // interest-cohort itself is left out: Chrome no longer knows the feature and
  // logs a console error for every page that names it.
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()",
  },
  // A cross-origin window this site opens, or that opens it, gets no handle
  // back to it. Nothing here relies on window.opener.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  // Emits .next/standalone so the runtime image ships without node_modules.
  output: "standalone",
  // Lets a local production build and a dev server run side by side during
  // testing, each in its own folder. Vercel leaves it unset.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  images: {
    remotePatterns: [
      apiStorage,
      { protocol: "http", hostname: "localhost", port: "8000", pathname: "/storage/**" },
      { protocol: "http", hostname: "api", port: "8000", pathname: "/storage/**" },
      { protocol: "https", hostname: "res.cloudinary.com", pathname: "/**" },
    ],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
