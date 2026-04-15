"use client";

import { useState } from "react";
import {
  GitPullRequest,
  Upload,
  FileCode,
  AlertCircle,
  CheckCircle2,
  XCircle,
  MessageSquare,
  Sparkles,
  ArrowRight,
  Copy,
  Check,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { sanitizeHtmlFragment } from "@/lib/security";

interface PRReviewProps {
  diffInput?: string;
  reviewOutput?: string;
  onAnalyze?: (diff: string) => void;
  isAnalyzing?: boolean;
}

export function PRReview({ diffInput = "", reviewOutput, onAnalyze, isAnalyzing = false }: PRReviewProps) {
  const [localDiff, setLocalDiff] = useState(diffInput);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  
  // If reviewOutput is present, show results, otherwise show input
  const showResults = !!reviewOutput;

  const handleAnalyze = () => {
    if (!localDiff.trim() || !onAnalyze) return;
    onAnalyze(localDiff);
  };

  const handleCopy = (id: string, code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {!showResults ? (
        /* Input State */
        <div className="flex flex-1 flex-col items-center justify-center p-8">
          <div className="w-full max-w-2xl">
            {/* Header */}
            <div className="mb-8 text-center">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/10">
                <GitPullRequest className="h-8 w-8 text-accent" />
              </div>
              <h2 className="mb-2 text-xl font-semibold text-foreground">
                AI Code Review
              </h2>
              <p className="text-sm text-muted-foreground">
                Paste your PR diff below for an automated code review
              </p>
            </div>

            {/* Input Area */}
            <div className="relative">
              <Textarea
                value={localDiff}
                onChange={(e) => setLocalDiff(e.target.value)}
                placeholder="Paste diff here..."
                className="min-h-[300px] resize-none border-border bg-card font-mono text-sm"
              />
            </div>

            {/* Actions */}
            <div className="mt-4 flex items-center justify-end">
              <Button
                onClick={handleAnalyze}
                disabled={!localDiff.trim() || isAnalyzing}
                className="gap-2"
              >
                {isAnalyzing ? (
                  <>
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                    Analyzing...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" />
                    Analyze PR
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        /* Review Results */
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="border-b border-border bg-card px-6 py-4 flex justify-between items-center">
             <h3 className="font-medium">Review Results</h3>
             <Button variant="outline" size="sm" onClick={() => setLocalDiff("") /* Reset logic if needed upstream */}>
               New Review
             </Button>
          </div>
          <div className="flex-1 overflow-y-auto p-6">
            <div className="mx-auto max-w-3xl prose dark:prose-invert">
               {/* Render sanitized output safely */}
               <div dangerouslySetInnerHTML={{ __html: sanitizeHtmlFragment(reviewOutput || "") }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

