"use client";

import { Download, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface TopBarProps {
  isChatOpen: boolean;
  onToggleChat: () => void;
  title?: string;
  statusText?: string;
}

export function TopBar({
  isChatOpen,
  onToggleChat,
  title = "Task",
  statusText,
}: TopBarProps) {
  return (
    <div className="flex h-12 items-center justify-between border-b border-border bg-card px-4">
      <div className="flex items-center gap-4">
        <h1 className="text-sm font-medium text-foreground">{title}</h1>
        {statusText && (
          <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
            {statusText}
          </span>
        )}
      </div>
    </div>
  );
}


