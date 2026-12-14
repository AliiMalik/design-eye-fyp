import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans, Space_Grotesk } from "next/font/google";
import { headers } from "next/headers";

import { Providers } from "@/app/providers";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-jakarta",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "DesignEye · Predictive UX Heatmaps",
    template: "%s · DesignEye",
  },
  description:
    "Predict where users will look before you ship. DesignEye analyses static UI mockups and returns attention heatmaps, a Clarity Score, and focus order.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f7fa" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0f" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // next-themes injects an inline script to apply the theme before first paint,
  // and the CSP refuses any script without this response's nonce. Reading
  // headers() also makes every route dynamic, which the nonce requires: a page
  // prerendered at build time would carry no nonce, and every script on it
  // would be blocked.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${jakarta.variable} ${spaceGrotesk.variable} ${jetbrains.variable}`}
    >
      <body className="grain min-h-[100dvh] antialiased">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
