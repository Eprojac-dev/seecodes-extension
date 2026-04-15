"use client";

import {
  Sparkles,
  RefreshCw,
  ArrowDownNarrowWide,
  ArrowUpNarrowWide,
  Languages,
  MessageSquare,
  BookOpen,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";

interface AIInlineMenuProps {
  x: number;
  y: number;
  selectedText: string;
  onClose: () => void;
}

const aiActions = [
  { icon: Sparkles, label: "Improve", description: "Enhance clarity & flow" },
  { icon: ArrowDownNarrowWide, label: "Simplify", description: "Make it simpler" },
  { icon: ArrowUpNarrowWide, label: "Elaborate", description: "Add more detail" },
  { icon: RefreshCw, label: "Rewrite", description: "Alternative phrasing" },
  { icon: Languages, label: "Translate", description: "Change language" },
  { icon: BookOpen, label: "Cite", description: "Find supporting sources" },
  { icon: MessageSquare, label: "Explain", description: "Get AI explanation" },
];

export function AIInlineMenu({ x, y, selectedText, onClose }: AIInlineMenuProps) {
  const [position, setPosition] = useState({ x, y });

  useEffect(() => {
    // Adjust position to keep menu in viewport
    const menuWidth = 320;
    const menuHeight = 280;
    const padding = 16;

    let adjustedX = x - menuWidth / 2;
    let adjustedY = y - menuHeight - 10;

    // Keep within horizontal bounds
    if (adjustedX < padding) adjustedX = padding;
    if (adjustedX + menuWidth > window.innerWidth - padding) {
      adjustedX = window.innerWidth - menuWidth - padding;
    }

    // If not enough space above, show below
    if (adjustedY < padding) {
      adjustedY = y + 30;
    }

    setPosition({ x: adjustedX, y: adjustedY });
  }, [x, y]);

  const handleAction = (action: string) => {
    console.log(`AI Action requested: ${action}`);
    onClose();
  };

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        role="button"
        tabIndex={0}
        aria-label="Close menu"
      />

      {/* Menu */}
      <div
        className="fixed z-50 w-80 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 rounded-xl border border-border bg-popover shadow-2xl"
        style={{
          left: position.x,
          top: position.y,
        }}
      >
        {/* Header */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-accent">
            <Sparkles className="h-3.5 w-3.5 text-accent-foreground" />
          </div>
          <span className="text-sm font-medium text-popover-foreground">
            AI Actions
          </span>
          <span className="ml-auto text-xs text-muted-foreground">
            {selectedText.length} chars selected
          </span>
        </div>

        {/* Actions Grid */}
        <div className="grid grid-cols-2 gap-1 p-2">
          {aiActions.map((action) => (
            <Button
              key={action.label}
              variant="ghost"
              onClick={() => handleAction(action.label)}
              className="h-auto flex-col items-start gap-0.5 px-3 py-2.5 text-left hover:bg-accent/10"
            >
              <div className="flex items-center gap-2">
                <action.icon className="h-4 w-4 text-accent" />
                <span className="text-sm font-medium text-popover-foreground">
                  {action.label}
                </span>
              </div>
              <span className="text-xs text-muted-foreground pl-6">
                {action.description}
              </span>
            </Button>
          ))}
        </div>

        {/* Footer */}
        <div className="border-t border-border px-4 py-2">
          <p className="text-center text-xs text-muted-foreground">
            Press{" "}
            <kbd className="rounded bg-muted px-1 py-0.5 text-[10px]">Esc</kbd>{" "}
            to close
          </p>
        </div>
      </div>
    </>
  );
}

