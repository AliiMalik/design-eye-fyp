"use client";

import { ChevronDown } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * The native select with our own arrow. The browser draws its arrow hard against
 * the right edge and ignores padding, which clipped it on rounded corners.
 */
export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement> & { wrapperClassName?: string }
>(({ className, wrapperClassName, ...props }, ref) => (
  <div className={cn("relative", wrapperClassName)}>
    <select
      ref={ref}
      className={cn(
        "h-12 w-full appearance-none truncate rounded-xl bg-[var(--color-surface-2)] pl-4 pr-10 text-[13.5px]",
        "text-[var(--color-ink)] ring-1 ring-[var(--color-hairline)]",
        "focus:outline-none focus:ring-2 focus:ring-indigo-500",
        className,
      )}
      {...props}
    />
    <ChevronDown
      size={15}
      strokeWidth={1.5}
      aria-hidden
      className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]"
    />
  </div>
));
Select.displayName = "Select";
