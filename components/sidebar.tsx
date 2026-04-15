"use client";

import { useState, useEffect } from "react";
import {
  Sparkles,
  ChevronRight,
  ChevronLeft,
  Undo2,
  Type,
  Wand2,
  MousePointer,
  Link,
  List,
  Table,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  useHistoryStore,
  formatRelativeTime,
  type HistoryItemType,
} from "@/lib/history-store";

interface SidebarProps {
  onUndoToContent?: (content: string) => void;
}

function getIconForAction(type: HistoryItemType, action: string) {
  if (type === "ai-task") {
    return <Wand2 className="h-3.5 w-3.5" />;
  }
  if (type === "quick-action") {
    switch (action.toLowerCase()) {
      case "add link":
      case "link":
        return <Link className="h-3.5 w-3.5" />;
      case "insert table":
      case "table":
        return <Table className="h-3.5 w-3.5" />;
      case "add list":
      case "list":
        return <List className="h-3.5 w-3.5" />;
      default:
        return <MousePointer className="h-3.5 w-3.5" />;
    }
  }
  return <Type className="h-3.5 w-3.5" />;
}

function getTypeColor(type: HistoryItemType) {
  switch (type) {
    case "ai-task":
      return "text-accent bg-accent/10 border-accent/20";
    case "quick-action":
      return "text-emerald-500 bg-emerald-500/10 border-emerald-500/20";
    case "user-edit":
      return "text-muted-foreground bg-muted/50 border-border";
  }
}

function getTypeLabel(type: HistoryItemType) {
  switch (type) {
    case "ai-task":
      return "AI";
    case "quick-action":
      return "Action";
    case "user-edit":
      return "Edit";
  }
}

export function Sidebar({ onUndoToContent }: SidebarProps) {
  const [isExpanded, setIsExpanded] = useState(true);
  const { items, undoItem } = useHistoryStore();
  const [, setForceUpdate] = useState(0);

  // Update timestamps every minute
  useEffect(() => {
    const interval = setInterval(() => {
      setForceUpdate((n) => n + 1);
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  const handleUndo = (id: string) => {
    const content = undoItem(id);
    if (content && onUndoToContent) {
      onUndoToContent(content);
    }
  };

  const recentItems = items.slice(0, 5);
  const olderItems = items.slice(5);

  const aiCount = items.filter((i) => i.type === "ai-task").length;
  const actionCount = items.filter((i) => i.type === "quick-action").length;
  const editCount = items.filter((i) => i.type === "user-edit").length;

  return (
    <TooltipProvider delayDuration={0}>
      <div
        className={cn(
          "flex flex-col border-r border-border bg-sidebar transition-all duration-300",
          isExpanded ? "w-72" : "w-12"
        )}
      >
        {/* Header */}
        <div className="flex h-12 items-center justify-between border-b border-sidebar-border px-3">
          {isExpanded && (
            <div className="flex items-center gap-2">
              <div className="flex h-6 w-6 items-center justify-center rounded bg-accent/20">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
              </div>
              <span className="text-sm font-medium text-sidebar-foreground">
                History
              </span>
            </div>
          )}
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsExpanded(!isExpanded)}
              className="h-7 w-7 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
            >
              {isExpanded ? (
                <ChevronLeft className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </Button>
          </div>
        </div>

        {/* History List */}
        <div className="flex-1 overflow-y-auto">
          {isExpanded ? (
            <div className="p-2">
              {items.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted">
                    <Type className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    No changes yet
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground/60">
                    Your edits will appear here
                  </p>
                </div>
              ) : (
                <>
                  {/* Recent section */}
                  {recentItems.length > 0 && (
                    <div className="mb-3">
                      <div className="mb-2 px-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        Recent (Undoable)
                      </div>
                      <div className="space-y-1">
                        {recentItems.map((item) => (
                          <div
                            key={item.id}
                            className="group relative flex items-start gap-2 rounded-md px-2 py-2 transition-colors hover:bg-sidebar-accent/50"
                          >
                            <div
                              className={cn(
                                "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded border",
                                getTypeColor(item.type)
                              )}
                            >
                              {getIconForAction(item.type, item.action)}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-medium text-sidebar-foreground">
                                  {item.action}
                                </span>
                                <span
                                  className={cn(
                                    "rounded px-1 py-0.5 text-[9px] font-medium uppercase",
                                    getTypeColor(item.type)
                                  )}
                                >
                                  {getTypeLabel(item.type)}
                                </span>
                              </div>
                              <p className="truncate text-xs text-muted-foreground">
                                {item.detail}
                              </p>
                              <span className="text-[10px] text-muted-foreground/60">
                                {formatRelativeTime(item.timestamp)}
                              </span>
                            </div>

                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100"
                                  onClick={() => handleUndo(item.id)}
                                >
                                  <Undo2 className="h-3.5 w-3.5" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="right">
                                Undo this change
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Older section */}
                  {olderItems.length > 0 && (
                    <div>
                      <div className="mb-2 px-2 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                        Older
                      </div>
                      <div className="space-y-1">
                        {olderItems.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-start gap-2 rounded-md px-2 py-2 opacity-60 transition-colors hover:bg-sidebar-accent/30 hover:opacity-80"
                          >
                            <div
                              className={cn(
                                "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded border",
                                getTypeColor(item.type)
                              )}
                            >
                              {getIconForAction(item.type, item.action)}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-medium text-sidebar-foreground">
                                  {item.action}
                                </span>
                                <span
                                  className={cn(
                                    "rounded px-1 py-0.5 text-[9px] font-medium uppercase",
                                    getTypeColor(item.type)
                                  )}
                                >
                                  {getTypeLabel(item.type)}
                                </span>
                              </div>
                              <p className="truncate text-xs text-muted-foreground">
                                {item.detail}
                              </p>
                              <span className="text-[10px] text-muted-foreground/60">
                                {formatRelativeTime(item.timestamp)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            /* Collapsed view */
            <div className="flex flex-col items-center gap-1 p-1 pt-2">
              {/* Expand button in collapsed */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setIsExpanded(true)}
                    className="h-8 w-8 text-muted-foreground hover:bg-sidebar-accent"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">Expand sidebar</TooltipContent>
              </Tooltip>

              <div className="my-1 h-px w-6 bg-border" />

              {items.slice(0, 8).map((item) => (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>
                    <div
                      className={cn(
                        "flex h-8 w-8 cursor-pointer items-center justify-center rounded border transition-colors hover:brightness-125",
                        getTypeColor(item.type)
                      )}
                      onClick={() => {
                        if (items.indexOf(item) < 5) {
                          handleUndo(item.id);
                        }
                      }}
                    >
                      {getIconForAction(item.type, item.action)}
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="right" className="max-w-48">
                    <div className="font-medium">{item.action}</div>
                    <div className="text-xs text-muted-foreground">
                      {item.detail}
                    </div>
                    <div className="mt-1 text-[10px] text-muted-foreground/60">
                      {formatRelativeTime(item.timestamp)}
                    </div>
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          )}
        </div>

        {/* Footer stats */}
        {isExpanded && items.length > 0 && (
          <div className="border-t border-sidebar-border p-3">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1">
                  <Wand2 className="h-3 w-3 text-accent" />
                  {aiCount} AI
                </span>
                <span className="flex items-center gap-1">
                  <MousePointer className="h-3 w-3 text-emerald-500" />
                  {actionCount} Actions
                </span>
                <span className="flex items-center gap-1">
                  <Type className="h-3 w-3" />
                  {editCount} Edits
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

