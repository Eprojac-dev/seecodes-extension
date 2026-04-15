"use client";

import React from "react";
import { useState, useRef, useCallback } from "react";
import { Edit3, Eye, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ContextMenu } from "@/components/context-menu";
import { AIInputBar } from "@/components/ai-input-bar";
import { sanitizeHtmlFragment } from "@/lib/security";

interface DocumentReaderProps {
  content: string;
  onContentChange: (content: string) => void;
}

export function DocumentReader({
  content,
  onContentChange,
}: DocumentReaderProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    text: string;
  } | null>(null);
  const [highlightedElement, setHighlightedElement] =
    useState<HTMLElement | null>(null);
  const [fontSize, setFontSize] = useState(16);
  const [selectedText, setSelectedText] = useState<string>("");
  const contentRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Get paragraph element from point
  const getParagraphFromPoint = useCallback(
    (x: number, y: number): HTMLElement | null => {
      const elements = document.elementsFromPoint(x, y);
      for (const el of elements) {
        if (
          el.tagName === "P" ||
          el.tagName === "H1" ||
          el.tagName === "H2" ||
          el.tagName === "H3" ||
          el.tagName === "LI" ||
          el.tagName === "BLOCKQUOTE" ||
          el.tagName === "PRE"
        ) {
          return el as HTMLElement;
        }
      }
      return null;
    },
    []
  );

  // Handle right-click context menu on preview
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();

      const selection = window.getSelection();
      let text = selection?.toString().trim() || "";

      // If no text selected, auto-select the paragraph
      if (!text) {
        const paragraph = getParagraphFromPoint(e.clientX, e.clientY);
        if (paragraph) {
          text = paragraph.textContent || "";

          // Highlight the paragraph
          if (highlightedElement) {
            highlightedElement.classList.remove(
              "ring-2",
              "ring-accent",
              "ring-offset-2",
              "ring-offset-background",
              "rounded"
            );
          }
          paragraph.classList.add(
            "ring-2",
            "ring-accent",
            "ring-offset-2",
            "ring-offset-background",
            "rounded"
          );
          setHighlightedElement(paragraph);

          // Select the text programmatically
          const range = document.createRange();
          range.selectNodeContents(paragraph);
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
      }

      if (text) {
        setContextMenu({
          x: e.clientX,
          y: e.clientY,
          text: text,
        });
        setSelectedText(text);
      }
    },
    [getParagraphFromPoint, highlightedElement]
  );

  // Clear highlight when context menu closes
  const clearHighlight = useCallback(() => {
    if (highlightedElement) {
      highlightedElement.classList.remove(
        "ring-2",
        "ring-accent",
        "ring-offset-2",
        "ring-offset-background",
        "rounded"
      );
      setHighlightedElement(null);
    }
    window.getSelection()?.removeAllRanges();
  }, [highlightedElement]);

  // Handle context menu actions
  const handleContextAction = useCallback(
    (action: string) => {
      const text = contextMenu?.text || "";

      if (action === "copy") {
        navigator.clipboard.writeText(text);
        clearHighlight();
      } else {
        // AI actions - set selected text for AI input bar
        setSelectedText(text);
        setContextMenu(null);
      }
    },
    [contextMenu, clearHighlight]
  );

  // Handle text selection
  const handleMouseUp = useCallback(() => {
    const selection = window.getSelection();
    const text = selection?.toString().trim();

    if (text && text.length > 0) {
      setSelectedText(text);
    }
  }, []);

  // Clear selection
  const handleClearSelection = useCallback(() => {
    setSelectedText("");
    clearHighlight();
  }, [clearHighlight]);

  // Parse markdown to HTML
  const parseMarkdown = useCallback((md: string): string => {
    let html = md
      // Code blocks
      .replace(
        /```(\w*)\n([\s\S]*?)```/g,
        '<pre class="bg-secondary rounded-lg p-4 my-4 overflow-x-auto text-sm font-mono"><code>$2</code></pre>'
      )
      // Horizontal rules
      .replace(/^---$/gm, '<hr class="border-border my-8" />')
      // Headers
      .replace(
        /^### (.*)$/gm,
        '<h3 class="text-lg font-semibold mt-8 mb-3 text-foreground">$1</h3>'
      )
      .replace(
        /^## (.*)$/gm,
        '<h2 class="text-xl font-semibold mt-10 mb-4 text-foreground">$1</h2>'
      )
      .replace(
        /^# (.*)$/gm,
        '<h1 class="text-3xl font-bold mb-2 text-foreground">$1</h1>'
      )
      // Bold & Italic
      .replace(/\*\*\*(.*?)\*\*\*/g, "<strong><em>$1</em></strong>")
      .replace(/\*\*(.*?)\*\*/g, '<strong class="font-semibold">$1</strong>')
      .replace(/\*(.*?)\*/g, "<em>$1</em>")
      .replace(/_(.*?)_/g, "<em>$1</em>")
      // Strikethrough
      .replace(/~~(.*?)~~/g, '<del class="text-muted-foreground">$1</del>')
      // Inline code
      .replace(
        /`([^`]+)`/g,
        '<code class="bg-secondary px-1.5 py-0.5 rounded text-sm font-mono">$1</code>'
      )
      // Blockquotes
      .replace(
        /^> (.*)$/gm,
        '<blockquote class="border-l-4 border-accent pl-4 py-2 my-4 italic text-muted-foreground">$1</blockquote>'
      )
      // Task lists
      .replace(
        /^- \[x\] (.*)$/gm,
        '<div class="flex items-center gap-2 my-1"><input type="checkbox" checked disabled class="rounded accent-accent" /><span class="line-through text-muted-foreground">$1</span></div>'
      )
      .replace(
        /^- \[ \] (.*)$/gm,
        '<div class="flex items-center gap-2 my-1"><input type="checkbox" disabled class="rounded" /><span>$1</span></div>'
      )
      // Lists
      .replace(/^\d+\. (.*)$/gm, '<li class="ml-6 list-decimal my-1">$1</li>')
      .replace(/^- (.*)$/gm, '<li class="ml-6 list-disc my-1">$1</li>')
      // Links
      .replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        '<a href="$2" class="text-accent underline hover:text-accent/80">$1</a>'
      )
      // Images
      .replace(
        /!\[([^\]]*)\]\(([^)]+)\)/g,
        '<img src="$2" alt="$1" class="rounded-lg my-4 max-w-full" />'
      )
      // Tables
      .replace(/\|(.+)\|/g, (match) => {
        const cells = match.split("|").filter((c) => c.trim());
        const isHeader = match.includes("---");
        if (isHeader) return "";
        return `<tr>${cells.map((c) => `<td class="border border-border px-3 py-2">${c.trim()}</td>`).join("")}</tr>`;
      })
      // Paragraphs (only lines that don't start with HTML and aren't empty)
      .replace(
        /^(?!<[a-z]|$)(.+)$/gm,
        '<p class="my-4 leading-relaxed text-foreground/80">$1</p>'
      );

    // Wrap tables
    html = html.replace(
      /(<tr>[\s\S]*?<\/tr>)+/g,
      '<table class="w-full border-collapse my-6">$&</table>'
    );

    return sanitizeHtmlFragment(html);
  }, []);

  return (
    <TooltipProvider delayDuration={0}>
      <div className="relative flex flex-1 flex-col overflow-hidden">
        {/* Minimal Top Toolbar */}
        <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2">
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-8 w-8",
                    !isEditing && "bg-secondary text-foreground"
                  )}
                  onClick={() => setIsEditing(false)}
                >
                  <Eye className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Reading Mode</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-8 w-8",
                    isEditing && "bg-secondary text-foreground"
                  )}
                  onClick={() => setIsEditing(true)}
                >
                  <Edit3 className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Edit Mode</TooltipContent>
            </Tooltip>
          </div>

          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  onClick={() => setFontSize(Math.max(12, fontSize - 2))}
                >
                  <ZoomOut className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Decrease Font Size</TooltipContent>
            </Tooltip>
            <span className="min-w-[3rem] text-center text-xs text-muted-foreground">
              {fontSize}px
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  onClick={() => setFontSize(Math.min(24, fontSize + 2))}
                >
                  <ZoomIn className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Increase Font Size</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Document Content */}
        <div className="flex-1 overflow-y-auto bg-background pb-32">
          {isEditing ? (
            <div className="mx-auto max-w-3xl p-6">
              <textarea
                ref={textareaRef}
                value={content}
                onChange={(e) => onContentChange(e.target.value)}
                className="min-h-[calc(100vh-200px)] w-full resize-none bg-transparent font-mono text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
                style={{ fontSize: `${fontSize}px` }}
                placeholder="Start writing in Markdown..."
                spellCheck={false}
              />
            </div>
          ) : (
            <div
              ref={contentRef}
              onContextMenu={handleContextMenu}
              onMouseUp={handleMouseUp}
              className="mx-auto max-w-3xl cursor-text select-text p-6"
            >
              <article
                className="prose prose-invert max-w-none"
                style={{ fontSize: `${fontSize}px` }}
                // biome-ignore lint: using dangerouslySetInnerHTML for markdown rendering
                dangerouslySetInnerHTML={{ __html: parseMarkdown(content) }}
              />
            </div>
          )}
        </div>

        {/* Persistent AI Input Bar - Centered Bottom */}
        <AIInputBar
          selectedText={selectedText}
          onClearSelection={handleClearSelection}
        />

        {/* Context Menu */}
        {contextMenu && (
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            selectedText={contextMenu.text}
            onClose={() => {
              setContextMenu(null);
              clearHighlight();
            }}
            onAction={handleContextAction}
            onOpenCommand={() => {
              setSelectedText(contextMenu.text);
              setContextMenu(null);
            }}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

