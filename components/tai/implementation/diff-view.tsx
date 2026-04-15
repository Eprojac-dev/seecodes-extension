"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  FileCode,
  FileEdit,
  Minus,
  Plus,
  X,
  CheckCircle2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { TaiFileDiff } from "@/components/tai/types";

interface DiffViewProps {
  diffs: TaiFileDiff[];
  onApplyHunk?: (fileId: string, hunkId: string) => void;
  onRejectHunk?: (fileId: string, hunkId: string) => void;
  onApplyFile?: (fileId: string) => void;
  onRejectFile?: (fileId: string) => void;
  onApplyAll?: () => void;
  onRejectAll?: () => void;
  readOnly?: boolean;
}

export function DiffView({
  diffs,
  onApplyHunk,
  onRejectHunk,
  onApplyFile,
  onRejectFile,
  onApplyAll,
  onRejectAll,
  readOnly,
}: DiffViewProps) {
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(
    new Set(diffs.map((d) => d.id))
  );
  const [collapsed, setCollapsed] = useState(false);

  const totalHunks = useMemo(
    () => diffs.reduce((acc, d) => acc + (d.hunks?.length || 0), 0),
    [diffs]
  );
  const appliedHunks = useMemo(
    () =>
      diffs.reduce(
        (acc, d) => acc + d.hunks.filter((h) => h.applied).length,
        0
      ),
    [diffs]
  );
  const rejectedHunks = useMemo(
    () =>
      diffs.reduce(
        (acc, d) => acc + d.hunks.filter((h) => h.rejected).length,
        0
      ),
    [diffs]
  );

  const allResolved = totalHunks > 0 && appliedHunks + rejectedHunks === totalHunks;
  const prevAllResolved = useRef(allResolved);

  useEffect(() => {
    if (allResolved && !prevAllResolved.current) {
      setCollapsed(true);
    }
    prevAllResolved.current = allResolved;
  }, [allResolved]);

  const toggleExpanded = (id: string) => {
    setExpandedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const getStatusColor = (status: TaiFileDiff["status"]) => {
    switch (status) {
      case "added":
        return "text-emerald-500";
      case "modified":
        return "text-amber-500";
      case "deleted":
        return "text-red-500";
      default:
        return "text-muted-foreground";
    }
  };

  const getStatusIcon = (status: TaiFileDiff["status"]) => {
    switch (status) {
      case "added":
        return Plus;
      case "modified":
        return FileEdit;
      case "deleted":
        return Minus;
      default:
        return FileCode;
    }
  };

  return (
    <div className="mt-4 rounded-lg border border-border bg-muted/30 overflow-hidden">
      <div
        className={cn(
          "flex items-center justify-between border-b border-border bg-card px-4 py-2.5",
          allResolved && "cursor-pointer hover:bg-muted/50"
        )}
        onClick={allResolved ? () => setCollapsed((c) => !c) : undefined}
      >
        <div className="flex items-center gap-3">
          <div
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-md",
              allResolved ? "bg-emerald-500/10" : "bg-accent/10"
            )}
          >
            {allResolved ? (
              <CheckCheck className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <FileCode className="h-3.5 w-3.5 text-accent" />
            )}
          </div>
          <span className="text-sm font-semibold">
            {readOnly ? "Changes Made" : "Proposed Changes"}
          </span>
          <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {diffs.length} {diffs.length === 1 ? "file" : "files"}
          </span>
          {!readOnly && totalHunks > 0 && (
            <div className="flex items-center gap-2 text-[10px]">
              {appliedHunks > 0 && (
                <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-emerald-600">
                  {appliedHunks} accepted
                </span>
              )}
              {rejectedHunks > 0 && (
                <span className="rounded-full bg-red-500/20 px-1.5 py-0.5 text-red-500">
                  {rejectedHunks} rejected
                </span>
              )}
              {totalHunks - appliedHunks - rejectedHunks > 0 && (
                <span className="text-muted-foreground">
                  {totalHunks - appliedHunks - rejectedHunks} pending
                </span>
              )}
            </div>
          )}
          {allResolved && collapsed && (
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
          )}
          {allResolved && !collapsed && (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          )}
        </div>
        {!readOnly && !collapsed && (
          <div className="flex items-center gap-1.5">
            {onRejectAll && !allResolved && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs bg-transparent border-red-500/30 text-red-500 hover:bg-red-500/10 hover:text-red-500"
                onClick={onRejectAll}
              >
                <Ban className="h-3.5 w-3.5" />
                Decline All
              </Button>
            )}
            {onApplyAll && (
              <Button
                size="sm"
                className="h-7 gap-1.5 text-xs"
                onClick={onApplyAll}
                disabled={allResolved}
              >
                {allResolved ? (
                  <>
                    <CheckCheck className="h-3.5 w-3.5" />
                    All Resolved
                  </>
                ) : (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    Accept All
                  </>
                )}
              </Button>
            )}
          </div>
        )}
      </div>

      {!collapsed && (
        <div className="divide-y divide-border">
          {diffs.map((diff) => {
            const StatusIcon = getStatusIcon(diff.status);
            const isExpanded = expandedFiles.has(diff.id);
            const fileFullyApplied = diff.hunks.every((h) => h.applied);
            const fileFullyRejected = diff.hunks.every((h) => h.rejected);
            const fileResolved = diff.hunks.every((h) => h.applied || h.rejected);

            return (
              <div key={diff.id} className={cn(fileFullyRejected && "opacity-40")}>
                <div
                  className="flex cursor-pointer items-center justify-between px-4 py-2 hover:bg-muted/50 transition-colors"
                  onClick={() => toggleExpanded(diff.id)}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <ChevronRight
                      className={cn(
                        "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                        isExpanded && "rotate-90"
                      )}
                    />
                    <StatusIcon
                      className={cn("h-4 w-4 shrink-0", getStatusColor(diff.status))}
                    />
                    <span className="truncate text-sm font-mono">
                      {diff.filePath}
                    </span>
                    <div className="flex items-center gap-2 text-xs shrink-0">
                      {diff.additions > 0 && (
                        <span className="text-emerald-500">+{diff.additions}</span>
                      )}
                      {diff.deletions > 0 && (
                        <span className="text-red-500">-{diff.deletions}</span>
                      )}
                    </div>
                    {fileFullyApplied && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    )}
                    {fileFullyRejected && (
                      <Ban className="h-3.5 w-3.5 shrink-0 text-red-400" />
                    )}
                  </div>
                  {!readOnly && !fileResolved && (
                    <div className="flex items-center gap-1 shrink-0">
                      {onRejectFile && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 gap-1 text-xs text-red-500 hover:bg-red-500/10 hover:text-red-500 shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRejectFile(diff.id);
                          }}
                        >
                          <X className="h-3 w-3" />
                          Decline
                        </Button>
                      )}
                      {onApplyFile && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 gap-1 text-xs bg-transparent shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            onApplyFile(diff.id);
                          }}
                        >
                          <Check className="h-3 w-3" />
                          Accept
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {isExpanded && (
                  <div className="border-t border-border bg-background">
                    {diff.hunks.map((hunk) => {
                      const isHunkResolved = hunk.applied || hunk.rejected;

                      return (
                        <div
                          key={hunk.id}
                          className={cn(
                            "font-mono text-xs",
                            hunk.rejected && "opacity-30",
                            hunk.applied && "border-l-2 border-emerald-500"
                          )}
                        >
                          <div className="flex items-center justify-between bg-accent/5 border-b border-border/50 px-4 py-1.5">
                            <span className="text-accent/60 font-mono text-[10px]">
                              @@ -{hunk.oldStart},... +{hunk.newStart},... @@
                            </span>
                            {!readOnly && !isHunkResolved && (
                              <div className="flex items-center gap-1">
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-5 w-5 text-emerald-600 hover:bg-emerald-500/20 hover:text-emerald-600"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onApplyHunk?.(diff.id, hunk.id);
                                      }}
                                    >
                                      <Check className="h-3 w-3" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>Accept hunk</TooltipContent>
                                </Tooltip>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-5 w-5 text-red-500 hover:bg-red-500/20 hover:text-red-500"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onRejectHunk?.(diff.id, hunk.id);
                                      }}
                                    >
                                      <X className="h-3 w-3" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>Reject hunk</TooltipContent>
                                </Tooltip>
                              </div>
                            )}
                            {hunk.applied && (
                              <span className="flex items-center gap-1 text-[10px] text-emerald-600">
                                <Check className="h-2.5 w-2.5" /> Accepted
                              </span>
                            )}
                            {hunk.rejected && (
                              <span className="flex items-center gap-1 text-[10px] text-red-400">
                                <X className="h-2.5 w-2.5" /> Rejected
                              </span>
                            )}
                          </div>
                          <div className="overflow-x-auto">
                            {hunk.lines.map((line, lineIdx) => (
                              <div
                                key={lineIdx}
                                className={cn(
                                  "flex",
                                  line.type === "addition" && "bg-emerald-950/30",
                                  line.type === "deletion" && "bg-red-950/30",
                                  line.type === "context" && "bg-background"
                                )}
                              >
                                <div
                                  className={cn(
                                    "flex w-20 shrink-0 select-none text-muted-foreground/60",
                                    line.type === "addition" && "bg-emerald-950/40",
                                    line.type === "deletion" && "bg-red-950/40"
                                  )}
                                >
                                  <span
                                    className={cn(
                                      "w-10 px-2 text-right border-r border-border/50",
                                      line.type === "deletion" && "text-red-400/70"
                                    )}
                                  >
                                    {line.oldLineNumber || ""}
                                  </span>
                                  <span
                                    className={cn(
                                      "w-10 px-2 text-right border-r border-border/50",
                                      line.type === "addition" && "text-emerald-400/70"
                                    )}
                                  >
                                    {line.newLineNumber || ""}
                                  </span>
                                </div>
                                <div
                                  className={cn(
                                    "w-6 shrink-0 text-center select-none font-bold",
                                    line.type === "addition" && "text-emerald-400",
                                    line.type === "deletion" && "text-red-400"
                                  )}
                                >
                                  {line.type === "addition" && "+"}
                                  {line.type === "deletion" && "-"}
                                </div>
                                <pre
                                  className={cn(
                                    "flex-1 px-2 py-0.5 whitespace-pre",
                                    line.type === "addition" && "text-emerald-300",
                                    line.type === "deletion" &&
                                      "text-red-300 line-through decoration-red-500/30"
                                  )}
                                >
                                  {line.content}
                                </pre>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
