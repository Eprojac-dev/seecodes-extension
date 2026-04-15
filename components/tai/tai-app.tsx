"use client";

import { useMemo, useState } from "react";
import { FileText, Code, GitPullRequest, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { TopBar } from "@/components/top-bar";
import { TaskPanel } from "@/components/task-panel";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import type { TaiBridge, TaiChatMessage, TaiImplementationSection } from "@/components/tai/types";
import { Button } from "@/components/ui/button";

import { TaiResearchPanel } from "@/components/tai/research-panel";
import { ImplementationChat } from "@/components/tai/implementation-chat";
import { PRReview } from "@/components/pr-review";
import { Sidebar } from "@/components/sidebar";

type TaiAppProps = {
  bridge: TaiBridge;
};

function formatTaskTitle(taskId: string, title: string) {
  if (!taskId) return title;
  return `${taskId}: ${title}`.trim();
}

export function TaiApp({ bridge }: TaiAppProps) {
  const { doc, l10n, connected, status, updateDoc, openExternal } = bridge;
  const [localTab, setLocalTab] = useState(doc.ui.activeTab || "research");

  const t = useMemo(
    () => (key: string, fallback?: string) => l10n[key] || fallback || key,
    [l10n]
  );

  if (doc.ui.isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="h-8 w-8 animate-spin text-accent" />
          <p className="text-sm text-muted-foreground">
            {t("loading", "Loading task context...")}
          </p>
        </div>
      </div>
    );
  }

  const activeTab = doc.ui.activeTab || localTab;

  const handleTabChange = (value: string) => {
    const next = value as "research" | "implementation" | "review";
    setLocalTab(next);
    updateDoc((prev) => ({
      ...prev,
      ui: { ...prev.ui, activeTab: next },
    }));
  };

  const handleResearchContentChange = (content: string) => {
    updateDoc((prev) => ({
      ...prev,
      research: { ...prev.research, content },
    }));
  };

  const handleUndoToContent = (content: string) => {
    updateDoc((prev) => ({
      ...prev,
      research: { ...prev.research, content },
    }));
  };

  const handleResearchAiAction = async (
    action: string,
    selectedText: string,
    customPrompt?: string
  ) => {
    return bridge.requestResearchAction({
      action,
      selectedText,
      customPrompt,
    });
  };

  const researchBusy = status.research === "running" || doc.research.isGenerating;

  const handleImplementationSend = async (prompt: string) => {
    let snapshotId: string | undefined;

    try {
      const vcsState = await bridge.requestVcsState();
      snapshotId = vcsState?.head?.commit || vcsState?.head?.value;
    } catch {
      snapshotId = undefined;
    }

    const message: TaiChatMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: "user",
      content: prompt,
      timestamp: new Date().toISOString(),
      type: "text",
      snapshotId,
    };

    updateDoc((prev) => ({
      ...prev,
      implementation: {
        ...prev.implementation,
        messages: [...prev.implementation.messages, message],
      },
    }));

    bridge.runImplementation({
      prompt,
      settings: doc.implementation.settings,
    });
  };

  const handleImplementationSettingsChange = (
    settings: Partial<typeof doc.implementation.settings>
  ) => {
    updateDoc((prev) => ({
      ...prev,
      implementation: {
        ...prev.implementation,
        settings: { ...prev.implementation.settings, ...settings },
      },
    }));
  };

  const handleUpdateImplementation = (
    updater: (prev: TaiImplementationSection) => TaiImplementationSection
  ) => {
    updateDoc((prev) => ({
      ...prev,
      implementation: updater(prev.implementation),
    }));
  };

  const handleReviewSend = (diffText: string) => {
    updateDoc((prev) => ({
      ...prev,
      diff: {
        ...prev.diff,
        reviewInput: diffText,
        messages: [
          ...prev.diff.messages,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            role: "user",
            content: diffText,
            timestamp: new Date().toISOString(),
            type: "review",
          },
        ],
      },
    }));

    bridge.runReview({
      diffText,
      settings: doc.diff.settings,
    });
  };

  const activeStatus = status[activeTab];
  const isRunning = activeStatus === "running";

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <div className="flex flex-1 flex-col overflow-hidden">
        <TopBar
          isChatOpen={false}
          onToggleChat={() => {}}
          title={formatTaskTitle(doc.task.id, doc.task.title)}
          statusText={connected ? t("statusConnected") : t("statusDisconnected")}
        />

        <div className="flex flex-1 flex-col overflow-y-auto">
          <TaskPanel
            taskId={doc.task.id}
            title={doc.task.title}
            status={doc.task.status}
            priority={doc.task.priority}
            assignee={doc.task.assignee}
            dueDate={doc.task.dueDate}
            labels={doc.task.labels}
            project={doc.task.project}
            description={doc.task.descriptionMd}
            attachments={doc.task.attachments}
            url={doc.task.url}
            onOpenExternal={openExternal}
          />

          <Tabs
            value={activeTab}
            onValueChange={handleTabChange}
            className="flex flex-col min-h-[calc(100vh-120px)]"
          >
            <div className="flex items-center justify-between border-b border-border bg-card px-4 sticky top-0 z-10">
              <TabsList className="h-11 bg-transparent p-0">
                <TabsTrigger
                  value="research"
                  className={cn(
                    "relative h-11 gap-2 rounded-none border-b-2 border-transparent px-4 data-[state=active]:border-accent data-[state=active]:bg-transparent data-[state=active]:shadow-none",
                    "text-muted-foreground data-[state=active]:text-foreground"
                  )}
                >
                  <FileText className="h-4 w-4" />
                  <span>{t("tabResearch")}</span>
                </TabsTrigger>
                <TabsTrigger
                  value="implementation"
                  className={cn(
                    "relative h-11 gap-2 rounded-none border-b-2 border-transparent px-4 data-[state=active]:border-accent data-[state=active]:bg-transparent data-[state=active]:shadow-none",
                    "text-muted-foreground data-[state=active]:text-foreground"
                  )}
                >
                  <Code className="h-4 w-4" />
                  <span>{t("tabImplementation")}</span>
                </TabsTrigger>
                <TabsTrigger
                  value="review"
                  className={cn(
                    "relative h-11 gap-2 rounded-none border-b-2 border-transparent px-4 data-[state=active]:border-accent data-[state=active]:bg-transparent data-[state=active]:shadow-none",
                    "text-muted-foreground data-[state=active]:text-foreground"
                  )}
                >
                  <GitPullRequest className="h-4 w-4" />
                  <span>{t("tabReview")}</span>
                </TabsTrigger>
              </TabsList>

              <div className="flex items-center gap-2">
                {isRunning && (
                  <>
                    <span className="text-xs text-muted-foreground hidden sm:inline">
                      {t("statusRunning")}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-red-500 hover:text-red-600 hover:bg-red-500/10"
                      onClick={() => bridge.cancel(activeTab)}
                      title="Cancel running task"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </>
                )}
              </div>
            </div>

            <TabsContent
              value="research"
              className="mt-0 flex-1 data-[state=active]:flex flex-col relative"
            >
              <div className="flex flex-1">
                <Sidebar onUndoToContent={handleUndoToContent} />
                <div className="flex-1 overflow-hidden relative">
                  <TaiResearchPanel
                    content={doc.research.content}
                    settings={doc.research.settings}
                    onContentChange={handleResearchContentChange}
                    onAiAction={({ action, selectedText, customPrompt }) =>
                      handleResearchAiAction(action, selectedText, customPrompt)
                    }
                    isRunning={researchBusy}
                    l10n={l10n}
                  />
                </div>
              </div>

              {researchBusy && (
                <div className="pointer-events-none absolute right-4 top-4 z-40 flex items-center gap-2 rounded-full border border-border bg-card/90 px-3 py-1.5 text-xs text-foreground shadow">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                  <span>{t("statusRunning", "Running...")}</span>
                </div>
              )}
            </TabsContent>

            <TabsContent value="implementation" className="mt-0 flex-1 flex flex-col">
              <ImplementationChat
                messages={doc.implementation.messages}
                branchPoints={doc.implementation.branches}
                settings={doc.implementation.settings}
                onSend={handleImplementationSend}
                onUpdateSettings={handleImplementationSettingsChange}
                onUpdateImplementation={handleUpdateImplementation}
                onRequestWorkspaceContext={bridge.requestWorkspaceContext}
                onRequestVcsDiff={bridge.requestVcsDiff}
                onApplyDiffs={async (diffs, message) =>
                  bridge.applyImplementationDiffs({ diffs, message })
                }
                onRestoreSnapshot={bridge.restoreVcsState}
                onRequestAddContextFolder={bridge.requestAddContextFolder}
                onRequestTokenEstimate={bridge.requestTokenEstimate}
                onRequestAnalysis={bridge.requestAnalysis}
                isRunning={status.implementation === "running"}
                l10n={l10n}
              />
            </TabsContent>

            <TabsContent value="review" className="mt-0 flex-1 flex flex-col">
              <PRReview
                diffInput={doc.diff.reviewInput}
                reviewOutput={doc.diff.reviewOutput}
                onAnalyze={handleReviewSend}
                isAnalyzing={status.review === "running"}
              />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}
