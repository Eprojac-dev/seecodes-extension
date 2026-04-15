"use client";

import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  Send,
  Bot,
  User,
  Sparkles,
  RefreshCw,
  Folder,
  Loader2,
  FolderPlus,
  Trash2,
  Layers,
  Filter,
  ChevronDown,
  Wand2,
  Gauge,
  Brain,
  ChevronRight,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import type {
  TaiChatMessage,
  TaiFileDiff,
  TaiImplementationSettings,
  TaiImplementationSection,
  TaiWorkspaceContext,
  TaiVcsDiffResult,
  TaiBranchPoint,
  TaiTokenEstimate,
  TaiContextFolder,
} from "@/components/tai/types";
import { FileTreePanel, buildFileTree, ContextFile, ExtensionsFilter } from "./implementation/file-tree";
import { DiffView } from "./implementation/diff-view";
import { BranchIndicator, CodeChangeMessage } from "./implementation/branching";

interface ImplementationChatProps {
  messages: TaiChatMessage[];
  branchPoints?: TaiBranchPoint[];
  settings: TaiImplementationSettings;
  onSend: (prompt: string) => void;
  onUpdateSettings: (settings: Partial<TaiImplementationSettings>) => void;
  onUpdateImplementation: (
    updater: (prev: TaiImplementationSection) => TaiImplementationSection
  ) => void;
  onRequestWorkspaceContext: (contextFolders?: TaiContextFolder[]) => Promise<TaiWorkspaceContext>;
  onRequestVcsDiff: () => Promise<TaiVcsDiffResult>;
  onApplyDiffs: (diffs: TaiFileDiff[], message?: string) => Promise<boolean>;
  onRestoreSnapshot: (target: string) => Promise<boolean>;
  onRequestAddContextFolder?: () => Promise<TaiContextFolder[]>;
  onRequestTokenEstimate: (model: string, files: string[], prompt: string, contextFolders?: TaiContextFolder[], mode?: string) => Promise<TaiTokenEstimate>;
  onRequestAnalysis: (prompt: string) => Promise<string[]>;
  isRunning: boolean;
  l10n: Record<string, string>;
}

const AVAILABLE_MODELS = [
    { id: 'strict', name: 'Strict', icon: Gauge, description: 'Precise, factual responses' },
    { id: 'creative', name: 'Creative', icon: Brain, description: 'Exploratory, innovative' }
];

export function ImplementationChat({
  messages,
  branchPoints = [],
  settings,
  onSend,
  onUpdateSettings,
  onUpdateImplementation,
  onRequestWorkspaceContext,
  onRequestVcsDiff,
  onApplyDiffs,
  onRestoreSnapshot,
  onRequestAddContextFolder,
  onRequestTokenEstimate,
  onRequestAnalysis,
  isRunning,
  l10n,
}: ImplementationChatProps) {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [excludedFiles, setExcludedFiles] = useState<string[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [tokenEst, setTokenEst] = useState<TaiTokenEstimate | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  
  // Extension filters state
  const [selectedExts, setSelectedExts] = useState<Set<string>>(new Set(settings.extensionFilters || []));
  const [showExcluded, setShowExcluded] = useState(settings.showGitIgnore || false);

  // Suggested files from AI analysis
  const [suggestedFiles, setSuggestedFiles] = useState<string[]>([]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);

  const t = useMemo(
    () => (key: string, fallback?: string) => l10n[key] || fallback || key,
    [l10n]
  );

  useEffect(() => {
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Sync settings back to state on mount/change
  useEffect(() => {
      if (settings.extensionFilters) {
          setSelectedExts(new Set(settings.extensionFilters));
      }
      setShowExcluded(!!settings.showGitIgnore);
  }, [settings.extensionFilters, settings.showGitIgnore]);

  const loadFiles = async (contextFoldersOverride?: TaiContextFolder[]) => {
      setLoadingFiles(true);
      try {
          const ctx = await onRequestWorkspaceContext(
            contextFoldersOverride ?? settings.contextFolders
          );
          if (!mountedRef.current) return;
          if (ctx.files) {
              setFiles(ctx.files);
              setExcludedFiles(ctx.excludedFiles || []);
              
              // Init extension filters if empty
              if (!settings.extensionFilters || settings.extensionFilters.length === 0) {
                  const exts = new Set<string>();
                  ctx.files.forEach(f => {
                     const ext = f.split('.').pop();
                     if (ext) exts.add(`.${ext}`);
                     else exts.add("no-ext");
                  });
                  setSelectedExts(exts);
                  onUpdateSettings({ extensionFilters: Array.from(exts) });
              }
          }
      } catch (e) {
          console.error("Failed to load workspace context", e);
      } finally {
          if (mountedRef.current) setLoadingFiles(false);
      }
  };

  // Load files on mount + when context folders change
  useEffect(() => {
    loadFiles();
  }, [onRequestWorkspaceContext, settings.contextFolders]);

  useEffect(() => {
    const timer = setTimeout(() => {
       const included = settings.includedFiles;
       onRequestTokenEstimate(settings.model, included, input, settings.contextFolders, settings.contextMode)
         .then(est => setTokenEst(est))
         .catch(() => setTokenEst(null));
    }, 500);
    return () => clearTimeout(timer);
  }, [input, settings.includedFiles, settings.contextFolders, settings.model, settings.contextMode, onRequestTokenEstimate]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isRunning]);

  const handleFileToggle = (path: string) => {
    const included = new Set(settings.includedFiles);
    if (included.has(path)) {
      included.delete(path);
    } else {
      included.add(path);
    }
    onUpdateSettings({ includedFiles: Array.from(included) });
  };

  const handleAddFolder = async () => {
      try {
        if (!onRequestAddContextFolder) {
            console.error("onRequestAddContextFolder is not defined");
            return;
        }
        const newFolders = await onRequestAddContextFolder();
        if (newFolders && newFolders.length > 0) {
            const currentPaths = new Set((settings.contextFolders || []).map(f => f.path));
            const uniqueNew = newFolders.filter(f => !currentPaths.has(f.path));
            
            if (uniqueNew.length > 0) {
                onUpdateSettings({ contextFolders: [...(settings.contextFolders || []), ...uniqueNew] });
            }
        }
      } catch (e) {
          console.error("Failed to add context folder:", e);
      }
  };

  const handleAnalyze = async () => {
      if (!input.trim()) return;
      setAnalyzing(true);
      try {
          const files = await onRequestAnalysis(input);
          if (files && files.length > 0) {
              setSuggestedFiles(files);
              onUpdateSettings({ includedFiles: files });
          }
      } catch (e) {
          console.error("Analysis failed", e);
      } finally {
          setAnalyzing(false);
      }
  };

  const handleRestartAnalysis = () => {
      setSuggestedFiles([]);
      onUpdateSettings({ includedFiles: [] });
      setInput("");
  };

  const handleSend = () => {
      if (!input.trim()) return;
      onSend(input);
      setInput("");
      setSuggestedFiles([]);
  };

  const isSemiAuto = settings.contextMode === "semi-automatic";
  const hasIncludedFiles = settings.includedFiles.length > 0;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (isSemiAuto && !hasIncludedFiles) handleAnalyze();
        else handleSend();
    }
  };

  const handleExtensionToggle = (ext: string) => {
      const next = new Set(selectedExts);
      const isSelecting = !next.has(ext);
      
      if (isSelecting) {
          next.add(ext);
          const filesToAdd = files.filter(f => {
              const fExt = f.split('.').pop() ? `.${f.split('.').pop()}` : 'no-ext';
              return fExt === ext;
          });
          
          if (filesToAdd.length > 0) {
              const newIncluded = new Set(settings.includedFiles);
              filesToAdd.forEach(f => newIncluded.add(f));
              onUpdateSettings({ 
                  extensionFilters: Array.from(next),
                  includedFiles: Array.from(newIncluded)
              });
          } else {
              onUpdateSettings({ extensionFilters: Array.from(next) });
          }
      } else {
          next.delete(ext);
          onUpdateSettings({ extensionFilters: Array.from(next) });
      }
      setSelectedExts(next);
  };

  const handleApplyHunk = async (msgId: string, fileId: string, hunkId: string) => {
    // 1. Optimistic UI update
    onUpdateImplementation((prev) => {
      const msgIndex = prev.messages.findIndex((m) => m.id === msgId);
      if (msgIndex === -1) return prev;

      const newMessages = [...prev.messages];
      const msg = { ...newMessages[msgIndex] };

      if (!msg.diffs) return prev;

      msg.diffs = msg.diffs.map((f) => {
        if (f.id !== fileId) return f;
        return {
          ...f,
          hunks: f.hunks.map((h) =>
            h.id === hunkId ? { ...h, applied: true, rejected: false } : h
          ),
        };
      });

      newMessages[msgIndex] = msg;
      return { ...prev, messages: newMessages };
    });

    // 2. Perform Apply (Backend)
    const msg = messages.find((m) => m.id === msgId);
    const file = msg?.diffs?.find((f) => f.id === fileId);
    const hunk = file?.hunks.find((h) => h.id === hunkId);

    if (file && hunk) {
      const singleHunkDiff = {
        ...file,
        hunks: [hunk],
      };
      await onApplyDiffs([singleHunkDiff], msg?.snapshotId);
    }
  };

  const handleRejectHunk = (msgId: string, fileId: string, hunkId: string) => {
    onUpdateImplementation((prev) => {
      const msgIndex = prev.messages.findIndex((m) => m.id === msgId);
      if (msgIndex === -1) return prev;

      const newMessages = [...prev.messages];
      const msg = { ...newMessages[msgIndex] };

      if (!msg.diffs) return prev;

      msg.diffs = msg.diffs.map((f) => {
        if (f.id !== fileId) return f;
        return {
          ...f,
          hunks: f.hunks.map((h) =>
            h.id === hunkId ? { ...h, applied: false, rejected: true } : h
          ),
        };
      });

      newMessages[msgIndex] = msg;
      return { ...prev, messages: newMessages };
    });
  };

  const handleApplyFile = async (msgId: string, fileId: string) => {
    const msg = messages.find((m) => m.id === msgId);
    const file = msg?.diffs?.find((f) => f.id === fileId);

    if (file) {
      // Optimistic update
      onUpdateImplementation((prev) => {
        const msgIndex = prev.messages.findIndex((m) => m.id === msgId);
        if (msgIndex === -1) return prev;
        const newMessages = [...prev.messages];
        const m = { ...newMessages[msgIndex] };
        if (m.diffs) {
          m.diffs = m.diffs.map((f) =>
            f.id === fileId
              ? { ...f, applied: true, hunks: f.hunks.map((h) => ({ ...h, applied: true })) }
              : f
          );
        }
        newMessages[msgIndex] = m;
        return { ...prev, messages: newMessages };
      });

      await onApplyDiffs([file], msg?.snapshotId);
    }
  };

  const handleRejectFile = (msgId: string, fileId: string) => {
    onUpdateImplementation((prev) => {
      const msgIndex = prev.messages.findIndex((m) => m.id === msgId);
      if (msgIndex === -1) return prev;
      const newMessages = [...prev.messages];
      const m = { ...newMessages[msgIndex] };
      if (m.diffs) {
        m.diffs = m.diffs.map((f) =>
          f.id === fileId
            ? { ...f, rejected: true, hunks: f.hunks.map((h) => ({ ...h, rejected: true })) }
            : f
        );
      }
      newMessages[msgIndex] = m;
      return { ...prev, messages: newMessages };
    });
  };

  const handleApplyAll = async (msgId: string) => {
    const msg = messages.find((m) => m.id === msgId);
    if (!msg?.diffs) return;

    // Filter out already rejected or applied hunks
    const toApply = msg.diffs.map(f => ({
      ...f,
      hunks: f.hunks.filter(h => !h.rejected && !h.applied)
    })).filter(f => f.hunks.length > 0);

    if (toApply.length === 0) return;

    // Optimistic update
    onUpdateImplementation((prev) => {
      const msgIndex = prev.messages.findIndex((m) => m.id === msgId);
      if (msgIndex === -1) return prev;
      const newMessages = [...prev.messages];
      const m = { ...newMessages[msgIndex] };
      if (m.diffs) {
        m.diffs = m.diffs.map((f) => ({
          ...f,
          applied: !f.rejected, // crude approximation for file status
          hunks: f.hunks.map((h) => !h.rejected ? { ...h, applied: true } : h)
        }));
      }
      newMessages[msgIndex] = m;
      return { ...prev, messages: newMessages };
    });

    await onApplyDiffs(toApply, msg.snapshotId);
  };

  const handleRejectAll = (msgId: string) => {
    onUpdateImplementation((prev) => {
      const msgIndex = prev.messages.findIndex((m) => m.id === msgId);
      if (msgIndex === -1) return prev;
      const newMessages = [...prev.messages];
      const m = { ...newMessages[msgIndex] };
      if (m.diffs) {
        m.diffs = m.diffs.map((f) => ({
          ...f,
          rejected: true,
          hunks: f.hunks.map((h) => ({ ...h, rejected: true }))
        }));
      }
      newMessages[msgIndex] = m;
      return { ...prev, messages: newMessages };
    });
  };

  const renderContextPanel = () => {
      const displayFiles = showExcluded ? [...files, ...excludedFiles] : files;
      const isAuto = settings.contextMode === "automatic";
      
      const fileTreeItems: ContextFile[] = displayFiles.map(f => {
          const ext = f.split('.').pop() ? `.${f.split('.').pop()}` : 'no-ext';
          const isVisible = selectedExts.has(ext);
          
          return {
              name: f.split('/').pop() || f,
              path: f,
              ext,
              included: settings.includedFiles.includes(f),
              ignored: !isVisible, 
              aiSuggested: suggestedFiles.includes(f)
          };
      }).filter(f => !f.ignored);

      const tree = buildFileTree(fileTreeItems);

      return (
          <div className="flex flex-col h-full overflow-hidden border-r border-border bg-card w-80 flex-shrink-0 transition-all">
              <div className="p-4 border-b border-border space-y-4">
                  <div className="flex justify-between items-center">
                      <span className="text-xs font-semibold uppercase text-muted-foreground">Settings</span>
                      <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setIsSidebarOpen(false)}>
                          <ChevronRight className="h-4 w-4 rotate-180" />
                      </Button>
                  </div>
                  <Tabs 
                    value={settings.contextMode} 
                    onValueChange={(v) => onUpdateSettings({ contextMode: v as any })}
                    className="w-full"
                  >
                    <TabsList className="w-full grid grid-cols-3 h-8 bg-muted/50 p-0.5">
                        <TabsTrigger value="automatic" className="text-[10px] px-1 h-7">Auto</TabsTrigger>
                        <TabsTrigger value="semi-automatic" className="text-[10px] px-1 h-7">Semi</TabsTrigger>
                        <TabsTrigger value="manual" className="text-[10px] px-1 h-7">Manual</TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <div>
                    <label className="mb-2 block text-xs font-medium text-muted-foreground uppercase tracking-wide">Model</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      {AVAILABLE_MODELS.map((m) => {
                        const Icon = m.icon;
                        const active = settings.model === m.id;
                        return (
                          <button
                            key={m.id}
                            onClick={() => onUpdateSettings({ model: m.id })}
                            className={cn(
                              "flex flex-col items-start gap-0.5 rounded-lg border p-2 text-left transition-colors",
                              active
                                ? "border-accent bg-accent/10 text-accent"
                                : "border-border bg-background hover:bg-muted/50 text-foreground"
                            )}
                          >
                            <div className="flex items-center gap-1.5">
                              <Icon className="h-3.5 w-3.5" />
                              <span className="text-xs font-medium">{m.name}</span>
                            </div>
                            <span className="text-[10px] text-muted-foreground">{m.description}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
              </div>

              <div className="p-4 space-y-4 border-b border-border bg-muted/10">
                  <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase text-muted-foreground flex items-center gap-2">
                          <Layers className="h-4 w-4" /> Context
                      </h3>
                      <div className="flex gap-1">
                          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => loadFiles()}>
                              <RefreshCw className={cn("h-3.5 w-3.5", loadingFiles && "animate-spin")} />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => onUpdateSettings({ includedFiles: [] })}>
                              <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                      </div>
                  </div>

                  <div className="space-y-2">
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground uppercase">
                          <span>Folders</span>
                          <Button variant="ghost" size="icon" className="h-5 w-5" onClick={handleAddFolder} type="button">
                              <FolderPlus className="h-3 w-3" />
                          </Button>
                      </div>
                      {(settings.contextFolders || []).map((cf, idx) => (
                          <div key={idx} className="flex items-center gap-2 text-xs bg-background border border-border p-1.5 rounded-md">
                              <Folder className="h-3 w-3 shrink-0 text-accent" />
                              <span className="truncate flex-1" title={cf.path}>{cf.path.split(/[\\/]/).pop()}</span>
                          </div>
                      ))}
                  </div>

                  <div className={cn(
                      "text-[10px] p-2 rounded border transition-colors",
                      tokenEst && tokenEst.tokens > tokenEst.maxTokens ? "bg-red-500/10 border-red-500/20 text-red-600" : "bg-background border-border text-muted-foreground"
                  )}>
                      {tokenEst ? 
                          `Estimate: ${tokenEst.tokens.toLocaleString()} / ${tokenEst.maxTokens.toLocaleString()} tokens` : 
                          "Estimating..."}
                  </div>
              </div>

              <div className="flex-1 overflow-hidden flex flex-col">
                  {!isAuto && (
                    <div className="p-2 border-b border-border">
                        <Collapsible>
                            <CollapsibleTrigger asChild>
                                <Button variant="ghost" size="sm" className="w-full justify-between text-xs h-7">
                                    <span className="flex items-center gap-2"><Filter className="h-3 w-3" /> Extensions</span>
                                    <ChevronDown className="h-3 w-3" />
                                </Button>
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                                <div className="p-2">
                                    <ExtensionsFilter 
                                        files={files.map(f => ({ name: f, path: f, ext: f.split('.').pop() ? `.${f.split('.').pop()}` : 'no-ext', included: false, ignored: false } as ContextFile))}
                                        selectedExts={selectedExts}
                                        onToggleExt={handleExtensionToggle}
                                    />
                                    <div className="flex items-center gap-2 mt-2 pt-2 border-t border-border">
                                        <Checkbox 
                                            id="show-excluded" 
                                            checked={showExcluded} 
                                            onCheckedChange={(c) => {
                                                const val = !!c;
                                                setShowExcluded(val);
                                                onUpdateSettings({ showGitIgnore: val });
                                            }} 
                                        />
                                        <label htmlFor="show-excluded" className="text-xs cursor-pointer select-none">Show excluded (.gitignore)</label>
                                    </div>
                                </div>
                            </CollapsibleContent>
                        </Collapsible>
                    </div>
                  )}

                  {isAuto ? (
                      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-muted-foreground space-y-3">
                          <Sparkles className="h-8 w-8 text-accent/50" />
                          <p className="text-sm">Automatic Mode</p>
                          <p className="text-xs max-w-[200px]">AI will automatically select relevant files based on your request.</p>
                      </div>
                  ) : (
                      <ScrollArea className="flex-1">
                          <div className="p-2">
                              <FileTreePanel 
                                  tree={tree} 
                                  onToggle={handleFileToggle} 
                                  isLocked={isSemiAuto && !hasIncludedFiles && !analyzing && input.trim().length === 0} 
                              />
                          </div>
                      </ScrollArea>
                  )}
              </div>
          </div>
      );
  };

  return (
    <div className="flex h-full bg-background overflow-hidden relative">
        {/* Left Panel */}
        {isSidebarOpen ? (
            renderContextPanel()
        ) : (
            <div className="absolute left-0 top-0 bottom-0 z-10 p-2">
                <Button variant="ghost" size="icon" className="h-8 w-8 bg-card border border-border shadow-sm rounded-full" onClick={() => setIsSidebarOpen(true)}>
                    <ChevronRight className="h-4 w-4" />
                </Button>
            </div>
        )}

        {/* Main Chat Area */}
        <div className="flex-1 flex flex-col min-w-0 bg-background relative">
            {/* Messages */}
            <div className="flex-1 overflow-y-auto p-4 space-y-6">
                {messages.map((message) => {
                    const branchPoint = branchPoints.find(bp => bp.afterMessageId === message.id);
                    return (
                        <div key={message.id}>
                            {message.type === 'code-change' ? (
                                <CodeChangeMessage message={message} restoredToId={null} onRestore={() => onRestoreSnapshot(message.snapshotId || '')} />
                            ) : (
                                <div className={cn("flex gap-3 max-w-3xl mx-auto", message.role === "user" ? "flex-row-reverse" : "")}>
                                    <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", message.role === "user" ? "bg-primary text-primary-foreground" : "bg-accent/10 text-accent")}>
                                        {message.role === "user" ? <User className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                                    </div>
                                    <div className={cn("flex-1 min-w-0 rounded-2xl px-4 py-3 border", message.role === "user" ? "bg-primary text-primary-foreground border-transparent" : "bg-card border-border")}>
                                        <div className="text-sm whitespace-pre-wrap">{message.content}</div>
                                        {message.diffs && (
                                            <div className="mt-3">
                                                <DiffView 
                                                    diffs={message.diffs}
                                                    onApplyHunk={(fileId, hunkId) => handleApplyHunk(message.id, fileId, hunkId)}
                                                    onRejectHunk={(fileId, hunkId) => handleRejectHunk(message.id, fileId, hunkId)}
                                                    onApplyFile={(fileId) => handleApplyFile(message.id, fileId)}
                                                    onRejectFile={(fileId) => handleRejectFile(message.id, fileId)}
                                                    onApplyAll={() => handleApplyAll(message.id)}
                                                    onRejectAll={() => handleRejectAll(message.id)}
                                                />
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}
                            {/* Branch indicator could be added here if we had branching logic hooked up fully */}
                        </div>
                    );
                })}
                {isRunning && (
                   <div className="flex gap-3 max-w-3xl mx-auto">
                       <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10"><Loader2 className="h-4 w-4 animate-spin text-accent" /></div>
                       <div className="text-xs text-muted-foreground flex items-center">Generating...</div>
                   </div>
                )}
                <div ref={messagesEndRef} />
            </div>

            {/* Input Area */}
            <div className="border-t border-border bg-background p-4">
                <div className="max-w-3xl mx-auto space-y-3">
                    {isSemiAuto && hasIncludedFiles && suggestedFiles.length > 0 && (
                        <div className="flex items-center gap-2 text-xs bg-accent/10 text-accent p-2 rounded border border-accent/20">
                            <Sparkles className="h-3 w-3" />
                            <span>AI suggests including {suggestedFiles.length} files. Review in sidebar.</span>
                        </div>
                    )}

                    <div className="relative flex items-end gap-2 p-2 border rounded-xl bg-card shadow-sm focus-within:ring-2 ring-accent/20 transition-all">
                        <Textarea
                            ref={textareaRef}
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder={isSemiAuto && !hasIncludedFiles ? "Describe task to analyze files..." : "Implementation instructions..."}
                            className="min-h-[44px] max-h-32 flex-1 border-0 bg-transparent resize-none p-1 focus-visible:ring-0"
                            disabled={isRunning || analyzing}
                        />
                        {isSemiAuto && !hasIncludedFiles ? (
                            <Button size="sm" onClick={handleAnalyze} disabled={!input.trim() || analyzing} className="shrink-0 gap-2">
                                {analyzing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                                Prepare
                            </Button>
                        ) : (
                            <div className="flex gap-2 shrink-0">
                                {isSemiAuto && hasIncludedFiles && (
                                    <Button 
                                        size="icon" 
                                        onClick={handleRestartAnalysis} 
                                        disabled={isRunning} 
                                        className="h-9 w-9 bg-orange-500 hover:bg-orange-600 text-white"
                                        title="Restart prompt and file selection"
                                    >
                                        <RotateCcw className="h-4 w-4" />
                                    </Button>
                                )}
                                <Button size="icon" onClick={handleSend} disabled={!input.trim() || isRunning} className="h-9 w-9">
                                    <Send className="h-4 w-4" />
                                </Button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    </div>
  );
}
