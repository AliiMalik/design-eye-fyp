import type { Metadata } from "next";

export const metadata: Metadata = { title: "A/B compare" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
