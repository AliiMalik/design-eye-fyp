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

const nextConfig: NextConfig = {
  // Emits .next/standalone so the runtime image ships without node_modules.
  output: "standalone",
  images: {
    remotePatterns: [
      apiStorage,
      { protocol: "http", hostname: "localhost", port: "8000", pathname: "/storage/**" },
      { protocol: "http", hostname: "api", port: "8000", pathname: "/storage/**" },
      { protocol: "https", hostname: "res.cloudinary.com", pathname: "/**" },
    ],
  },
};

export default nextConfig;
