"use client";

import { useMemo } from "react";
import { GitPullRequest, Sparkles, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

interface TaiReviewPanelProps {
  diffInput: string;
  reviewOutput: string;
  settings: {
    model: string;
  };
  onAnalyze: (diffText: string) => void;
  onUpdateSettings: (settings: Partial<TaiReviewPanelProps["settings"]>) => void;
  isRunning: boolean;
  l10n: Record<string, string>;
}

function renderMarkdown(md: string) {
  const safe = md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return safe
    .replace(/^### (.*)$/gm, "<h3>$1</h3>")
    .replace(/^## (.*)$/gm, "<h2>$1</h2>")
    .replace(/^# (.*)$/gm, "<h1>$1</h1>")
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\n/g, "<br />");
}

export function TaiReviewPanel({
  diffInput,
  reviewOutput,
  settings,
  onAnalyze,
  onUpdateSettings,
  isRunning,
  l10n,
}: TaiReviewPanelProps) {
  const t = useMemo(
    () => (key: string, fallback?: string) => l10n[key] || fallback || key,
    [l10n]
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <div className="border-b border-border bg-card px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent/10">
            <GitPullRequest className="h-5 w-5 text-accent" />
          </div>
          <div>
            <h3 className="font-medium text-foreground">
              {t("reviewTitle", "AI Code Review")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t("modelLabel", "Model")}: {settings.model}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 p-6">
        <div>
          <label className="mb-2 block text-xs font-medium text-muted-foreground uppercase tracking-wide">
            {t("modelLabel", "Model")}
          </label>
          <select
            className="h-9 rounded-md border border-border bg-background px-3 text-sm"
            value={settings.model}
            onChange={(e) => onUpdateSettings({ model: e.target.value })}
          >
            <option value="strict">Strict</option>
            <option value="strict light">Strict Lite</option>
            <option value="creative">Creative</option>
            <option value="creative light">Creative Lite</option>
          </select>
        </div>

        <div className="relative flex-1">
          <Textarea
            value={diffInput}
            onChange={(e) => onAnalyze("")}
            placeholder={t("reviewPlaceholder", "Paste diff to review...")}
            className="min-h-[220px] h-full resize-none border-border bg-card font-mono text-sm"
            onBlur={(e) => onAnalyze(e.target.value)}
          />
        </div>

        <div className="flex justify-end">
          <Button
            onClick={() => onAnalyze(diffInput)}
            disabled={!diffInput.trim() || isRunning}
            className="gap-2"
          >
            {isRunning ? (
              <>
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                {t("statusRunning", "Running...")}
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                {t("reviewButton", "Analyze PR")}
                <ArrowRight className="h-4 w-4" />
              </>
            )}
          </Button>
        </div>

        {reviewOutput && (
          <div className="rounded-lg border border-border bg-card p-4">
            <div
              className="prose prose-invert max-w-none text-sm"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(reviewOutput) }}
            />
          </div>
        )}
      </div>
    </div>
  );
}


