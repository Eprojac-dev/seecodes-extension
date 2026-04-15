"use client";

import {
  Sparkles,
  ArrowDownNarrowWide,
  ArrowUpNarrowWide,
  Copy,
  Wand2,
} from "lucide-react";
import { useEffect, useState } from "react";

interface ContextMenuProps {
  x: number;
  y: number;
  selectedText: string;
  onClose: () => void;
  onAction: (action: string) => void;
  onOpenCommand: () => void;
}

const aiActions = [
  { icon: Sparkles, label: "Improve", command: "improve" },
  { icon: ArrowDownNarrowWide, label: "Simplify", command: "simplify" },
  { icon: ArrowUpNarrowWide, label: "Elaborate", command: "elaborate" },
];

export function ContextMenu({ x, y, selectedText, onClose, onAction, onOpenCommand }: ContextMenuProps) {
  const [position, setPosition] = useState({ x, y });

  useEffect(() => {
    const menuWidth = 400;
    const menuHeight = 80;
    const padding = 16;

    let adjustedX = x;
    let adjustedY = y;

    if (adjustedX + menuWidth > window.innerWidth - padding) {
      adjustedX = window.innerWidth - menuWidth - padding;
    }
    if (adjustedX < padding) adjustedX = padding;

    if (adjustedY + menuHeight > window.innerHeight - padding) {
      adjustedY = y - menuHeight - 10;
    }
    if (adjustedY < padding) adjustedY = padding;

    setPosition({ x: adjustedX, y: adjustedY });
  }, [x, y]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handleAction = (command: string) => {
    onAction(command);
    onClose();
  };

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
      />

      {/* Menu - Horizontal Single Line */}
      <div
        className="fixed z-50 animate-in fade-in-0 zoom-in-95 rounded-xl border border-border bg-popover shadow-2xl overflow-hidden"
        style={{ left: position.x, top: position.y }}
      >
        <div className="flex items-center gap-0.5 p-1.5">
          {/* AI Actions - Horizontal */}
          {aiActions.map((action) => (
            <button
              key={action.command}
              type="button"
              onClick={() => handleAction(action.command)}
              className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <action.icon className="h-4 w-4 text-accent" />
              <span>{action.label}</span>
            </button>
          ))}

          <div className="mx-1 h-6 w-px bg-border" />

          {/* Ask AI */}
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenCommand();
            }}
            className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <Wand2 className="h-4 w-4 text-accent" />
            <span>Ask AI</span>
          </button>

          <div className="mx-1 h-6 w-px bg-border" />

          {/* Copy */}
          <button
            type="button"
            onClick={() => handleAction("copy")}
            className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-popover-foreground transition-colors hover:bg-secondary"
          >
            <Copy className="h-4 w-4 text-muted-foreground" />
            <span>Copy</span>
          </button>
        </div>
      </div>
    </>
  );
}

