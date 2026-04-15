"use client";

import { useMemo, useRef, useState } from "react";
import { Eye, Edit3, Sparkles, Send, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ContextMenu } from "@/components/context-menu";
import { sanitizeHtmlFragment } from "@/lib/security";

interface TaiResearchPanelProps {
  content: string;
  settings: {
    model: string;
    autoRun: boolean;
  };
  onContentChange: (content: string) => void;
  onAiAction: (payload: {
    action: string;
    selectedText: string;
    customPrompt?: string;
  }) => Promise<string>;
  isRunning: boolean;
  l10n: Record<string, string>;
}

type ViewMode = "edit" | "preview" | "split";

function renderMarkdown(md: string): string {
  // Fix table rendering by normalizing newlines
  const normalized = md.replace(/\r\n/g, '\n');
  
  let html = normalized
    .replace(/```([\s\S]*?)```/g, '<pre class="bg-secondary rounded-lg p-4 my-4 overflow-x-auto text-sm"><code>$1</code></pre>')
    // Table regex improvement
    .replace(/(^\|.*\|\n\|[-:| ]+\|\n(?:\|.*\|\n?)*)/gm, (match) => {
         const rows = match.trim().split('\n');
         const head = rows[0].split('|').filter(c => c.trim()).map(c => `<th>${c.trim()}</th>`).join('');
         const body = rows.slice(2).map(r => `<tr>${r.split('|').filter(c => c.trim()).map(c => `<td>${c.trim()}</td>`).join('')}</tr>`).join('');
         return `<div class="overflow-x-auto my-4 rounded-lg border border-border"><table class="w-full text-sm text-left"><thead><tr class="bg-secondary/50 border-b border-border">${head}</tr></thead><tbody class="divide-y divide-border">${body}</tbody></table></div>`;
    })
    .replace(/^### (.*)$/gm, '<h3 class="text-lg font-semibold mt-8 mb-3 text-foreground">$1</h3>')
    .replace(/^## (.*)$/gm, '<h2 class="text-xl font-semibold mt-10 mb-4 text-foreground">$1</h2>')
    .replace(/^# (.*)$/gm, '<h1 class="text-3xl font-bold mb-2 text-foreground">$1</h1>')
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, '<code class="bg-secondary px-1.5 py-0.5 rounded text-sm font-mono">$1</code>')
    .replace(/^> (.*)$/gm, '<blockquote class="border-l-4 border-accent pl-4 py-2 my-4 italic text-muted-foreground">$1</blockquote>')
    .replace(/^- (.*)$/gm, '<li class="ml-6 list-disc my-1">$1</li>')
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer" class="text-accent underline hover:text-accent/80">$1</a>'
    )
    .replace(/\n/g, "<br />");

  html = html.replace(/(<li[\s\S]*?<\/li>)/g, "<ul>$1</ul>");
  return sanitizeHtmlFragment(html);
}

export function TaiResearchPanel({
  content,
  settings,
  onContentChange,
  onAiAction,
  isRunning,
  l10n,
}: TaiResearchPanelProps) {
  const t = useMemo(
    () => (key: string, fallback?: string) => l10n[key] || fallback || key,
    [l10n]
  );

  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    text: string;
  } | null>(null);
  const [selectionRange, setSelectionRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [promptInput, setPromptInput] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleSelect = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start !== end) {
      setSelectionRange({ start, end });
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    let selectedText = textarea.value.substring(start, end);

    if (!selectedText) {
      const lines = textarea.value.split("\n");
      let pos = 0;
      for (const line of lines) {
        const nextPos = pos + line.length + 1;
        if (start >= pos && start <= nextPos) {
          selectedText = line;
          setSelectionRange({ start: pos, end: pos + line.length });
          break;
        }
        pos = nextPos;
      }
    }

    if (selectedText) {
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        text: selectedText,
      });
    }
  };

  const runAction = async (action: string, selectedText: string, customPrompt?: string) => {
    if (!selectedText && !customPrompt) return;
    
    try {
        const result = await onAiAction({
          action,
          selectedText: selectedText || "",
          customPrompt,
        });
        if (result) {
          // Research AI actions return the FULL refactored file content.
          // We completely replace the current content with the result.
          onContentChange(result);
        }
    } catch (e: any) {
        console.error("Research AI Action Failed:", e);
    }
  };

  const handleContextAction = async (action: string) => {
    const selectedText = contextMenu?.text || "";
    if (action === "copy") {
      navigator.clipboard.writeText(selectedText);
    } else {
      await runAction(action, selectedText);
    }
    setContextMenu(null);
  };

  const handleAskAi = async (selectedText?: string) => {
    const prompt = promptInput.trim() || window.prompt(t("researchAskPlaceholder", "Ask AI"));
    if (!prompt) return;
    await runAction("custom", selectedText || "", prompt);
    setPromptInput("");
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border bg-card px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">
            {t("researchTitle", "Research Notes")}
          </span>
          {isRunning && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t("statusRunning", "Running...")}
            </span>
          )}
        </div>

        <div className="flex items-center rounded-lg border border-border bg-secondary p-0.5">
          <Button
            variant="ghost"
            size="icon"
            className={cn("h-7 w-7", viewMode === "edit" && "bg-background shadow-sm")}
            onClick={() => setViewMode("edit")}
          >
            <Edit3 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn("h-7 w-7", viewMode === "split" && "bg-background shadow-sm")}
            onClick={() => setViewMode("split")}
          >
            <Eye className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn("h-7 w-7", viewMode === "preview" && "bg-background shadow-sm")}
            onClick={() => setViewMode("preview")}
          >
            <Eye className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {(viewMode === "edit" || viewMode === "split") && (
          <div className={cn("flex flex-col overflow-hidden border-border relative", viewMode === "split" ? "w-1/2 border-r" : "w-full")}>
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => onContentChange(e.target.value)}
              onSelect={handleSelect}
              onContextMenu={handleContextMenu}
              className="flex-1 resize-none bg-background p-6 font-mono text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
              placeholder={t("researchPlaceholder", "Start drafting your research...")}
              spellCheck={false}
              disabled={isRunning}
            />
            {isRunning && (
                <div className="absolute inset-0 flex items-center justify-center bg-background/50 z-10 backdrop-blur-[1px]">
                    <div className="flex flex-col items-center gap-2 bg-card p-4 rounded-lg shadow-lg border border-border">
                         <Loader2 className="h-6 w-6 animate-spin text-accent" />
                         <span className="text-sm font-medium">Generating plan...</span>
                    </div>
                </div>
            )}
          </div>
        )}

        {(viewMode === "preview" || viewMode === "split") && (
          <div className={cn("flex flex-col overflow-hidden", viewMode === "split" ? "w-1/2" : "w-full")}>
            <div className="flex-1 overflow-y-auto bg-background">
              <div
                className="prose prose-invert mx-auto max-w-3xl p-6"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }}
              />
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-border bg-background p-4">
        <div className="mx-auto flex max-w-3xl items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
          <Sparkles className="h-4 w-4 text-accent" />
          <input
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            placeholder={t("researchAskPlaceholder", "Ask AI to improve or extend this section...")}
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            disabled={isRunning}
          />
          <Button
            size="icon"
            onClick={() => handleAskAi()}
            disabled={!promptInput.trim() || isRunning}
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          selectedText={contextMenu.text}
          onClose={() => setContextMenu(null)}
          onAction={handleContextAction}
          onOpenCommand={() => handleAskAi(contextMenu.text)}
        />
      )}
    </div>
  );
}

