"use client";

import { toast } from "sonner";

import { Bezel } from "@/components/ui/bezel";
import { Badge, Reveal, Stagger, StaggerItem } from "@/components/ui/primitives";
import { useComparisons, useOpenComparison } from "@/hooks/use-api";
import { formatRelative } from "@/lib/utils";
import type { Comparison, ResultListItem } from "@/types/api";

/** Past comparisons, named by their designs and reopenable. */
export function ComparisonHistory({
  results,
  onOpen,
}: {
  results: ResultListItem[] | undefined;
  onOpen: (comparison: Comparison) => void;
}) {
  const { data: history } = useComparisons(1, 10);
  const open = useOpenComparison();

  if (!history || history.comparisons.length === 0) return null;

  const names = new Map((results ?? []).map((r) => [r.asset_id, r.original_filename]));
  const nameOf = (id: string) => names.get(id) ?? (results ? "Deleted design" : "…");

  return (
    <div>
      <Reveal>
        <h2 className="font-display text-lg font-semibold">Recent comparisons</h2>
      </Reveal>
      <Stagger className="mt-4 space-y-2.5">
        {history.comparisons.map((c) => {
          // The stored delta is A minus B, so its sign names the winner.
          const winner = c.clarity_delta > 0 ? "A" : c.clarity_delta < 0 ? "B" : null;
          const available = names.has(c.asset_id_a) && names.has(c.asset_id_b);
          return (
            <StaggerItem key={c.comparison_id}>
              <Bezel>
                <button
                  type="button"
                  disabled={!available || open.isPending}
                  onClick={() =>
                    open.mutate(c.comparison_id, {
                      onSuccess: onOpen,
                      onError: () => toast.error("Could not open this comparison."),
                    })
                  }
                  className="flex w-full flex-wrap items-center justify-between gap-3 rounded-[inherit] p-4 text-left transition-colors enabled:hover:bg-[var(--color-surface-2)] disabled:cursor-default"
                >
                  <span className="min-w-0 grow basis-full sm:basis-0">
                    <span className="block break-words text-[13.5px] font-medium sm:truncate">
                      {nameOf(c.asset_id_a)}
                      <span className="font-normal text-[var(--color-muted)]"> vs </span>
                      {nameOf(c.asset_id_b)}
                    </span>
                    <span className="tabular mt-0.5 block text-[12px] text-[var(--color-muted)]">
                      {formatRelative(c.created_at)}
                    </span>
                  </span>
                  <Badge tone={winner ? "success" : "neutral"}>
                    {winner
                      ? `Design ${winner} by ${Math.abs(c.clarity_delta).toFixed(1)} pts`
                      : "Tie"}
                  </Badge>
                </button>
              </Bezel>
            </StaggerItem>
          );
        })}
      </Stagger>
    </div>
  );
}
