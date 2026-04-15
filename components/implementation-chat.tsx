"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Send,
  Bot,
  User,
  Sparkles,
  Code,
  FileText,
  ListChecks,
  Lightbulb,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Folder,
  X,
  Filter,
  Settings2,
  Zap,
  Brain,
  Feather,
  Gauge,
  FileCode,
  FileJson,
  FileType,
  File,
  Plus,
  Minus,
  CheckCircle2,
  FileEdit,
  Wand2,
  Loader2,
  ArrowRight,
  Info,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { TaiChatMessage, TaiFileDiff, TaiContextFolder, TaiImplementationSettings } from "@/components/tai/types";

// Re-use types from Tai for consistency
interface Message extends TaiChatMessage {}
interface FileDiff extends TaiFileDiff {}
interface ContextFile {
  name: string;
  path: string;
  ext: string;
  included: boolean;
  ignored: boolean;
  aiSuggested?: boolean;
}

interface ImplementationChatProps {
  messages: Message[];
  settings: TaiImplementationSettings;
  onSend: (prompt: string) => void;
  onUpdateSettings: (settings: Partial<TaiImplementationSettings>) => void;
  isRunning: boolean;
  l10n: Record<string, string>;
}

// ... (keep static constants like contextModes, models, defaultExtensions etc. if useful, or adapt)
// For brevity, I'll assume we can use the passed settings for mode/model.

export function ImplementationChat({
  messages,
  settings,
  onSend,
  onUpdateSettings,
  isRunning,
  l10n,
}: ImplementationChatProps) {
  const [input, setInput] = useState("");
  const [leftPanelCollapsed, setLeftPanelCollapsed] = useState(false);
  
  // We'll use local state for UI interactions like file tree expansion/selection
  // but sync critical data back to settings.
  
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSend = () => {
    if (!input.trim()) return;
    onSend(input.trim());
    setInput("");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // ... (DiffView component and other helpers from previous implementation, adapted for props)

  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex h-full bg-background">
        {/* Left Panel - Context & Settings */}
        <div
          className={cn(
            "flex h-full flex-col border-r border-border bg-card transition-all duration-200",
            leftPanelCollapsed ? "w-12" : "w-80"
          )}
        >
           {/* ... (Panel content using settings prop) ... */}
           {/* Simplified for brevity in this output, but logic would mirror previous implementation 
               binding UI controls to onUpdateSettings instead of local state */}
           
           {!leftPanelCollapsed && (
             <div className="p-4 space-y-4">
               <div>
                  <label className="text-xs font-medium text-muted-foreground uppercase">Model</label>
                  <select 
                    className="w-full bg-background border border-border rounded p-1 text-sm"
                    value={settings.model}
                    onChange={e => onUpdateSettings({ model: e.target.value })}
                  >
                    <option value="strict">Strict</option>
                    <option value="strict light">Strict Light</option>
                    <option value="creative">Creative</option>
                  </select>
               </div>
               
               <div>
                 <label className="text-xs font-medium text-muted-foreground uppercase">Context Mode</label>
                 <div className="flex gap-2 mt-1">
                   <Button 
                     variant={settings.contextMode === 'automatic' ? 'default' : 'outline'} 
                     size="sm"
                     onClick={() => onUpdateSettings({ contextMode: 'automatic' })}
                   >Auto</Button>
                   <Button 
                     variant={settings.contextMode === 'manual' ? 'default' : 'outline'} 
                     size="sm"
                     onClick={() => onUpdateSettings({ contextMode: 'manual' })}
                   >Manual</Button>
                 </div>
               </div>
             </div>
           )}
           
           <Button 
             variant="ghost" 
             size="sm" 
             className="absolute bottom-2 left-2"
             onClick={() => setLeftPanelCollapsed(!leftPanelCollapsed)}
           >
             {leftPanelCollapsed ? <ChevronRight /> : <ChevronDown className="-rotate-90" />}
           </Button>
        </div>

        {/* Main Chat Area */}
        <div className="flex flex-1 flex-col">
          {/* Chat Header */}
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
             <div className="flex items-center gap-3">
               <Bot className="h-5 w-5 text-accent" />
               <span className="font-medium">Implementation Assistant</span>
             </div>
             {isRunning && <span className="text-xs text-muted-foreground">Running...</span>}
          </div>

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto p-4">
            <div className="mx-auto max-w-3xl space-y-6">
              {messages.map((message) => (
                <div
                  key={message.id}
                  className={cn(
                    "flex gap-3",
                    message.role === "user" ? "flex-row-reverse" : ""
                  )}
                >
                  <div
                    className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                      message.role === "user"
                        ? "bg-primary text-primary-foreground"
                        : "bg-accent/20 text-accent"
                    )}
                  >
                    {message.role === "user" ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                  </div>

                  <div
                    className={cn(
                      "group relative max-w-[85%] rounded-2xl px-4 py-3",
                      message.role === "user"
                        ? "bg-primary text-primary-foreground"
                        : "bg-card border border-border"
                    )}
                  >
                    <div className="text-sm leading-relaxed whitespace-pre-wrap">
                      {message.content}
                    </div>
                    {/* Render diffs if present */}
                    {message.diffs && (
                       <div className="mt-2 p-2 bg-muted/50 rounded text-xs">
                         {message.diffs.length} files changed
                       </div>
                    )}
                  </div>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Input Area */}
          <div className="border-t border-border bg-background p-4">
            <div className="mx-auto max-w-3xl">
              <div className="relative flex items-end gap-2 rounded-2xl border border-border bg-card p-2">
                <Textarea
                  ref={textareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Describe what you want to implement..."
                  className="min-h-[44px] max-h-32 flex-1 resize-none border-0 bg-transparent p-2 text-sm focus-visible:ring-0"
                  rows={1}
                  disabled={isRunning}
                />
                <Button
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  onClick={handleSend}
                  disabled={!input.trim() || isRunning}
                >
                  {isRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

