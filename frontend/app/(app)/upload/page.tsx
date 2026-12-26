"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  ArrowRight,
  Check,
  ClipboardPaste,
  FileImage,
  Layers,
  Loader2,
  UploadCloud,
  X,
} from "lucide-react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Bezel } from "@/components/ui/bezel";
import { Button } from "@/components/ui/button";
import { Eyebrow, Reveal } from "@/components/ui/primitives";
import { Select } from "@/components/ui/select";
import {
  useProjects,
  useRefreshLibrary,
  useTaskPolling,
  useUpload,
  useUploadBatch,
} from "@/hooks/use-api";
import { apiErrorMessage } from "@/lib/api";
import { imageFromPaste, readImageFromClipboard } from "@/lib/clipboard";
import { STAGE_LABELS, STAGE_ORDER, cn, formatBytes } from "@/lib/utils";

const ACCEPT = ".png,.jpg,.jpeg,.webp,.svg,.pdf";
const MAX_MB = 10;
// A real multi-screen export runs well past the image ceiling. Mirrors
// MAX_UPLOAD_MB / MAX_PDF_UPLOAD_MB in backend/app/config.py.
const MAX_PDF_MB = 20;
const limitFor = (ext: string) => (ext === "pdf" ? MAX_PDF_MB : MAX_MB);

// Mirrors VIEWPORT_ASPECTS / SEGMENT_TRIGGER in backend/app/services/viewports.py.
// A page taller than this many screens is scored one screenful at a time.
const VIEWPORT_ASPECTS: Record<string, number> = {
  phone: 19.5 / 9,
  tablet: 4 / 3,
  desktop: 10 / 16,
};
const SEGMENT_TRIGGER = 1.35;
const DEVICE_LABELS: Record<string, string> = {
  phone: "Phone",
  tablet: "Tablet",
  desktop: "Desktop",
};

const viewportsTall = (w: number, h: number, device: string) =>
  h / (Math.max(1, w) * VIEWPORT_ASPECTS[device]);
const EASE = [0.32, 0.72, 0, 1] as const;

function UploadFlow() {
  const router = useRouter();
  const params = useSearchParams();
  const upload = useUpload();
  const uploadBatch = useUploadBatch();
  const refreshLibrary = useRefreshLibrary();
  const { data: projectData } = useProjects(1, 100);

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // "Add mockup" on a project page links here with that project chosen.
  const [projectId, setProjectId] = useState<string>(params.get("project") ?? "");
  const [uploadPct, setUploadPct] = useState(0);
  const [taskId, setTaskId] = useState<string | null>(params.get("task"));
  const [assetId, setAssetId] = useState<string | null>(params.get("asset"));
  const inputRef = useRef<HTMLInputElement>(null);
  // A multi-page PDF is a whole flow, not one screen. load_image() rasterises
  // page 1 only, so the API reports the real count and we offer batch analysis
  // rather than quietly discarding the rest.
  const [multiPage, setMultiPage] = useState<number | null>(null);
  const [device, setDevice] = useState("phone");
  const [scrolls, setScrolls] = useState(false);
  // Briefly lights the drop zone after a paste, so a keystroke that touched
  // nothing the user was pointing at still has a visible effect.
  const [pasteFlash, setPasteFlash] = useState(false);
  // Resolved after mount, never during render: navigator is not available on
  // the server, and branching rendered output on it is exactly the hydration
  // mismatch app/providers.tsx warns about.
  const [modKey, setModKey] = useState("Ctrl");

  const { status, timedOut, elapsedMs } = useTaskPolling(taskId);

  useEffect(() => {
    const mac = /Mac|iPhone|iPad|iPod/.test(
      navigator.userAgent || navigator.platform || "",
    );
    if (mac) setModKey("⌘");
  }, []);

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  useEffect(() => {
    if (status?.status === "complete" && assetId) {
      // Lists cached while this was still processing carry no score for it.
      refreshLibrary();
      const t = window.setTimeout(() => router.push(`/results/${assetId}`), 900);
      return () => window.clearTimeout(t);
    }
  }, [status?.status, assetId, router, refreshLibrary]);

  const accept = useCallback((chosen: File) => {
    const ext = chosen.name.split(".").pop()?.toLowerCase() ?? "";
    if (!["png", "jpg", "jpeg", "webp", "svg", "pdf"].includes(ext)) {
      toast.error("Unsupported file. Use PNG, JPG, JPEG, WEBP, SVG, or PDF.");
      return;
    }
    const limit = limitFor(ext);
    if (chosen.size > limit * 1024 * 1024) {
      toast.error(`File size exceeds the ${limit}MB limit for ${ext.toUpperCase()}.`);
      return;
    }
    setFile(chosen);
    const url = ["png", "jpg", "jpeg", "webp"].includes(ext)
      ? URL.createObjectURL(chosen)
      : null;
    setPreview(url);

    // Measure the image so we only ask about screen size when it can matter.
    // A design that already fits one screen is scored whole either way.
    setScrolls(false);
    if (url) {
      const probe = new window.Image();
      probe.onload = () => {
        const guess = probe.width > probe.height ? "desktop" : "phone";
        setDevice(guess);
        setScrolls(viewportsTall(probe.width, probe.height, guess) >= SEGMENT_TRIGGER);
      };
      probe.src = url;
    }
  }, []);

  /** A pasted screenshot is an ordinary upload; only its origin differs. */
  const acceptPasted = useCallback(
    (pasted: File) => {
      accept(pasted);
      setPasteFlash(true);
      toast.success("Screenshot pasted.");
    },
    [accept],
  );

  useEffect(() => {
    if (!pasteFlash) return;
    const t = window.setTimeout(() => setPasteFlash(false), 750);
    return () => window.clearTimeout(t);
  }, [pasteFlash]);

  // Ctrl+V anywhere on the page, rather than only inside the drop zone: after
  // taking a screenshot nobody has focused anything, and a paste target you
  // must first click is a paste target people miss.
  useEffect(() => {
    if (taskId) return; // analysis under way; the picker is gone
    const onPaste = (event: ClipboardEvent) => {
      const pasted = imageFromPaste(event);
      // No image on the clipboard means an ordinary text paste. Leave it alone
      // so pasting into a field on this page keeps working normally.
      if (!pasted) return;
      event.preventDefault();
      acceptPasted(pasted);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [taskId, acceptPasted]);

  const pasteFromClipboard = async () => {
    const outcome = await readImageFromClipboard();
    if (outcome.ok) {
      acceptPasted(outcome.file);
      return;
    }
    toast.error(
      outcome.reason === "empty"
        ? "No image on the clipboard. Take a screenshot, then try again."
        : `Your browser blocked clipboard access. Press ${modKey} + V instead.`,
    );
  };

  const start = () => {
    if (!file) return;
    setUploadPct(0);
    upload.mutate(
      {
        file,
        projectId: projectId || undefined,
        viewportDevice: scrolls ? device : undefined,
        onProgress: setUploadPct,
      },
      {
        onSuccess: (data) => {
          if (data.pages_detected > data.pages_analysed) {
            // Do not pretend a 12-screen PDF was fully analysed.
            setMultiPage(data.pages_detected);
          }
          setTaskId(data.task_id);
          setAssetId(data.asset_id);
        },
        onError: (error) => toast.error(apiErrorMessage(error, "Upload failed.")),
      },
    );
  };

  const reset = () => {
    setFile(null);
    setPreview(null);
    setTaskId(null);
    setAssetId(null);
    setUploadPct(0);
    setMultiPage(null);
  };

  const startBatch = () => {
    if (!file) return;
    setUploadPct(0);
    uploadBatch.mutate(
      { file, onProgress: setUploadPct },
      {
        onSuccess: (data) => router.push(`/batches/${data.batch_id}`),
        onError: (error) =>
          toast.error(apiErrorMessage(error, "Could not analyse every screen.")),
      },
    );
  };

  const activeStageIndex = useMemo(() => {
    if (!status) return upload.isPending ? 0 : -1;
    const idx = STAGE_ORDER.indexOf(status.stage);
    return idx === -1 ? 0 : idx;
  }, [status, upload.isPending]);

  const failed = status?.status === "failed" || timedOut;
  const isPdf = Boolean(file?.name.toLowerCase().endsWith(".pdf"));

  return (
    <div className="mx-auto max-w-[46rem] space-y-8">
      <Reveal>
        <div className="text-center">
          <Eyebrow>Upload</Eyebrow>
          <h1 className="mt-5 font-display text-[2.2rem] font-bold tracking-[-0.028em] sm:text-[2.6rem]">
            Upload UI mockup
          </h1>
          <p className="mx-auto mt-3 max-w-md text-[14.5px] leading-relaxed text-[var(--color-muted)]">
            Prepare your design assets for attention analysis.
          </p>
        </div>
      </Reveal>

      <AnimatePresence mode="wait">
        {!taskId ? (
          <motion.div
            key="picker"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20, filter: "blur(6px)" }}
            transition={{ duration: 0.5, ease: EASE }}
          >
            <Bezel>
              <div className="p-6 sm:p-8">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    const dropped = e.dataTransfer.files?.[0];
                    if (dropped) accept(dropped);
                  }}
                  onClick={() => inputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
                  }}
                  className={cn(
                    "flex cursor-pointer flex-col items-center justify-center rounded-[1.5rem]",
                    "border-2 border-dashed px-6 py-14 text-center",
                    "transition-all duration-500 ease-[cubic-bezier(0.32,0.72,0,1)]",
                    dragging || pasteFlash
                      ? "scale-[1.015] border-indigo-500 bg-indigo-50/70 shadow-[var(--shadow-glow)] dark:bg-indigo-500/10"
                      : "border-[var(--color-hairline-strong)] bg-[var(--color-surface-2)] hover:border-indigo-400",
                  )}
                >
                  <motion.span
                    animate={{ scale: dragging ? 1.12 : 1, y: dragging ? -4 : 0 }}
                    transition={{ duration: 0.45, ease: EASE }}
                    className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--color-surface)] text-indigo-600 shadow-[var(--shadow-ambient)]"
                  >
                    <UploadCloud size={26} strokeWidth={1.5} />
                  </motion.span>

                  <p className="mt-6 font-display text-[17px] font-semibold">
                    Drop a mockup, or paste a screenshot
                  </p>
                  <p className="mt-1.5 text-[13px] text-[var(--color-muted)]">
                    Files are processed securely.{" "}
                    <span className="font-medium text-indigo-600 dark:text-indigo-300">or browse files</span>
                  </p>

                  <input
                    ref={inputRef}
                    type="file"
                    accept={ACCEPT}
                    className="hidden"
                    onChange={(e) => {
                      const chosen = e.target.files?.[0];
                      if (chosen) accept(chosen);
                      e.target.value = "";
                    }}
                  />
                </div>

                {/* Sits outside the drop zone: nested inside it, every click
                    would bubble up and open the file dialog as well. */}
                <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
                  <button
                    type="button"
                    onClick={pasteFromClipboard}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-xl px-3.5 py-2 pointer-coarse:min-h-10",
                      "text-[13px] font-medium text-[var(--color-ink)]",
                      "bg-[var(--color-surface-2)] ring-1 ring-[var(--color-hairline)]",
                      "transition-colors duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]",
                      "hover:text-indigo-600 hover:ring-indigo-400",
                    )}
                  >
                    <ClipboardPaste size={15} strokeWidth={1.5} />
                    Paste screenshot
                  </button>
                  {/* A keyboard shortcut means nothing on a phone. */}
                  <p className="text-[12px] text-[var(--color-muted)] pointer-coarse:hidden">
                    or press{" "}
                    <kbd className="rounded-md bg-[var(--color-surface-2)] px-1.5 py-0.5 font-sans text-[11px] font-medium ring-1 ring-[var(--color-hairline)]">
                      {modKey}
                    </kbd>{" "}
                    <kbd className="rounded-md bg-[var(--color-surface-2)] px-1.5 py-0.5 font-sans text-[11px] font-medium ring-1 ring-[var(--color-hairline)]">
                      V
                    </kbd>{" "}
                    anywhere on this page
                  </p>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[12px] text-[var(--color-muted)]">
                    Supported: <span className="font-medium">PNG, JPG, WEBP, SVG, PDF</span>{" "}
                    · Max size: <span className="font-medium">{MAX_MB}MB</span>, or{" "}
                    <span className="font-medium">{MAX_PDF_MB}MB</span> for a PDF
                  </p>
                </div>

                <AnimatePresence>
                  {file ? (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.45, ease: EASE }}
                      className="overflow-hidden"
                    >
                      <p className="mt-7 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-faint)]">
                        Selected asset
                      </p>
                      <div className="mt-3 flex items-center gap-4 rounded-2xl bg-[var(--color-surface-2)] p-3.5 ring-1 ring-[var(--color-hairline)]">
                        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-[var(--color-shell)]">
                          {preview ? (
                            <Image
                              src={preview}
                              alt=""
                              fill
                              unoptimized
                              className="object-cover"
                              onError={() => setPreview(null)}
                            />
                          ) : (
                            <span className="flex h-full items-center justify-center text-[var(--color-faint)]">
                              <FileImage size={20} strokeWidth={1.5} />
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13.5px] font-medium">{file.name}</p>
                          <p className="tabular mt-0.5 text-[12px] text-[var(--color-muted)]">
                            {formatBytes(Math.round(file.size / 1024))}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label="Remove file"
                          onClick={reset}
                          className="rounded-lg p-2 text-[var(--color-faint)] transition-colors hover:text-red-500 pointer-coarse:p-3"
                        >
                          <X size={16} strokeWidth={1.5} />
                        </button>
                      </div>

                      {projectData && projectData.projects.length > 0 ? (
                        <div className="mt-4">
                          <label
                            htmlFor="project"
                            className="text-[12px] font-medium text-[var(--color-ink)]"
                          >
                            Project (optional)
                          </label>
                          <Select
                            id="project"
                            value={projectId}
                            onChange={(e) => setProjectId(e.target.value)}
                            wrapperClassName="mt-2"
                          >
                            <option value="">My Uploads (default)</option>
                            {projectData.projects.map((p) => (
                              <option key={p.project_id} value={p.project_id}>
                                {p.title}
                              </option>
                            ))}
                          </Select>
                        </div>
                      ) : null}
                    </motion.div>
                  ) : null}
                </AnimatePresence>

                {/* Only asked when the design is longer than one screen -- for a
                    single screen the answer changes nothing. */}
                {scrolls ? (
                  <div className="mt-6 rounded-2xl bg-[var(--color-surface-2)] p-4 ring-1 ring-[var(--color-hairline)]">
                    <p className="text-[13px] font-medium text-[var(--color-ink)]">
                      This design is longer than one screen
                    </p>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-muted)]">
                      Nobody sees it all at once, so we score one screenful at a
                      time and average the results. Which screen should we assume?
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {Object.keys(VIEWPORT_ASPECTS).map((key) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setDevice(key)}
                          className={cn(
                            "rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors",
                            device === key
                              ? "bg-indigo-600 text-white"
                              : "bg-[var(--color-surface)] text-[var(--color-muted)] ring-1 ring-[var(--color-hairline)] hover:text-[var(--color-ink)]",
                          )}
                        >
                          {DEVICE_LABELS[key]}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {file && file.name.toLowerCase().endsWith(".pdf") ? (
                  <div className="mt-6 flex items-start gap-3 rounded-2xl bg-indigo-50/70 p-4 ring-1 ring-indigo-200 dark:bg-indigo-500/10 dark:ring-indigo-400/20">
                    <Layers
                      size={17}
                      strokeWidth={1.5}
                      className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-300"
                    />
                    <div>
                      <p className="text-[13px] font-medium text-[var(--color-ink)]">
                        Is this a multi-screen export?
                      </p>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-muted)]">
                        A PDF exported from Figma often holds a whole flow.
                        &ldquo;Analyse every screen&rdquo; scores each one, reviews the
                        whole journey in a single AI request, and saves the flow as
                        its own project.
                      </p>
                    </div>
                  </div>
                ) : null}

                <div className="mt-7 flex flex-col gap-3 sm:flex-row">
                  <Button
                    size="lg"
                    variant={isPdf ? "outline" : "primary"}
                    className="w-full"
                    disabled={!file || upload.isPending || uploadBatch.isPending}
                    onClick={start}
                    trailingIcon={<ArrowRight size={16} strokeWidth={1.5} />}
                  >
                    {upload.isPending
                      ? `Uploading ${uploadPct}%`
                      : isPdf
                        ? "Analyse first screen"
                        : "Analyse mockup"}
                  </Button>

                  {isPdf ? (
                    <Button
                      size="lg"
                      variant="primary"
                      className="w-full"
                      disabled={upload.isPending || uploadBatch.isPending}
                      onClick={startBatch}
                      trailingIcon={<Layers size={15} strokeWidth={1.5} />}
                    >
                      {uploadBatch.isPending
                        ? `Uploading ${uploadPct}%`
                        : "Analyse every screen"}
                    </Button>
                  ) : null}
                </div>
              </div>
            </Bezel>
          </motion.div>
        ) : (
          <motion.div
            key="progress"
            initial={{ opacity: 0, y: 24, filter: "blur(8px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.6, ease: EASE }}
          >
            <Bezel>
              <div className="p-7 sm:p-9">
                <div className="flex items-center gap-4">
                  <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-2xl bg-[var(--color-shell)]">
                    {preview ? (
                      <Image src={preview} alt="" fill unoptimized className="object-cover" />
                    ) : (
                      <span className="flex h-full items-center justify-center text-[var(--color-faint)]">
                        <FileImage size={22} strokeWidth={1.5} />
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate font-display text-[17px] font-semibold">
                      {file?.name ?? "Analysing mockup"}
                    </h2>
                    <p className="tabular mt-1 text-[12.5px] text-[var(--color-muted)]">
                      {failed
                        ? "Analysis did not finish"
                        : status?.status === "complete"
                          ? "Complete, opening results…"
                          : `Working… ${Math.round(elapsedMs / 1000)}s elapsed`}
                    </p>
                  </div>
                </div>

                <ol className="mt-8 space-y-1">
                  {STAGE_ORDER.filter((s) => s !== "complete").map((stage, i) => {
                    const done = activeStageIndex > i || status?.status === "complete";
                    const current = activeStageIndex === i && status?.status !== "complete";
                    return (
                      <li
                        key={stage}
                        className={cn(
                          "flex items-center gap-3 rounded-xl px-3 py-3 transition-colors duration-500",
                          current && "bg-indigo-50/70 dark:bg-indigo-500/10",
                        )}
                      >
                        <span
                          className={cn(
                            "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                            "transition-all duration-500 ease-[cubic-bezier(0.32,0.72,0,1)]",
                            done
                              ? "bg-emerald-500 text-white"
                              : current
                                ? "bg-indigo-600 text-white"
                                : "bg-[var(--color-shell)] text-[var(--color-faint)]",
                          )}
                        >
                          {done ? (
                            <Check size={14} strokeWidth={2.5} />
                          ) : current ? (
                            <Loader2 size={14} strokeWidth={2} className="animate-spin" />
                          ) : (
                            <span className="tabular text-[11px]">{i + 1}</span>
                          )}
                        </span>
                        <span
                          className={cn(
                            "text-[13.5px] transition-colors duration-500",
                            done || current
                              ? "font-medium text-[var(--color-ink)]"
                              : "text-[var(--color-faint)]",
                          )}
                        >
                          {STAGE_LABELS[stage]}
                        </span>
                      </li>
                    );
                  })}
                </ol>

                {multiPage && multiPage > 1 ? (
                  <div className="mt-6 flex items-start gap-3 rounded-2xl bg-amber-50 p-4 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:ring-amber-400/20">
                    <Layers
                      size={17}
                      strokeWidth={1.5}
                      className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
                    />
                    <div>
                      <p className="text-[13px] font-medium text-amber-900 dark:text-amber-200">
                        This PDF has {multiPage} screens. Only the first was analysed.
                      </p>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-amber-800/90 dark:text-amber-200/80">
                        Score all {multiPage} together and review the whole journey in
                        one AI request.
                      </p>
                      {/* The file is still staged, so this is one click, not a
                          re-pick and a second wait. */}
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-3"
                        disabled={uploadBatch.isPending}
                        onClick={startBatch}
                      >
                        {uploadBatch.isPending
                          ? `Uploading ${uploadPct}%`
                          : `Analyse all ${multiPage} screens`}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {failed ? (
                  <div className="mt-7 flex items-start gap-3 rounded-2xl bg-red-50 p-4 ring-1 ring-red-200 dark:bg-red-500/10 dark:ring-red-400/20">
                    <AlertCircle
                      size={18}
                      strokeWidth={1.5}
                      className="mt-0.5 shrink-0 text-red-600 dark:text-red-400"
                    />
                    <div>
                      <p className="text-[13.5px] font-medium text-red-800 dark:text-red-300">
                        {timedOut
                          ? "This is taking longer than expected."
                          : (status?.error ?? "Analysis failed.")}
                      </p>
                      <Button size="sm" variant="outline" className="mt-3" onClick={reset}>
                        Try another upload
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            </Bezel>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function UploadPage() {
  return (
    <Suspense fallback={<div className="h-96" />}>
      <UploadFlow />
    </Suspense>
  );
}
