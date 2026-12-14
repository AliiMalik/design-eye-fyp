"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "framer-motion";
import { ThemeProvider } from "next-themes";
import { useEffect, useState } from "react";
import { Toaster } from "sonner";

import { useAuthStore } from "@/lib/auth-store";

export function Providers({
  children,
  nonce,
}: {
  children: React.ReactNode;
  nonce?: string;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  );

  // Query keys are not per-user, so a cached dashboard, project list or the
  // current comparison would otherwise be shown to whoever signs in next on the
  // same browser -- exactly what happens on a shared laptop at a demo stand.
  // Drop the whole cache whenever the signed-in user changes. A token refresh
  // keeps the same user and leaves the cache alone.
  useEffect(
    () =>
      useAuthStore.subscribe((state, prev) => {
        if (state.user?.user_id !== prev.user?.user_id) client.clear();
      }),
    [client],
  );

  return (
    <ThemeProvider
      nonce={nonce}
      attribute="class"
      defaultTheme="light"
      enableSystem
      disableTransitionOnChange
    >
      {/*
        reducedMotion="user" drops transform and layout animation for users who
        ask for it, while still resolving opacity to its target. Components must
        therefore never branch their rendered STRUCTURE on useReducedMotion():
        that value differs between server and client, and the resulting
        hydration mismatch strands revealed content at opacity 0.
      */}
      <MotionConfig reducedMotion="user">
        <QueryClientProvider client={client}>
          {children}
          <Toaster
            position="bottom-right"
            toastOptions={{
              classNames: {
                toast:
                  "!bg-[var(--color-surface)] !text-[var(--color-ink)] !border-[var(--color-hairline)] !rounded-2xl",
              },
            }}
          />
        </QueryClientProvider>
      </MotionConfig>
    </ThemeProvider>
  );
}
