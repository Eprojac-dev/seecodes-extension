"use client";

import React from "react"

import { useState, useRef, useCallback, useEffect } from "react";
import {
  Bold,
  Italic,
  Strikethrough,
  List,
  ListOrdered,
  Quote,
  Code,
  Link2,
  ImageIcon,
  Heading1,
  Heading2,
  Heading3,
  Minus,
  CheckSquare,
  Eye,
  Edit3,
  Columns,
  Sparkles,
  Undo,
  Redo,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ContextMenu } from "@/components/context-menu";
import { sanitizeHtmlFragment } from "@/lib/security";

interface MarkdownEditorProps {
  onOpenCommand: (selectedText?: string) => void;
}

type ViewMode = "edit" | "preview" | "split";

const initialContent = `# Climate Change Impact Analysis

*Dr. Sarah Chen, Ph.D. • Stanford University • Environmental Science Department*

---

## Abstract

This paper examines the multifaceted impacts of climate change on global ecosystems, with particular attention to temperature variations observed over the past century. Our analysis integrates data from satellite observations, ground-based measurements, and paleoclimate reconstructions to provide a comprehensive assessment of current trends.

## 1. Introduction

The Earth's climate system has undergone **significant changes** since the industrial revolution, with atmospheric carbon dioxide concentrations rising from approximately 280 ppm to over 420 ppm in 2024.

> "Climate change is the defining challenge of our time, requiring unprecedented global cooperation and scientific innovation." — IPCC Report 2024

### Key Findings

1. Global temperatures have risen by approximately 1.2°C since pre-industrial times
2. Arctic sea ice extent has declined by 13% per decade
3. Sea levels have risen by 3.7mm annually since 2006
4. Extreme weather events have increased in frequency and intensity

## 2. Methodology

Our research methodology employs a mixed-methods approach, combining:

- Quantitative analysis of climate data
- Machine learning algorithms for pattern recognition
- Qualitative assessment of ecosystem impacts
- Statistical modeling of future projections

### 2.1 Data Sources

\`\`\`
Primary datasets:
├── NASA GISTEMP
├── NOAA Global Historical Climatology Network
├── Copernicus Climate Change Service
└── Satellite-derived sea surface temperatures
\`\`\`

## 3. Results

Our analysis reveals a statistically significant acceleration in global warming rates:

| Period | Avg Anomaly (°C) | Trend |
|--------|-----------------|-------|
| 1970-1990 | +0.12 | +0.15/decade |
| 1990-2010 | +0.42 | +0.22/decade |
| 2010-2024 | +0.89 | +0.34/decade |

### Important Observations

- [ ] Review additional satellite data
- [x] Analyze Arctic temperature records
- [x] Compare with paleoclimate proxies
- [ ] Update statistical models

## 4. Conclusion

The evidence presented in this study underscores the urgency of addressing climate change through coordinated global action. Further research is needed to refine our understanding of feedback mechanisms and tipping points.

---

*Last updated: January 2024*
`;

const toolbarItems = [
  { icon: Undo, label: "Undo (⌘Z)", action: "undo" },
  { icon: Redo, label: "Redo (⌘⇧Z)", action: "redo" },
  { type: "separator" },
  { icon: Heading1, label: "Heading 1", action: "h1", markdown: "# " },
  { icon: Heading2, label: "Heading 2", action: "h2", markdown: "## " },
  { icon: Heading3, label: "Heading 3", action: "h3", markdown: "### " },
  { type: "separator" },
  { icon: Bold, label: "Bold (⌘B)", action: "bold", markdown: "**", wrap: true },
  { icon: Italic, label: "Italic (⌘I)", action: "italic", markdown: "_", wrap: true },
  { icon: Strikethrough, label: "Strikethrough", action: "strike", markdown: "~~", wrap: true },
  { icon: Code, label: "Inline Code", action: "code", markdown: "`", wrap: true },
  { type: "separator" },
  { icon: List, label: "Bullet List", action: "bullet", markdown: "- " },
  { icon: ListOrdered, label: "Numbered List", action: "numbered", markdown: "1. " },
  { icon: CheckSquare, label: "Task List", action: "task", markdown: "- [ ] " },
  { icon: Quote, label: "Quote", action: "quote", markdown: "> " },
  { type: "separator" },
  { icon: Link2, label: "Insert Link", action: "link", markdown: "[](url)" },
  { icon: ImageIcon, label: "Insert Image", action: "image", markdown: "![alt](url)" },
  { icon: Minus, label: "Horizontal Rule", action: "hr", markdown: "\n---\n" },
];

export function MarkdownEditor({ onOpenCommand }: MarkdownEditorProps) {
  const [content, setContent] = useState(initialContent);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [history, setHistory] = useState<string[]>([initialContent]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    text: string;
  } | null>(null);
  const [highlightedParagraph, setHighlightedParagraph] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  // Sync scroll between editor and preview
  const handleEditorScroll = useCallback(() => {
    if (viewMode !== "split" || !textareaRef.current || !previewRef.current) return;
    const scrollPercent = textareaRef.current.scrollTop / 
      (textareaRef.current.scrollHeight - textareaRef.current.clientHeight);
    previewRef.current.scrollTop = scrollPercent * 
      (previewRef.current.scrollHeight - previewRef.current.clientHeight);
  }, [viewMode]);

  // Save to history
  const saveToHistory = useCallback((newContent: string) => {
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(newContent);
    setHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
  }, [history, historyIndex]);

  // Undo/Redo
  const undo = useCallback(() => {
    if (historyIndex > 0) {
      setHistoryIndex(historyIndex - 1);
      setContent(history[historyIndex - 1]);
    }
  }, [history, historyIndex]);

  const redo = useCallback(() => {
    if (historyIndex < history.length - 1) {
      setHistoryIndex(historyIndex + 1);
      setContent(history[historyIndex + 1]);
    }
  }, [history, historyIndex]);

  // Apply markdown formatting
  const applyFormatting = useCallback((item: typeof toolbarItems[number]) => {
    if (!textareaRef.current || !("markdown" in item)) return;

    const textarea = textareaRef.current;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selectedText = content.substring(start, end);

    let newContent: string;
    let newCursorPos: number;

    if (item.action === "undo") {
      undo();
      return;
    }
    if (item.action === "redo") {
      redo();
      return;
    }

    if ("wrap" in item && item.wrap) {
      // Wrap selected text
      newContent = 
        content.substring(0, start) + 
        item.markdown + selectedText + item.markdown + 
        content.substring(end);
      newCursorPos = end + item.markdown!.length * 2;
    } else if (item.action === "link") {
      newContent = 
        content.substring(0, start) + 
        `[${selectedText || "link text"}](url)` + 
        content.substring(end);
      newCursorPos = start + 1;
    } else if (item.action === "image") {
      newContent = 
        content.substring(0, start) + 
        `![${selectedText || "alt text"}](url)` + 
        content.substring(end);
      newCursorPos = start + 2;
    } else {
      // Line prefix (headings, lists, etc.)
      const lineStart = content.lastIndexOf("\n", start - 1) + 1;
      newContent = 
        content.substring(0, lineStart) + 
        item.markdown + 
        content.substring(lineStart);
      newCursorPos = start + item.markdown!.length;
    }

    setContent(newContent);
    saveToHistory(newContent);

    // Restore cursor position
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(newCursorPos, newCursorPos);
    }, 0);
  }, [content, saveToHistory, undo, redo]);

  // Find paragraph boundaries
  const findParagraphBounds = useCallback((position: number): { start: number; end: number } => {
    const lines = content.split("\n");
    let currentPos = 0;
    let paragraphStart = 0;
    let paragraphEnd = content.length;

    for (let i = 0; i < lines.length; i++) {
      const lineEnd = currentPos + lines[i].length;
      
      if (position >= currentPos && position <= lineEnd) {
        // Find start of paragraph (look backwards for empty line or start)
        paragraphStart = currentPos;
        for (let j = i - 1; j >= 0; j--) {
          if (lines[j].trim() === "") {
            break;
          }
          paragraphStart -= lines[j].length + 1;
        }
        if (paragraphStart < 0) paragraphStart = 0;

        // Find end of paragraph (look forward for empty line or end)
        paragraphEnd = lineEnd;
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim() === "") {
            break;
          }
          paragraphEnd += lines[j].length + 1;
        }
        break;
      }
      currentPos = lineEnd + 1;
    }

    return { start: paragraphStart, end: Math.min(paragraphEnd, content.length) };
  }, [content]);

  // Handle right-click context menu
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    let selectedText = content.substring(start, end);

    // If no selection, auto-select paragraph
    if (!selectedText || selectedText.trim() === "") {
      const cursorPos = textarea.selectionStart;
      const bounds = findParagraphBounds(cursorPos);
      selectedText = content.substring(bounds.start, bounds.end);
      setHighlightedParagraph(bounds);
      
      // Select the paragraph in textarea
      textarea.setSelectionRange(bounds.start, bounds.end);
    } else {
      setHighlightedParagraph(null);
    }

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      text: selectedText,
    });
  }, [content, findParagraphBounds]);

  // Handle context menu actions
  const handleContextAction = useCallback((action: string) => {
    const selectedText = contextMenu?.text || "";
    
    switch (action) {
      case "copy":
        navigator.clipboard.writeText(selectedText);
        break;
      case "cut":
        navigator.clipboard.writeText(selectedText);
        if (textareaRef.current) {
          const start = textareaRef.current.selectionStart;
          const end = textareaRef.current.selectionEnd;
          const newContent = content.substring(0, start) + content.substring(end);
          setContent(newContent);
          saveToHistory(newContent);
        }
        break;
      case "delete":
        if (textareaRef.current) {
          const start = textareaRef.current.selectionStart;
          const end = textareaRef.current.selectionEnd;
          const newContent = content.substring(0, start) + content.substring(end);
          setContent(newContent);
          saveToHistory(newContent);
        }
        break;
      default:
        // AI actions - open command overlay
        onOpenCommand(selectedText);
        break;
    }
    setHighlightedParagraph(null);
  }, [content, contextMenu, onOpenCommand, saveToHistory]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        switch (e.key.toLowerCase()) {
          case "k":
            e.preventDefault();
            const textarea = textareaRef.current;
            const selected = textarea 
              ? content.substring(textarea.selectionStart, textarea.selectionEnd) 
              : "";
            onOpenCommand(selected);
            break;
          case "b":
            e.preventDefault();
            applyFormatting({ icon: Bold, label: "", action: "bold", markdown: "**", wrap: true });
            break;
          case "i":
            e.preventDefault();
            applyFormatting({ icon: Italic, label: "", action: "italic", markdown: "_", wrap: true });
            break;
          case "z":
            if (e.shiftKey) {
              e.preventDefault();
              redo();
            } else {
              e.preventDefault();
              undo();
            }
            break;
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [content, onOpenCommand, applyFormatting, undo, redo]);

  // Parse markdown to HTML (simplified)
  const parseMarkdown = useCallback((md: string): string => {
    let html = md
      // Code blocks
      .replace(/```(\w*)\n([\s\S]*?)```/g, '<pre class="bg-secondary rounded-lg p-4 my-4 overflow-x-auto text-sm"><code>$2</code></pre>')
      // Horizontal rules
      .replace(/^---$/gm, '<hr class="border-border my-6" />')
      // Headers
      .replace(/^### (.*)$/gm, '<h3 class="text-lg font-semibold mt-8 mb-3 text-foreground">$1</h3>')
      .replace(/^## (.*)$/gm, '<h2 class="text-xl font-semibold mt-10 mb-4 text-foreground">$1</h2>')
      .replace(/^# (.*)$/gm, '<h1 class="text-3xl font-bold mb-2 text-foreground">$1</h1>')
      // Bold & Italic
      .replace(/\*\*\*(.*?)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*(.*?)\*\*/g, '<strong class="font-semibold">$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/_(.*?)_/g, '<em>$1</em>')
      // Strikethrough
      .replace(/~~(.*?)~~/g, '<del class="text-muted-foreground">$1</del>')
      // Inline code
      .replace(/`([^`]+)`/g, '<code class="bg-secondary px-1.5 py-0.5 rounded text-sm font-mono">$1</code>')
      // Blockquotes
      .replace(/^> (.*)$/gm, '<blockquote class="border-l-4 border-accent pl-4 py-2 my-4 italic text-muted-foreground">$1</blockquote>')
      // Task lists
      .replace(/^- \[x\] (.*)$/gm, '<div class="flex items-center gap-2 my-1"><input type="checkbox" checked disabled class="rounded" /><span class="line-through text-muted-foreground">$1</span></div>')
      .replace(/^- \[ \] (.*)$/gm, '<div class="flex items-center gap-2 my-1"><input type="checkbox" disabled class="rounded" /><span>$1</span></div>')
      // Lists
      .replace(/^\d+\. (.*)$/gm, '<li class="ml-6 list-decimal my-1">$1</li>')
      .replace(/^- (.*)$/gm, '<li class="ml-6 list-disc my-1">$1</li>')
      // Links
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" class="text-accent underline hover:text-accent/80">$1</a>')
      // Images
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" class="rounded-lg my-4 max-w-full" />')
      // Tables
      .replace(/\|(.+)\|/g, (match) => {
        const cells = match.split('|').filter(c => c.trim());
        const isHeader = match.includes('---');
        if (isHeader) return '';
        return `<tr>${cells.map(c => `<td class="border border-border px-3 py-2">${c.trim()}</td>`).join('')}</tr>`;
      })
      // Paragraphs
      .replace(/^(?!<[a-z]|$)(.+)$/gm, '<p class="my-4 leading-relaxed text-muted-foreground">$1</p>');
    
    // Wrap tables
    html = html.replace(/(<tr>[\s\S]*?<\/tr>)+/g, '<table class="w-full border-collapse my-6">$&</table>');
    
    return sanitizeHtmlFragment(html);
  }, []);

  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* Toolbar */}
        <div className="flex items-center gap-1 border-b border-border bg-card px-4 py-2">
          {toolbarItems.map((item, index) =>
            item.type === "separator" ? (
              <div key={`sep-${index}`} className="mx-1 h-6 w-px bg-border" />
            ) : (
              <Tooltip key={item.action}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                    onClick={() => applyFormatting(item)}
                  >
                    {item.icon && <item.icon className="h-4 w-4" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{item.label}</TooltipContent>
              </Tooltip>
            )
          )}

          <div className="flex-1" />

          {/* View Mode Toggle */}
          <div className="flex items-center rounded-lg border border-border bg-secondary p-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-7 w-7",
                    viewMode === "edit" && "bg-background shadow-sm"
                  )}
                  onClick={() => setViewMode("edit")}
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Edit Only</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-7 w-7",
                    viewMode === "split" && "bg-background shadow-sm"
                  )}
                  onClick={() => setViewMode("split")}
                >
                  <Columns className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Split View</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-7 w-7",
                    viewMode === "preview" && "bg-background shadow-sm"
                  )}
                  onClick={() => setViewMode("preview")}
                >
                  <Eye className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Preview Only</TooltipContent>
            </Tooltip>
          </div>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onOpenCommand()}
                className="ml-2 gap-2 border-accent bg-accent/10 text-accent hover:bg-accent/20"
              >
                <Sparkles className="h-4 w-4" />
                <span className="hidden md:inline">AI Command</span>
                <kbd className="ml-1 hidden rounded bg-accent/20 px-1.5 py-0.5 text-[10px] md:inline">
                  ⌘K
                </kbd>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Open AI Command (⌘K)</TooltipContent>
          </Tooltip>
        </div>

        {/* Editor Area */}
        <div className="flex flex-1 overflow-hidden">
          {/* Markdown Editor */}
          {(viewMode === "edit" || viewMode === "split") && (
            <div
              className={cn(
                "flex flex-col overflow-hidden border-border",
                viewMode === "split" ? "w-1/2 border-r" : "w-full"
              )}
            >
              {viewMode === "split" && (
                <div className="flex items-center justify-between border-b border-border bg-secondary/50 px-4 py-2">
                  <span className="text-xs font-medium text-muted-foreground">MARKDOWN</span>
                </div>
              )}
              <textarea
                ref={textareaRef}
                value={content}
                onChange={(e) => {
                  setContent(e.target.value);
                  // Debounced save to history
                  clearTimeout((window as unknown as { historyTimeout?: number }).historyTimeout);
                  (window as unknown as { historyTimeout: number }).historyTimeout = window.setTimeout(() => {
                    saveToHistory(e.target.value);
                  }, 500);
                }}
                onScroll={handleEditorScroll}
                onContextMenu={handleContextMenu}
                className="flex-1 resize-none bg-background p-6 font-mono text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
                placeholder="Start writing in Markdown..."
                spellCheck={false}
              />
            </div>
          )}

          {/* Preview */}
          {(viewMode === "preview" || viewMode === "split") && (
            <div
              className={cn(
                "flex flex-col overflow-hidden",
                viewMode === "split" ? "w-1/2" : "w-full"
              )}
            >
              {viewMode === "split" && (
                <div className="flex items-center justify-between border-b border-border bg-secondary/50 px-4 py-2">
                  <span className="text-xs font-medium text-muted-foreground">PREVIEW</span>
                </div>
              )}
              <div
                ref={previewRef}
                className="flex-1 overflow-y-auto bg-background"
              >
                <div
                  className="prose prose-invert mx-auto max-w-3xl p-6"
                  dangerouslySetInnerHTML={{ __html: parseMarkdown(content) }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Context Menu */}
        {contextMenu && (
          <ContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            selectedText={contextMenu.text}
            onClose={() => {
              setContextMenu(null);
              setHighlightedParagraph(null);
            }}
            onAction={handleContextAction}
            onOpenCommand={() => onOpenCommand(contextMenu.text)}
          />
        )}
      </div>
    </TooltipProvider>
  );
}

