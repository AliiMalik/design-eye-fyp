"use client";

import { FolderPlus, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { Bezel } from "@/components/ui/bezel";
import { Button } from "@/components/ui/button";
import { Badge, Input } from "@/components/ui/primitives";
import { useCreateProject, useProjects } from "@/hooks/use-api";

const COLLAPSED = 5;

/** Links to every project, plus the form that adds one. */
export function ProjectBar() {
  const { data } = useProjects(1, 100);
  const create = useCreateProject();

  const [expanded, setExpanded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  const projects = data?.projects ?? [];
  const shown = expanded ? projects : projects.slice(0, COLLAPSED);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim() || create.isPending) return;
    create.mutate(
      { title: title.trim(), description: description.trim() || undefined },
      {
        onSuccess: () => {
          toast.success("Project created.");
          setTitle("");
          setDescription("");
          setCreating(false);
        },
        onError: () => toast.error("Could not create the project."),
      },
    );
  };

  return (
    <Bezel>
      <div className="p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span className="text-[12px] font-medium text-[var(--color-muted)]">
              Projects:
            </span>
            {shown.map((p) => (
              <Link
                key={p.project_id}
                href={`/projects/${p.project_id}`}
                className="min-w-0 max-w-full"
              >
                <Badge tone="indigo" className="max-w-full">
                  <span className="truncate">{p.title}</span> · {p.asset_count}
                </Badge>
              </Link>
            ))}
            {/* This bar holds the only links to a project, so the rest must stay
                reachable from it. */}
            {projects.length > COLLAPSED ? (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
                className="text-[12px] font-medium text-indigo-600 hover:underline pointer-coarse:min-h-10 dark:text-indigo-300"
              >
                {expanded ? "Show fewer" : `Show all ${projects.length}`}
              </button>
            ) : null}
            {data && projects.length === 0 ? (
              <span className="text-[12px] text-[var(--color-faint)]">none yet</span>
            ) : null}
          </div>
          <Button size="sm" variant="outline" onClick={() => setCreating((v) => !v)}>
            <FolderPlus size={14} strokeWidth={1.5} />
            {creating ? "Cancel" : "New project"}
          </Button>
        </div>

        {creating ? (
          <form
            onSubmit={submit}
            className="mt-5 grid gap-3 sm:grid-cols-[1fr_1.4fr_auto]"
          >
            <Input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Project title"
              aria-label="Project title"
              maxLength={160}
            />
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Description (optional)"
              aria-label="Project description"
              maxLength={1000}
            />
            <Button type="submit" disabled={!title.trim() || create.isPending}>
              <Plus size={15} strokeWidth={1.5} />
              Create
            </Button>
          </form>
        ) : null}
      </div>
    </Bezel>
  );
}
