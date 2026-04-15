"use client";

import React from "react"

import { useState, useRef, useEffect, useCallback } from "react";
import {
  Sparkles,
  Search,
  Send,
  BookOpen,
  FileText,
  Lightbulb,
  RefreshCw,
  Languages,
  ArrowDownNarrowWide,
  ArrowUpNarrowWide,
  MessageSquare,
  X,
  Wand2,
  PenLine,
  CheckCircle2,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface CommandOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  selectedText?: string;
  onCommand: (command: string, text: string) => void;
}

const quickCommands = [
  { icon: Sparkles, label: "Improve writing", command: "improve", description: "Enhance clarity, flow, and style" },
  { icon: ArrowDownNarrowWide, label: "Simplify", command: "simplify", description: "Make text easier to understand" },
  { icon: ArrowUpNarrowWide, label: "Elaborate", command: "elaborate", description: "Add more detail and depth" },
  { icon: RefreshCw, label: "Rewrite", command: "rewrite", description: "Generate alternative phrasing" },
  { icon: Languages, label: "Translate", command: "translate", description: "Translate to another language" },
  { icon: BookOpen, label: "Find sources", command: "cite", description: "Find supporting citations" },
  { icon: FileText, label: "Summarize", command: "summarize", description: "Create a concise summary" },
  { icon: Lightbulb, label: "Explain", command: "explain", description: "Get AI explanation" },
  { icon: PenLine, label: "Continue writing", command: "continue", description: "Generate next paragraph" },
  { icon: CheckCircle2, label: "Fix grammar", command: "grammar", description: "Correct grammar and spelling" },
];

export function CommandOverlay({ isOpen, onClose, selectedText, onCommand }: CommandOverlayProps) {
  const [input, setInput] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [response, setResponse] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [filteredCommands, setFilteredCommands] = useState(quickCommands);

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
    }
    if (isOpen) {
      setInput("");
      setResponse(null);
      setFilteredCommands(quickCommands);
    }
  }, [isOpen]);

  useEffect(() => {
    if (input.startsWith("/")) {
      const query = input.slice(1).toLowerCase();
      setFilteredCommands(
        quickCommands.filter(
          (cmd) =>
            cmd.label.toLowerCase().includes(query) ||
            cmd.command.toLowerCase().includes(query)
        )
      );
    } else {
      setFilteredCommands(quickCommands);
    }
  }, [input]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    },
    [onClose]
  );

  useEffect(() => {
    if (isOpen) {
      document.addEventListener("keydown", handleKeyDown);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }
  }, [isOpen, handleKeyDown]);

  const executeCommand = async (command: string) => {
    setIsProcessing(true);
    
    // Simulate AI processing
    await new Promise((resolve) => setTimeout(resolve, 1500));
    
    const mockResponses: Record<string, string> = {
      improve: "The enhanced text with improved clarity and flow would appear here. The AI has analyzed your selection and made stylistic improvements while preserving your original meaning.",
      simplify: "Here's a simplified version that's easier to understand, using shorter sentences and more common vocabulary.",
      elaborate: "An expanded version with additional context, examples, and supporting details that strengthen your argument.",
      rewrite: "An alternative phrasing that expresses the same ideas in a fresh way, potentially from a different angle.",
      summarize: "A concise summary capturing the key points and main arguments in fewer words.",
      grammar: "Text with corrected grammar, spelling, and punctuation errors highlighted.",
    };
    
    setResponse(mockResponses[command] || "AI response would appear here based on your command.");
    setIsProcessing(false);
    onCommand(command, selectedText || "");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (input.startsWith("/")) {
      const command = input.slice(1).split(" ")[0];
      executeCommand(command);
    } else if (input.trim()) {
      executeCommand("custom");
    }
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm animate-in fade-in-0"
        onClick={onClose}
      />

      {/* Command Overlay */}
      <div className="fixed left-1/2 top-1/3 z-50 w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-4">
        <div className="rounded-xl border border-border bg-card shadow-2xl">
          {/* Header with Input */}
          <div className="flex items-center gap-3 border-b border-border p-4">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent">
              <Wand2 className="h-5 w-5 text-accent-foreground" />
            </div>
            <form onSubmit={handleSubmit} className="flex-1">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  ref={inputRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={selectedText ? "What should I do with this text?" : "Type a command or ask anything..."}
                  className="h-12 w-full rounded-lg bg-input pl-10 pr-4 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-accent"
                />
              </div>
            </form>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              className="h-10 w-10 text-muted-foreground hover:text-foreground"
            >
              <X className="h-5 w-5" />
            </Button>
          </div>

          {/* Selected Text Preview */}
          {selectedText && (
            <div className="border-b border-border px-4 py-3">
              <p className="text-xs font-medium text-muted-foreground mb-1">Selected Text</p>
              <p className="text-sm text-foreground line-clamp-2 italic">"{selectedText}"</p>
            </div>
          )}

          {/* Response Area */}
          {(isProcessing || response) && (
            <div className="border-b border-border p-4">
              {isProcessing ? (
                <div className="flex items-center gap-3">
                  <Loader2 className="h-5 w-5 animate-spin text-accent" />
                  <span className="text-sm text-muted-foreground">Processing your request...</span>
                </div>
              ) : response ? (
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    <span className="text-sm font-medium text-foreground">AI Suggestion</span>
                  </div>
                  <p className="text-sm text-muted-foreground leading-relaxed">{response}</p>
                  <div className="flex gap-2">
                    <Button size="sm" className="bg-accent text-accent-foreground hover:bg-accent/80">
                      Apply Changes
                    </Button>
                    <Button size="sm" variant="outline" className="bg-transparent">
                      Copy
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setResponse(null)}>
                      Dismiss
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {/* Quick Commands */}
          {!response && (
            <div className="max-h-72 overflow-y-auto p-2">
              <p className="px-3 py-2 text-xs font-medium text-muted-foreground">
                {input.startsWith("/") ? "Commands" : "Quick Actions"}
              </p>
              <div className="space-y-1">
                {filteredCommands.map((cmd) => (
                  <button
                    key={cmd.command}
                    type="button"
                    onClick={() => executeCommand(cmd.command)}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-secondary"
                  >
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-secondary">
                      <cmd.icon className="h-4 w-4 text-accent" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-foreground">{cmd.label}</p>
                      <p className="text-xs text-muted-foreground">{cmd.description}</p>
                    </div>
                    <kbd className="rounded bg-muted px-2 py-1 text-[10px] text-muted-foreground">
                      /{cmd.command}
                    </kbd>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-border px-4 py-3">
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <kbd className="rounded bg-muted px-1.5 py-0.5">Tab</kbd>
                <span>to autocomplete</span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="rounded bg-muted px-1.5 py-0.5">Esc</kbd>
                <span>to close</span>
              </span>
            </div>
            <Button
              size="sm"
              onClick={handleSubmit}
              disabled={!input.trim() && !selectedText}
              className="gap-2 bg-accent text-accent-foreground hover:bg-accent/80"
            >
              <Send className="h-3.5 w-3.5" />
              Run
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

