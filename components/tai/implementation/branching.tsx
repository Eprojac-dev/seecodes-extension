"use client";

import React, { useState } from "react";
import {
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  FileEdit,
  GitBranch,
  GitCommitHorizontal,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { DiffView } from "@/components/tai/implementation/diff-view";
import type { TaiBranchPoint, TaiChatMessage } from "@/components/tai/types";

export function BranchIndicator({
  branchPoint,
  onSwitchBranch,
}: {
  branchPoint: TaiBranchPoint;
  onSwitchBranch: (branchIndex: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mx-auto max-w-3xl my-4">
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-border" />
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className={cn(
            "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition-colors",
            "border-accent/30 bg-accent/5 text-accent hover:bg-accent/10"
          )}
        >
          <GitBranch className="h-3 w-3" />
          <span className="font-medium">
            {branchPoint.branches.length} hidden{" "}
            {branchPoint.branches.length === 1 ? "branch" : "branches"}
          </span>
          <ChevronDown
            className={cn("h-3 w-3 transition-transform", expanded && "rotate-180")}
          />
        </button>
        <div className="h-px flex-1 bg-border" />
      </div>

      {expanded && (
        <div className="mt-2 space-y-1.5 rounded-xl border border-accent/20 bg-card p-3 animate-in fade-in-0 slide-in-from-top-2">
          <p className="mb-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Discarded branches (click to restore)
          </p>
          {branchPoint.branches.map((branch, idx) => (
            <button
              key={branch.id}
              type="button"
              onClick={() => onSwitchBranch(idx)}
              className="flex w-full items-center gap-3 rounded-lg border border-border bg-muted/30 p-2.5 text-left transition-colors hover:border-accent/40 hover:bg-accent/5"
            >
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-accent/30 bg-accent/10">
                <GitBranch className="h-3.5 w-3.5 text-accent" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {branch.label}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {branch.messages.length}{" "}
                    {branch.messages.length === 1 ? "message" : "messages"}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {branch.messages[0]?.content.slice(0, 80)}...
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] text-muted-foreground">
                  {new Date(branch.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
                <RotateCcw className="h-3 w-3 text-accent" />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function CodeChangeMessage({
  message,
  restoredToId,
  onRestore,
}: {
  message: TaiChatMessage;
  restoredToId: string | null;
  onRestore: () => void;
}) {
  const [showDiff, setShowDiff] = useState(false);

  return (
    <div className="group/msg mx-auto max-w-3xl my-4">
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-border" />
        <div className="flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/5 px-3 py-1.5">
          <div className="flex h-5 w-5 items-center justify-center rounded-full bg-amber-500/20">
            <FileEdit className="h-3 w-3 text-amber-600" />
          </div>
          <span className="text-xs font-medium text-amber-700">
            Manual code change
          </span>
          <span className="text-[10px] text-amber-600/60">
            {new Date(message.timestamp).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
          {message.diffs && (
            <span className="text-[10px] text-muted-foreground">
              {message.diffs.length}{" "}
              {message.diffs.length === 1 ? "file" : "files"}
            </span>
          )}
        </div>
        <div className="h-px flex-1 bg-border" />
      </div>

      <div className="mt-2 rounded-xl border border-amber-500/20 bg-card p-3">
        <p className="text-sm text-foreground">{message.content}</p>

        <div className="mt-2 flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs bg-transparent"
            onClick={() => setShowDiff(!showDiff)}
          >
            {showDiff ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            {showDiff ? "Hide diff" : "View diff"}
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className={cn(
                  "h-7 gap-1.5 text-xs bg-transparent",
                  restoredToId === message.id && "border-emerald-500 text-emerald-600"
                )}
                onClick={onRestore}
              >
                {restoredToId === message.id ? (
                  <>
                    <Check className="h-3 w-3" />
                    Restored
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-3 w-3" />
                    Restore to this state
                  </>
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Revert project to this point. Later messages will be saved as a
              branch.
            </TooltipContent>
          </Tooltip>
          {message.snapshotId && (
            <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <GitCommitHorizontal className="h-2.5 w-2.5" />
              {message.snapshotId.slice(0, 8)}
            </span>
          )}
        </div>

        {showDiff && message.diffs && <DiffView diffs={message.diffs} readOnly />}
      </div>
    </div>
  );
}
