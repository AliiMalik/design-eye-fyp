import type { Metadata } from "next";

export const metadata: Metadata = { title: "My projects" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
