"use client";

import React, { useState, useMemo } from "react";
import {
  ChevronRight,
  File,
  FileCode,
  FileJson,
  FileType,
  Folder,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";

export interface ContextFile {
  name: string;
  path: string;
  ext: string;
  included: boolean;
  ignored: boolean;
  aiSuggested?: boolean;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "folder";
  ext?: string;
  included?: boolean;
  ignored?: boolean;
  aiSuggested?: boolean;
  children?: FileTreeNode[];
}

export function buildFileTree(files: ContextFile[]): FileTreeNode[] {
  const root: FileTreeNode[] = [];

  for (const file of files) {
    const parts = file.path.split("/");
    let currentLevel = root;

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      const currentPath = parts.slice(0, i + 1).join("/");
      let existing = currentLevel.find((n) => n.name === part);

      if (isFile) {
        if (!existing) {
          currentLevel.push({
            name: part,
            path: file.path,
            type: "file",
            ext: file.ext,
            included: file.included,
            ignored: file.ignored,
            aiSuggested: file.aiSuggested,
          });
        }
      } else {
        if (!existing) {
          existing = {
            name: part,
            path: currentPath,
            type: "folder",
            children: [],
          };
          currentLevel.push(existing);
        }
        if (existing.children) {
          currentLevel = existing.children;
        }
      }
    }
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] =>
    nodes
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((node) => {
        if (node.type === "folder" && node.children) {
          return { ...node, children: sortNodes(node.children) };
        }
        return node;
      });

  return sortNodes(root);
}

function hasAiChild(node: FileTreeNode): boolean {
  if (!node.children) return false;
  return node.children.some(
    (child) => child.aiSuggested || (child.type === "folder" && hasAiChild(child))
  );
}

function getFileIcon(ext: string) {
  if ([".ts", ".tsx", ".js", ".jsx"].includes(ext)) return FileCode;
  if ([".json", ".yaml", ".yml"].includes(ext)) return FileJson;
  if ([".md", ".txt"].includes(ext)) return FileType;
  return File;
}

function FileTreeNodeComponent({
  node,
  depth,
  onToggle,
  isLocked,
}: {
  node: FileTreeNode;
  depth: number;
  onToggle: (path: string) => void;
  isLocked: boolean;
}) {
  const [expanded, setExpanded] = useState(depth < 1);
  const isContext = node.path.startsWith("context");

  if (node.type === "folder") {
    const hasAiSuggested = hasAiChild(node);

    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className={cn(
            "flex w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-xs hover:bg-muted/50 transition-colors",
            hasAiSuggested && "bg-accent/5",
            isContext && "text-violet-500 dark:text-violet-400"
          )}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
        >
          <ChevronRight
            className={cn(
              "h-3 w-3 shrink-0 text-muted-foreground transition-transform",
              expanded && "rotate-90"
            )}
          />
          <Folder
            className={cn(
              "h-3.5 w-3.5 shrink-0",
              hasAiSuggested ? "text-accent" : (isContext ? "text-violet-500 dark:text-violet-400" : "text-amber-500")
            )}
          />
          <span className="truncate font-medium">{node.name}</span>
          {isContext && node.name === 'context' && (
             <span className="ml-2 rounded-full bg-violet-500/10 px-1.5 py-0.5 text-[9px] font-medium text-violet-500 dark:text-violet-400 uppercase">
                Read-only
             </span>
          )}
          {hasAiSuggested && (
            <Sparkles className="ml-auto h-2.5 w-2.5 shrink-0 text-accent" />
          )}
        </button>
        {expanded && node.children && (
          <div>
            {node.children.map((child) => (
              <FileTreeNodeComponent
                key={child.path}
                node={child}
                depth={depth + 1}
                onToggle={onToggle}
                isLocked={isLocked}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const FileIcon = getFileIcon(node.ext || "");

  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-xs transition-colors hover:bg-muted/50",
        node.ignored && "opacity-50",
        node.aiSuggested && "bg-accent/10 border-l-2 border-accent",
        isLocked && !node.aiSuggested && "pointer-events-none opacity-40",
        isContext && "text-violet-500 dark:text-violet-400"
      )}
      style={{ paddingLeft: `${depth * 12 + 6}px` }}
    >
      <Checkbox
        checked={!!node.included && !node.ignored}
        disabled={node.ignored || isLocked}
        onCheckedChange={() => onToggle(node.path)}
        className={cn(
            "h-3.5 w-3.5",
            isContext && "border-violet-500/50 data-[state=checked]:bg-violet-500 data-[state=checked]:border-violet-500 dark:data-[state=checked]:bg-violet-600 dark:data-[state=checked]:border-violet-600"
        )}
      />
      <FileIcon
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          node.aiSuggested ? "text-accent" : (isContext ? "text-violet-500 dark:text-violet-400" : "text-muted-foreground")
        )}
      />
      <span className="truncate flex-1">{node.name}</span>
      {node.aiSuggested && (
        <Sparkles className="h-2.5 w-2.5 shrink-0 text-accent" />
      )}
      {node.ignored && (
        <span className="text-[10px] text-muted-foreground shrink-0">
          ignored
        </span>
      )}
    </label>
  );
}

export function FileTreePanel({
  tree,
  onToggle,
  isLocked,
}: {
  tree: FileTreeNode[];
  onToggle: (path: string) => void;
  isLocked: boolean;
}) {
  if (tree.length === 0) {
    return <div className="p-2 text-xs text-muted-foreground text-center">No files found.</div>;
  }
  return (
    <div className="select-none">
      {tree.map((node) => (
        <FileTreeNodeComponent
          key={node.path}
          node={node}
          depth={0}
          onToggle={onToggle}
          isLocked={isLocked}
        />
      ))}
    </div>
  );
}

export function ExtensionsFilter({
  files,
  selectedExts,
  onToggleExt,
}: {
  files: ContextFile[];
  selectedExts: Set<string>;
  onToggleExt: (ext: string) => void;
}) {
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    files.forEach((f) => {
      const ext = f.ext || "no-ext";
      m.set(ext, (m.get(ext) || 0) + 1);
    });
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [files]);

  if (counts.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5 p-1">
      {counts.map(([ext, count]) => {
        const isSelected = selectedExts.has(ext);
        return (
          <button
            key={ext}
            onClick={() => onToggleExt(ext)}
            className={cn(
              "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] transition-colors",
              isSelected
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-background text-muted-foreground hover:bg-muted"
            )}
          >
            <span>{ext}</span>
            <span className="opacity-60">({count})</span>
          </button>
        );
      })}
    </div>
  );
}

