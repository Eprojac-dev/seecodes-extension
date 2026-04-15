"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  TaiBridge,
  TaiChatMessage,
  TaiContextFolder,
  TaiDocument,
  TaiFileDiff,
  TaiStatus,
  TaiTokenEstimate,
  TaiVcsDiffResult,
  TaiVcsState,
  TaiWorkspaceContext,
} from "./types";
import { getVscodeApi } from "../../lib/vs-code-api";

// Re-export for compatibility if needed elsewhere
export { getVscodeApi };

declare global {
  interface Window {
    __TAI_INITIAL_STATE__?: any;
    __TAI_L10N__?: Record<string, string>;
  }
}

const DEFAULT_L10N: Record<string, string> = {
  tabResearch: "Research",
  tabImplementation: "Implementation",
  tabReview: "Review",
  researchTitle: "Research Notes",
  researchPlaceholder: "Start drafting your research...",
  researchAskPlaceholder: "Ask AI to improve or extend this section...",
  implementationTitle: "Implementation Assistant",
  implementationPlaceholder: "Describe what you want to implement...",
  reviewTitle: "AI Code Review",
  reviewPlaceholder: "Paste diff to review...",
  reviewButton: "Analyze PR",
  modelLabel: "Model",
  contextLabel: "Context",
  contextAuto: "Auto",
  contextSemi: "Semi",
  contextManual: "Manual",
  contextFolders: "Context folders",
  statusConnected: "Connected",
  statusDisconnected: "Not connected",
  statusRunning: "Running...",
  diffProposedChanges: "Proposed Changes",
  diffApplyAll: "Apply All Changes",
  diffApply: "Apply",
  diffApplied: "Applied",
  loading: "Loading...",
};

function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function defaultDoc(): TaiDocument {
  return {
    version: 1,
    task: {
      id: "TASK-0000",
      title: "Untitled Task",
      project: "Project",
      status: "open",
      priority: "medium",
      assignee: "Unassigned",
      dueDate: "",
      labels: [],
      descriptionMd: "",
      attachments: [],
      contextFolders: [],
    },
    research: {
      content: "",
      messages: [],
      settings: { model: "strict", autoRun: true },
    },
    implementation: {
      messages: [],
      diffs: [],
      diffText: "",
      settings: {
        model: "strict",
        contextMode: "semi-automatic",
        contextFolders: [],
        includedFiles: [],
      },
      branches: [],
    },
    diff: {
      reviewInput: "",
      reviewOutput: "",
      messages: [],
      settings: { model: "strict" },
    },
    ui: { activeTab: "research", isLoading: true }, // Default to loading to hide empty state
  };
}

function normalizeDoc(input?: TaiDocument): TaiDocument {
  const base = defaultDoc();
  if (!input) return base;

  return {
    ...base,
    ...input,
    task: { ...base.task, ...input.task },
    research: {
      ...base.research,
      ...input.research,
      settings: { ...base.research.settings, ...input.research?.settings },
      messages: input.research?.messages ?? base.research.messages,
    },
    implementation: {
      ...base.implementation,
      ...input.implementation,
      settings: {
        ...base.implementation.settings,
        ...input.implementation?.settings,
      },
      messages: input.implementation?.messages ?? base.implementation.messages,
      diffs: input.implementation?.diffs ?? base.implementation.diffs,
      branches: input.implementation?.branches ?? base.implementation.branches,
    },
    diff: {
      ...base.diff,
      ...input.diff,
      settings: { ...base.diff.settings, ...input.diff?.settings },
      messages: input.diff?.messages ?? base.diff.messages,
    },
    ui: { ...base.ui, ...input.ui },
  };
}

export function useTaiBridge(): TaiBridge {
  const vscode = useMemo(() => getVscodeApi(), []);

  const [doc, setDoc] = useState<TaiDocument>(() =>
    normalizeDoc(window.__TAI_INITIAL_STATE__)
  );
  const [l10n, setL10n] = useState<Record<string, string>>(
    window.__TAI_L10N__ || DEFAULT_L10N
  );
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<TaiStatus>({
    research: "idle",
    implementation: "idle",
    review: "idle",
  });

  // Track if we have received the initial load from VS Code.
  // We block auto-save until this is true to prevent overwriting the file with an empty default doc
  // while waiting for the extension to read the file.
  const [isLoaded, setIsLoaded] = useState(() => !!window.__TAI_INITIAL_STATE__);

  const suppressSaveRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const immediateSaveRef = useRef(false);
  const immediateSaveDocRef = useRef<TaiDocument | null>(null);
  
  const pendingRequests = useRef<
    Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>
  >(new Map());

  const post = useCallback(
    (msg: unknown) => {
      if (!vscode) return;
      vscode.postMessage(msg);
    },
    [vscode]
  );

  const request = useCallback(
    async <T>(type: string, payload: any = {}): Promise<T> => {
      if (!vscode) throw new Error("VS Code API not available");
      const requestId = makeId();
      return new Promise<T>((resolve, reject) => {
        pendingRequests.current.set(requestId, { resolve, reject });
        post({ type, requestId, ...payload });
      });
    },
    [post, vscode]
  );

  useEffect(() => {
    if (vscode) {
      post({ type: "tai:ready" });
    }
  }, [post, vscode]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const msg = event.data || {};
      if (!msg?.type) return;

      // Handle request responses
      if (msg.requestId && pendingRequests.current.has(msg.requestId)) {
        const entry = pendingRequests.current.get(msg.requestId)!;
        pendingRequests.current.delete(msg.requestId);
        if (msg.error) {
          entry.reject(new Error(String(msg.error)));
        } else {
          entry.resolve(msg.result ?? msg.value ?? msg);
        }
        return;
      }

      switch (msg.type) {
        case "tai:load": {
          suppressSaveRef.current = true;
          if (msg.document) {
            const loaded = normalizeDoc(msg.document);
            // Ensure we stop the loading spinner once data is loaded
            loaded.ui.isLoading = false;
            setDoc(loaded);
          }
          if (msg.l10n) {
            setL10n({ ...DEFAULT_L10N, ...msg.l10n });
          }
          if (msg.session) {
            setConnected(!!msg.session.connected);
          }
          setIsLoaded(true); // Mark as loaded to enable future saves
          return;
        }
        case "tai:implementationResult": {
          setStatus((prev) => ({ ...prev, implementation: "idle" }));
          if (msg.error) {
            const errMsg = String(msg.error);
            setDoc((prev) => {
              const errorMessage: TaiChatMessage = {
                id: makeId(),
                role: "assistant",
                content: `Error: ${errMsg}`,
                timestamp: nowIso(),
                type: "text",
              };
              return {
                ...prev,
                implementation: {
                  ...prev.implementation,
                  messages: [...prev.implementation.messages, errorMessage],
                },
              };
            });
            return;
          }

          const diffs: TaiFileDiff[] = Array.isArray(msg.diffs) ? msg.diffs : [];
          const explainer = String(msg.explainer || "").trim();
          const summary = String(msg.summary || "").trim();
          const snapshotId = msg.snapshotId ? String(msg.snapshotId) : undefined;

          setDoc((prev) => {
            const nextMessages: TaiChatMessage[] = [...prev.implementation.messages];

            if (explainer) {
              nextMessages.push({
                id: makeId(),
                role: "assistant",
                content: explainer,
                timestamp: nowIso(),
                type: "explainer",
                snapshotId,
              });
            }

            if (summary) {
              nextMessages.push({
                id: makeId(),
                role: "assistant",
                content: summary,
                timestamp: nowIso(),
                type: "text",
                snapshotId,
              });
            }

            if (diffs.length > 0) {
              nextMessages.push({
                id: makeId(),
                role: "assistant",
                content: l10n.diffProposedChanges || "Proposed Changes",
                timestamp: nowIso(),
                type: "diff",
                diffs,
                snapshotId,
              });
            }

            return {
              ...prev,
              implementation: {
                ...prev.implementation,
                messages: nextMessages,
                diffs: diffs.length > 0 ? diffs : prev.implementation.diffs,
                diffText: String(msg.diffText || prev.implementation.diffText),
                lastRunAt: nowIso(),
              },
            };
          });
          return;
        }
        case "tai:reviewResult": {
          setStatus((prev) => ({ ...prev, review: "idle" }));
          if (msg.error) {
            setDoc((prev) => ({
              ...prev,
              diff: {
                ...prev.diff,
                reviewOutput: `Error: ${msg.error}`,
              },
            }));
            return;
          }
          const output = String(msg.output || "");
          setDoc((prev) => {
            const nextMessage: TaiChatMessage = {
              id: makeId(),
              role: "assistant",
              content: output,
              timestamp: nowIso(),
              type: "review",
            };
            return {
              ...prev,
              diff: {
                ...prev.diff,
                reviewOutput: output,
                lastRunAt: nowIso(),
                messages: [...prev.diff.messages, nextMessage],
              },
            };
          });
          return;
        }
        case "tai:researchResult": {
          setStatus((prev) => ({ ...prev, research: "idle" }));
          if (msg.error) {
            setDoc((prev) => ({
              ...prev,
              research: {
                ...prev.research,
                content: `Error: ${msg.error}`,
              },
            }));
            return;
          }
          const content = String(msg.content || "");
          setDoc((prev) => {
            const nextMessage: TaiChatMessage = {
              id: makeId(),
              role: "assistant",
              content,
              timestamp: nowIso(),
              type: "research",
            };
            const nextDoc = {
              ...prev,
              research: {
                ...prev.research,
                content,
                lastRunAt: nowIso(),
                messages: [...prev.research.messages, nextMessage],
              },
            };
            immediateSaveRef.current = true;
            immediateSaveDocRef.current = nextDoc;
            return nextDoc;
          });
          return;
        }
      }
    };

    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [l10n.diffProposedChanges]);

  useEffect(() => {
    if (!vscode) return;
    
    // Crucial fix: Do not auto-save until we have received the initial load.
    // This prevents overwriting the file with an empty default doc during the async loading gap.
    if (!isLoaded) return;

    if (suppressSaveRef.current) {
      suppressSaveRef.current = false;
      return;
    }

    if (immediateSaveRef.current) {
      immediateSaveRef.current = false;
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const payload = immediateSaveDocRef.current || doc;
      immediateSaveDocRef.current = null;
      post({ type: "tai:update", document: payload });
      return;
    }

    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
    }

    saveTimerRef.current = window.setTimeout(() => {
      post({ type: "tai:update", document: doc });
    }, 450);
  }, [doc, post, vscode, isLoaded]);

  const updateDoc = useCallback(
    (updater: TaiDocument | ((prev: TaiDocument) => TaiDocument)) => {
      setDoc((prev) => {
        if (typeof updater === "function") {
          return (updater as (p: TaiDocument) => TaiDocument)(prev);
        }
        return updater as TaiDocument;
      });
    },
    []
  );

  const cancel = useCallback((section: "research" | "implementation" | "review") => {
      if (!vscode) return;
      // Optimistic update
      setStatus((prev) => ({ ...prev, [section]: "idle" }));
      // Tell doc to stop loading spinner
      if (section === 'research') {
          setDoc(prev => ({...prev, research: {...prev.research, isGenerating: false}}));
      }
      post({ type: "tai:cancel", section });
  }, [post, vscode]);

  const runImplementation = useCallback(
    (payload: { prompt: string; settings: TaiDocument["implementation"]["settings"] }) => {
      if (!vscode) return;
      const requestId = makeId();
      setStatus((prev) => ({ ...prev, implementation: "running" }));
      post({
        type: "tai:runImplementation",
        requestId,
        prompt: payload.prompt,
        settings: payload.settings,
      });
    },
    [post, vscode]
  );

  const runReview = useCallback(
    (payload: { diffText: string; settings: TaiDocument["diff"]["settings"] }) => {
      if (!vscode) return;
      const requestId = makeId();
      setStatus((prev) => ({ ...prev, review: "running" }));
      post({
        type: "tai:runReview",
        requestId,
        diffText: payload.diffText,
        settings: payload.settings,
      });
    },
    [post, vscode]
  );

  const requestResearchAction = useCallback(
    async (payload: { action: string; selectedText: string; customPrompt?: string }) => {
      if (!vscode) return payload.selectedText;
      setStatus((prev) => ({ ...prev, research: "running" }));
      try {
        return await request<string>("tai:researchAction", payload);
      } finally {
        setStatus((prev) => ({ ...prev, research: "idle" }));
      }
    },
    [request, vscode]
  );

  const requestWorkspaceContext = useCallback(
    async (contextFolders?: TaiContextFolder[]) => {
      if (!vscode) return { files: [], excludedFiles: [] };
      return request<TaiWorkspaceContext>("tai:getWorkspaceContext", { contextFolders });
    },
    [request, vscode]
  );

  const requestVcsState = useCallback(async () => {
    if (!vscode) return null;
    return request<TaiVcsState | null>("tai:getVcsState");
  }, [request, vscode]);

  const requestVcsDiff = useCallback(async () => {
    if (!vscode) return { diffs: [] };
    return request<TaiVcsDiffResult>("tai:getVcsDiff");
  }, [request, vscode]);

  const applyImplementationDiffs = useCallback(
    async (payload: { diffs: TaiFileDiff[]; message?: string }) => {
      if (!vscode) return false;
      return request<boolean>("tai:applyDiffs", payload);
    },
    [request, vscode]
  );

  const restoreVcsState = useCallback(
    async (target: string) => {
      if (!vscode) return false;
      return request<boolean>("tai:restoreVcsState", { target });
    },
    [request, vscode]
  );

  const openExternal = useCallback(
    (url: string) => {
      if (!vscode) {
        window.open(url, "_blank");
        return;
      }
      post({ type: "tai:openExternal", url });
    },
    [post, vscode]
  );

  const requestAddContextFolder = useCallback(async () => {
    if (!vscode) return [];
    return request<TaiContextFolder[]>("tai:addContextFolder");
  }, [request, vscode]);

  const requestTokenEstimate = useCallback(async (model: string, files: string[], prompt: string, contextFolders?: TaiContextFolder[], mode?: string) => {
    if (!vscode) return { tokens: 0, maxTokens: 0, cost: 0 };
    return request<TaiTokenEstimate>("tai:estimateTokens", { model, files, prompt, contextFolders, mode });
  }, [request, vscode]);

  const requestAnalysis = useCallback(async (prompt: string) => {
    if (!vscode) return [];
    return request<string[]>("tai:analyze", { prompt });
  }, [request, vscode]);

  return {
    doc,
    l10n: { ...DEFAULT_L10N, ...l10n },
    connected,
    status,
    updateDoc,
    runImplementation,
    runReview,
    requestResearchAction,
    requestWorkspaceContext,
    requestVcsState,
    requestVcsDiff,
    applyImplementationDiffs,
    restoreVcsState,
    openExternal,
    requestAddContextFolder,
    requestTokenEstimate,
    requestAnalysis,
    cancel
  };
}
