"use client";

import { ArrowRight, ArrowUpRight, Eye } from "lucide-react";
import Link from "next/link";

import { FooterCol } from "@/components/marketing/footer-col";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/lib/auth-store";
import { PASSWORD_RESET_ENABLED } from "@/lib/features";

/**
 * The landing page's calls to action. Someone already signed in was still being
 * asked to create an account, so each one follows the session. Until the store
 * has read localStorage it answers "signed out", which is what the server sent.
 */
function useSignedIn(): boolean {
  const accessToken = useAuthStore((s) => s.accessToken);
  const hydrated = useAuthStore((s) => s.hydrated);
  return hydrated && Boolean(accessToken);
}

export function HeroActions() {
  const signedIn = useSignedIn();
  return (
    <div className="mt-9 flex flex-wrap items-center gap-3">
      <Button
        asChild
        size="lg"
        variant="gradient"
        trailingIcon={<ArrowUpRight size={16} strokeWidth={1.5} />}
      >
        <Link href={signedIn ? "/dashboard" : "/register"}>
          {signedIn ? "Open my dashboard" : "Get started free"}
        </Link>
      </Button>
      <Button asChild size="lg" variant="outline">
        <a href="#flow">
          <Eye size={16} strokeWidth={1.5} />
          See how it works
        </a>
      </Button>
    </div>
  );
}

export function ClosingActions() {
  const signedIn = useSignedIn();
  return (
    <div className="mt-11 flex flex-wrap items-center justify-center gap-3">
      <Button
        asChild
        size="lg"
        className="bg-white text-navy-900 shadow-none hover:bg-white/90"
        trailingIcon={<ArrowRight size={16} strokeWidth={1.5} className="text-navy-900" />}
      >
        <Link href={signedIn ? "/upload" : "/register"}>
          {signedIn ? "Analyse a design" : "Create your account"}
        </Link>
      </Button>
      <Button
        asChild
        size="lg"
        variant="ghost"
        className="text-white ring-1 ring-white/25 hover:bg-white/10"
      >
        <Link href={signedIn ? "/dashboard" : "/login"}>
          {signedIn ? "Open my dashboard" : "Log in"}
        </Link>
      </Button>
    </div>
  );
}

export function FooterAccount() {
  const signedIn = useSignedIn();
  return (
    <FooterCol
      title="Account"
      links={
        signedIn
          ? [
              { label: "Dashboard", href: "/dashboard" },
              { label: "Settings", href: "/settings" },
            ]
          : [
              { label: "Log in", href: "/login" },
              { label: "Create account", href: "/register" },
              ...(PASSWORD_RESET_ENABLED
                ? [{ label: "Reset password", href: "/forgot-password" }]
                : []),
            ]
      }
    />
  );
}
