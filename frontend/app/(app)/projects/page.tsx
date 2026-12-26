"use client";

import { ArrowUpRight, Eye, Layers, RefreshCw, Search, Trash2 } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { ClarityPill } from "@/components/app/clarity-gauge";
import { ProjectBar } from "@/components/app/project-bar";
import { Bezel } from "@/components/ui/bezel";
import { Button } from "@/components/ui/button";
import {
  Badge,
  Eyebrow,
  Input,
  Reveal,
  Skeleton,
  Stagger,
  StaggerItem,
} from "@/components/ui/primitives";
import { Select } from "@/components/ui/select";
import {
  useAllResults,
  useBatches,
  useDashboard,
  useDeleteResult,
  useRerun,
  useResults,
} from "@/hooks/use-api";
import { cn, formatDate } from "@/lib/utils";

const STATUS_TONE = {
  complete: "success",
  processing: "warning",
  pending: "neutral",
  failed: "danger",
} as const;

const PAGE_SIZE = 8;
const FLOWS_COLLAPSED = 6;

export default function ProjectsPage() {
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [allFlows, setAllFlows] = useState(false);

  // The server pages the history but cannot search it, so a filter needs every
  // row: filtering one page reported "No matches" for designs on the next.
  const search = query.trim().toLowerCase();
  const filtering = search !== "" || statusFilter !== "all";
  const pageQuery = useResults(page, PAGE_SIZE);
  const allQuery = useAllResults(filtering);
  const { data: stats } = useDashboard();
  const { data: batchData } = useBatches(1, allFlows ? 100 : FLOWS_COLLAPSED);
  const rerun = useRerun();
  const remove = useDeleteResult();

  const matches = useMemo(
    () =>
      (allQuery.data ?? []).filter(
        (r) =>
          (search === "" || r.original_filename.toLowerCase().includes(search)) &&
          (statusFilter === "all" || r.status === statusFilter),
      ),
    [allQuery.data, search, statusFilter],
  );

  const isLoading = filtering ? allQuery.isLoading : pageQuery.isLoading;
  const totalRows = filtering ? matches.length : (pageQuery.data?.total_count ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const rows = filtering
    ? matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    : (pageQuery.data?.results ?? []);

  // Deleting the last row of the last page would otherwise strand the reader on
  // an empty page that claims they have no analyses.
  useEffect(() => {
    if (!isLoading && page > totalPages) setPage(totalPages);
  }, [isLoading, page, totalPages]);

  const flows = batchData?.batches ?? [];
  const flowTotal = batchData?.total_count ?? 0;

  return (
    <div className="mx-auto max-w-[76rem] space-y-8">
      <Reveal>
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div>
            <Eyebrow>Workspace</Eyebrow>
            <h1 className="mt-4 font-display text-[2.1rem] font-bold tracking-[-0.028em]">
              My projects
            </h1>
            <p className="mt-2 text-[14.5px] text-[var(--color-muted)]">
              Manage past audits and track clarity improvements over time.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="rounded-2xl bg-[var(--color-surface)] px-5 py-3 ring-1 ring-[var(--color-hairline)]">
              <p className="text-[10px] uppercase tracking-[0.14em] text-[var(--color-faint)]">
                Total analyses
              </p>
              <p className="tabular mt-0.5 font-display text-xl font-bold">
                {pageQuery.data?.total_count ?? 0}
              </p>
            </div>
            <div className="rounded-2xl bg-[var(--color-surface)] px-5 py-3 ring-1 ring-[var(--color-hairline)]">
              <p className="text-[10px] uppercase tracking-[0.14em] text-[var(--color-faint)]">
                Avg clarity
              </p>
              <p className="tabular mt-0.5 font-display text-xl font-bold">
                {stats && stats.total_analyses > 0 ? stats.avg_clarity_score.toFixed(1) : "—"}
              </p>
            </div>
            <Button
              asChild
              size="md"
              variant="primary"
              trailingIcon={<ArrowUpRight size={15} strokeWidth={1.5} />}
            >
              <Link href="/upload">New analysis</Link>
            </Button>
          </div>
        </div>
      </Reveal>

      {/* --- project creator --- */}
      <Reveal>
        <ProjectBar />
      </Reveal>

      {/* --- multi-screen flows --- */}
      {flows.length > 0 ? (
        <Reveal>
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
              <Layers size={17} strokeWidth={1.5} className="text-indigo-600" />
              Multi-screen flows
            </h2>
            <span className="flex items-center gap-3 text-[12px] text-[var(--color-muted)]">
              {flowTotal} total
              {flowTotal > FLOWS_COLLAPSED ? (
                <button
                  type="button"
                  aria-expanded={allFlows}
                  onClick={() => setAllFlows((v) => !v)}
                  className="font-medium text-indigo-600 hover:underline pointer-coarse:min-h-10 dark:text-indigo-300"
                >
                  {allFlows ? "Show fewer" : "Show all"}
                </button>
              ) : null}
            </span>
          </div>
          <Stagger className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {flows.map((b) => (
              <StaggerItem key={b.batch_id}>
                <Link href={`/batches/${b.batch_id}`}>
                  <Bezel className="h-full transition-transform duration-500 ease-[cubic-bezier(0.32,0.72,0,1)] hover:-translate-y-0.5">
                    <div className="p-5">
                      <div className="flex items-start justify-between gap-3">
                        <p className="truncate font-display text-[14.5px] font-semibold">
                          {b.source_filename}
                        </p>
                        <Badge tone={b.status === "complete" ? "success" : "warning"}>
                          {b.status}
                        </Badge>
                      </div>
                      <p className="tabular mt-2 text-[12px] text-[var(--color-faint)]">
                        {b.page_count} screens · {formatDate(b.created_at)}
                      </p>
                      <div className="mt-3">
                        <ClarityPill score={b.avg_clarity_score} />
                      </div>
                    </div>
                  </Bezel>
                </Link>
              </StaggerItem>
            ))}
          </Stagger>
        </Reveal>
      ) : null}

      {/* --- filters --- */}
      <Reveal>
        <div className="flex flex-wrap gap-3">
          <div className="relative min-w-[15rem] flex-1">
            <Search
              size={16}
              strokeWidth={1.5}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--color-faint)]"
            />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search by file name…"
              aria-label="Search by file name"
              className="pl-10"
            />
          </div>
          <Select
            value={statusFilter}
            aria-label="Filter by status"
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">All status</option>
            <option value="complete">Completed</option>
            <option value="processing">Processing</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
          </Select>
        </div>
      </Reveal>

      {/* --- table --- */}
      {isLoading ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <Bezel>
          <div className="flex flex-col items-center px-8 py-16 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
              <Eye size={22} strokeWidth={1.5} />
            </span>
            <h3 className="mt-5 font-display text-lg font-semibold">
              {filtering ? "No matches" : "No analyses yet"}
            </h3>
            <p className="mt-2 max-w-sm text-[14px] text-[var(--color-muted)]">
              {filtering
                ? "Try a different search term or status filter."
                : "Upload your first mockup to start building analysis history."}
            </p>
            {!filtering ? (
              <Button asChild className="mt-7">
                <Link href="/upload">Upload a mockup</Link>
              </Button>
            ) : null}
          </div>
        </Bezel>
      ) : (
        <Stagger className="space-y-3">
          {rows.map((row) => (
            <StaggerItem key={row.asset_id}>
              <Bezel>
                <div className="flex flex-wrap items-center gap-4 p-4 sm:flex-nowrap sm:p-5">
                  <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-xl bg-[var(--color-shell)]">
                    {row.heatmap_url ?? row.mockup_url ? (
                      <Image
                        src={(row.heatmap_url ?? row.mockup_url) as string}
                        alt=""
                        fill
                        unoptimized
                        sizes="96px"
                        className="object-cover object-top"
                      />
                    ) : null}
                  </div>

                  {/* On a phone the name takes the rest of the first line; sharing
                      it with the score left four letters of every file name. */}
                  <div className="min-w-0 grow basis-[calc(100%-7rem)] sm:basis-0">
                    <Link
                      href={`/results/${row.asset_id}`}
                      className="line-clamp-2 break-words font-display text-[15px] font-semibold transition-colors hover:text-indigo-600"
                    >
                      {row.original_filename}
                    </Link>
                    <p className="tabular mt-1 text-[12px] text-[var(--color-faint)]">
                      {formatDate(row.uploaded_at)} · {row.width}×{row.height}
                    </p>
                  </div>

                  <div className="shrink-0 sm:w-32">
                    <ClarityPill score={row.clarity_score} />
                  </div>

                  {/* A score already says "complete", so a phone skips saying it. */}
                  <Badge
                    tone={STATUS_TONE[row.status as keyof typeof STATUS_TONE] ?? "neutral"}
                    className={cn(row.status === "complete" && "max-sm:hidden")}
                  >
                    {row.status}
                  </Badge>

                  <div className="flex shrink-0 items-center gap-1 max-sm:ml-auto">
                    <Link
                      href={`/results/${row.asset_id}`}
                      aria-label={`View ${row.original_filename}`}
                      className="rounded-lg p-2 pointer-coarse:p-3 text-indigo-600 transition-colors hover:bg-indigo-50 dark:hover:bg-indigo-500/10"
                    >
                      <Eye size={16} strokeWidth={1.5} />
                    </Link>
                    <button
                      type="button"
                      aria-label={`Rerun ${row.original_filename}`}
                      onClick={() =>
                        rerun.mutate(row.asset_id, {
                          onSuccess: () => toast.success("Re-analysis queued."),
                          onError: () => toast.error("Could not rerun."),
                        })
                      }
                      className="rounded-lg p-2 pointer-coarse:p-3 text-[var(--color-muted)] transition-colors hover:bg-[var(--color-shell)]"
                    >
                      <RefreshCw
                        size={16}
                        strokeWidth={1.5}
                        className={cn(
                          rerun.isPending && rerun.variables === row.asset_id && "animate-spin",
                        )}
                      />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${row.original_filename}`}
                      onClick={() => {
                        if (!window.confirm(`Delete "${row.original_filename}" and its analysis? This cannot be undone.`)) return;
                        remove.mutate(row.asset_id, {
                          onSuccess: () => toast.success("Deleted."),
                          onError: () => toast.error("Could not delete."),
                        });
                      }}
                      className="rounded-lg p-2 pointer-coarse:p-3 text-[var(--color-faint)] transition-colors hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-500/10"
                    >
                      <Trash2 size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
              </Bezel>
            </StaggerItem>
          ))}
        </Stagger>
      )}

      {totalPages > 1 ? (
        <div className="flex items-center justify-between">
          <p className="text-[12.5px] text-[var(--color-muted)]">
            Page {page} of {totalPages} · {totalRows} {filtering ? "matches" : "analyses"}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
