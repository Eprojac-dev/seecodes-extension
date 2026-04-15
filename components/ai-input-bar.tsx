"use client";

import React from "react";
import { useState, useRef, useEffect, useCallback } from "react";
import {
  Sparkles,
  Send,
  ArrowDownNarrowWide,
  ArrowUpNarrowWide,
  X,
  CheckCircle2,
  Loader2,
  ChevronUp,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface AIInputBarProps {
  selectedText?: string;
  onClearSelection?: () => void;
  onApplyChange?: (newText: string, command: string) => void;
  onUndo?: () => void;
  onRunCommand?: (
    command: string,
    selectedText: string,
    customPrompt?: string
  ) => Promise<string | null>;
  disabled?: boolean;
}

const quickCommands = [
  { icon: Sparkles, label: "Improve", command: "improve" },
  { icon: ArrowDownNarrowWide, label: "Simplify", command: "simplify" },
  { icon: ArrowUpNarrowWide, label: "Elaborate", command: "elaborate" },
];

export function AIInputBar({
  selectedText,
  onClearSelection,
  onApplyChange,
  onUndo,
  onRunCommand,
  disabled,
}: AIInputBarProps) {
  const [input, setInput] = useState("");
  const [isExpanded, setIsExpanded] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [lastCommand, setLastCommand] = useState<string | null>(null);
  const [showUndoToast, setShowUndoToast] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const isUiDisabled = disabled || isProcessing;

  // Handle click outside to collapse
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        if (!isProcessing) {
          setIsExpanded(false);
        }
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isProcessing]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!isUiDisabled) {
          inputRef.current?.focus();
          setIsExpanded(true);
        }
      }
      if (e.key === "Escape" && isExpanded) {
        setIsExpanded(false);
        inputRef.current?.blur();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isExpanded, isUiDisabled]);

  // Auto-expand when there's selected text, collapse when cleared
  useEffect(() => {
    if (selectedText) {
      setIsExpanded(true);
    }
  }, [selectedText]);

  // Clear expanded state when selection is cleared
  useEffect(() => {
    if (!selectedText && isExpanded && !input.trim()) {
      // Only collapse if there's no user input in progress
      setIsExpanded(false);
    }
  }, [selectedText, isExpanded, input]);

  // Hide undo toast after delay
  useEffect(() => {
    if (showUndoToast) {
      const timer = setTimeout(() => setShowUndoToast(false), 5000);
      return () => clearTimeout(timer);
    }
  }, [showUndoToast]);

  const executeCommand = useCallback(
    async (command: string) => {
      if (!selectedText || isUiDisabled) return;

      setIsProcessing(true);
      setLastCommand(command);

      let newText: string | null = null;

      try {
        if (onRunCommand) {
          newText = await onRunCommand(command, selectedText);
        } else {
          // Simulate AI processing
          await new Promise((resolve) => setTimeout(resolve, 800));

          // Mock AI transformations - auto-applied
          const mockTransformations: Record<string, string> = {
            improve: `${selectedText.charAt(0).toUpperCase()}${selectedText
              .slice(1)
              .replace(/\s+/g, " ")
              .trim()}. This enhanced version provides greater clarity and more precise language while maintaining the original intent.`,
            simplify: selectedText.split(".").slice(0, 2).join(".") + ".",
            elaborate: `${selectedText} Furthermore, this concept extends to broader implications including economic factors, social dynamics, and environmental considerations that warrant further examination.`,
          };

          newText = mockTransformations[command] || selectedText;
        }

        if (newText && onApplyChange) {
          onApplyChange(newText, command);
          setShowUndoToast(true);
        }
      } finally {
        setIsProcessing(false);
        onClearSelection?.();
      }
    },
    [selectedText, onApplyChange, onClearSelection, onRunCommand, isUiDisabled]
  );

  const handleCustomSubmit = useCallback(
    async (query: string) => {
      if (!query.trim() || isUiDisabled) return;

      setIsProcessing(true);
      setLastCommand("custom");
      setIsExpanded(true);

      let newText: string | null = null;

      try {
        if (onRunCommand) {
          newText = await onRunCommand("custom", selectedText || "", query);
        } else {
          // Simulate AI processing
          await new Promise((resolve) => setTimeout(resolve, 1200));

          if (selectedText) {
            // When text is selected, AI edits the selected text based on the user's prompt
            // Mock: simulate an AI rewrite of the selection guided by the prompt
            newText = `${selectedText
              .charAt(0)
              .toUpperCase()}${selectedText
              .slice(1)
              .replace(/\s+/g, " ")
              .trim()}`;
          }
        }

        if (newText && onApplyChange) {
          onApplyChange(newText, query);
          setShowUndoToast(true);
        }
      } finally {
        setIsProcessing(false);
        setInput("");
        onClearSelection?.();
      }
    },
    [selectedText, onApplyChange, onClearSelection, onRunCommand, isUiDisabled]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (input.trim()) {
      handleCustomSubmit(input);
    }
  };

  const handleUndo = () => {
    onUndo?.();
    setShowUndoToast(false);
    setLastCommand(null);
  };

  return (
    <>
      {/* Undo Toast */}
      {showUndoToast && (
        <div className="fixed bottom-24 left-1/2 z-50 -translate-x-1/2 animate-in fade-in-0 slide-in-from-bottom-4">
          <div className="flex items-center gap-3 rounded-full border border-border bg-card px-4 py-2 shadow-lg">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <span className="text-sm text-foreground">
              {lastCommand === "custom"
                ? "AI edit"
                : (lastCommand &&
                    quickCommands.find((c) => c.command === lastCommand)?.label) ||
                  "Change"}{" "}
              applied
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-accent hover:text-accent"
              onClick={handleUndo}
            >
              <Undo2 className="h-3.5 w-3.5" />
              Undo
            </Button>
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        className="fixed bottom-6 left-1/2 z-50 w-full max-w-2xl -translate-x-1/2 transition-all duration-300"
      >
        <div className="rounded-2xl border border-border bg-card/95 shadow-2xl shadow-black/20 backdrop-blur-xl">
          {/* Expanded Content - Quick Commands */}
          {isExpanded && !isProcessing && selectedText && (
            <div className="animate-in fade-in-0 slide-in-from-bottom-2 duration-200">
              {/* Selected Text Preview */}
              <div className="border-b border-border px-4 py-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">
                    Selected Text
                  </p>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-muted-foreground hover:text-foreground"
                    onClick={onClearSelection}
                    disabled={isUiDisabled}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
                <p className="mt-1 text-sm italic text-foreground/80 line-clamp-2">
                  &quot;{selectedText}&quot;
                </p>
              </div>

              {/* Quick Commands - Horizontal */}
              <div className="flex items-center gap-1 p-3">
                {quickCommands.map((cmd) => (
                  <button
                    key={cmd.command}
                    type="button"
                    onClick={() => executeCommand(cmd.command)}
                    disabled={isUiDisabled}
                    className={cn(
                      "flex items-center gap-2 rounded-lg px-3 py-2 text-sm transition-all hover:bg-secondary active:scale-[0.98]",
                      isUiDisabled && "cursor-not-allowed opacity-60"
                    )}
                  >
                    <cmd.icon className="h-4 w-4 text-accent" />
                    <span className="text-foreground">{cmd.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Processing State */}
          {isProcessing && (
            <div className="flex items-center justify-center gap-3 border-b border-border p-4">
              <div className="relative">
                <Loader2 className="h-5 w-5 animate-spin text-accent" />
              </div>
              <span className="text-sm text-muted-foreground">
                {lastCommand === "custom"
                  ? "Applying AI edit to document..."
                  : `Applying ${
                      lastCommand &&
                      quickCommands
                        .find((c) => c.command === lastCommand)
                        ?.label.toLowerCase()
                    }...`}
              </span>
            </div>
          )}

          {/* Main Input Bar - Always Visible */}
          <form onSubmit={handleSubmit} className="relative">
            <div className="flex items-center gap-3 p-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10">
                <Sparkles className="h-5 w-5 text-accent" />
              </div>
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => setIsExpanded(true)}
                placeholder={
                  selectedText
                    ? "What should I do with this text?"
                    : "Ask AI anything... (⌘K)"
                }
                className="h-11 flex-1 rounded-xl bg-input px-4 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent/50"
                disabled={isUiDisabled}
              />
              {isExpanded && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10 shrink-0 text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setIsExpanded(false);
                    onClearSelection?.();
                  }}
                  disabled={isUiDisabled}
                >
                  <ChevronUp className="h-5 w-5" />
                </Button>
              )}
              <Button
                type="submit"
                size="icon"
                disabled={!input.trim() || isUiDisabled}
                className="h-10 w-10 shrink-0 rounded-xl bg-accent text-accent-foreground hover:bg-accent/80 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </form>

          {/* Keyboard Hint */}
          {!isExpanded && (
            <div className="flex items-center justify-center gap-4 border-t border-border/50 py-2 text-[11px] text-muted-foreground">
              <span>
                <kbd className="rounded bg-muted px-1.5 py-0.5">⌘K</kbd> to
                focus
              </span>
              <span className="text-border">|</span>
              <span>Select text for quick actions</span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
