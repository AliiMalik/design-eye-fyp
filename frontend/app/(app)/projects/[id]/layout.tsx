import type { Metadata } from "next";

// Absolute because the plain title in `projects/layout.tsx` ends the root
// template, so a plain string here would lose the product name.
export const metadata: Metadata = { title: { absolute: "Project · DesignEye" } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
