export type TaiMessageRole = "user" | "assistant";
export type TaiMessageType =
  | "text"
  | "diff"
  | "explainer"
  | "review"
  | "research"
  | "code-change";
export type TaiFileStatus = "added" | "modified" | "deleted";

export interface TaiDiffLine {
  type: "context" | "addition" | "deletion";
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface TaiDiffHunk {
  id?: string;
  oldStart: number;
  newStart: number;
  lines: TaiDiffLine[];
  applied?: boolean;
  rejected?: boolean;
}

export interface TaiFileDiff {
  id: string;
  filePath: string;
  status: TaiFileStatus;
  additions: number;
  deletions: number;
  hunks: TaiDiffHunk[];
  applied: boolean;
  rejected?: boolean;
}

export interface TaiChatMessage {
  id: string;
  role: TaiMessageRole;
  content: string;
  timestamp: string;
  type?: TaiMessageType;
  diffs?: TaiFileDiff[];
  snapshotId?: string;
}

export interface TaiContextFolder {
  path: string;
  description: string;
}

export interface TaiDialogBranch {
  id: string;
  label: string;
  createdAt: string;
  messages: TaiChatMessage[];
}

export interface TaiBranchPoint {
  afterMessageId: string;
  activeBranchIndex: number;
  branches: TaiDialogBranch[];
}

export interface TaiTaskSection {
  id: string;
  title: string;
  project: string;
  status: "open" | "in-progress" | "review" | "done";
  priority: "low" | "medium" | "high" | "critical";
  assignee: string;
  dueDate: string;
  labels: string[];
  descriptionMd: string;
  attachments: Array<{
    type: "image" | "file";
    name: string;
    url: string;
    thumbnail?: string;
    fileType?: string;
    size?: string;
  }>;
  contextFolders: TaiContextFolder[];
  url?: string;
}

export interface TaiResearchSettings {
  model: string;
  autoRun: boolean;
}

export interface TaiImplementationSettings {
  model: string;
  contextMode: "automatic" | "semi-automatic" | "manual";
  contextFolders: TaiContextFolder[];
  includedFiles: string[];
}

export interface TaiReviewSettings {
  model: string;
}

export interface TaiResearchSection {
  content: string;
  messages: TaiChatMessage[];
  settings: TaiResearchSettings;
  lastRunAt?: string;
  isGenerating?: boolean;
}

export interface TaiImplementationSection {
  messages: TaiChatMessage[];
  diffs: TaiFileDiff[];
  diffText: string;
  settings: TaiImplementationSettings;
  lastRunAt?: string;
  branches?: TaiBranchPoint[];
}

export interface TaiDiffSection {
  reviewInput: string;
  reviewOutput: string;
  messages: TaiChatMessage[];
  settings: TaiReviewSettings;
  lastRunAt?: string;
}

export interface TaiUiState {
  activeTab: "research" | "implementation" | "review";
  isLoading?: boolean;
}

export interface TaiDocument {
  version: 1;
  task: TaiTaskSection;
  research: TaiResearchSection;
  implementation: TaiImplementationSection;
  diff: TaiDiffSection;
  ui: TaiUiState;
}

export interface TaiParseResult {
  doc: TaiDocument;
  migrated: boolean;
  serialized?: string;
}

function nowIso() {
  return new Date().toISOString();
}

export function createDefaultTaiDocument(params?: {
  taskId?: string;
  projectId?: string;
  title?: string;
  descriptionMd?: string;
  contextFolders?: TaiContextFolder[];
  isLoading?: boolean;
  url?: string;
}): TaiDocument {
  const taskId = params?.taskId || "TASK-0000";
  const title = params?.title || "Untitled Task";
  const project = params?.projectId || "Project";

  return {
    version: 1,
    task: {
      id: taskId,
      title,
      project,
      status: "open",
      priority: "medium",
      assignee: "Unassigned",
      dueDate: "",
      labels: [],
      descriptionMd: params?.descriptionMd || "",
      attachments: [],
      contextFolders: params?.contextFolders || [],
      url: params?.url,
    },
    research: {
      content: "",
      messages: [],
      settings: { model: "strict", autoRun: true },
      lastRunAt: undefined,
      isGenerating: false,
    },
    implementation: {
      messages: [],
      diffs: [],
      diffText: "",
      settings: {
        model: "strict",
        contextMode: "semi-automatic",
        contextFolders: params?.contextFolders || [],
        includedFiles: [],
      },
      lastRunAt: undefined,
      branches: [],
    },
    diff: {
      reviewInput: "",
      reviewOutput: "",
      messages: [],
      settings: { model: "strict" },
      lastRunAt: undefined,
    },
    ui: {
      activeTab: "research",
      isLoading: params?.isLoading,
    },
  };
}

export function normalizeTaiDocument(input: Partial<TaiDocument>): TaiDocument {
  const base = createDefaultTaiDocument({
    taskId: input.task?.id,
    projectId: input.task?.project,
    title: input.task?.title,
    descriptionMd: input.task?.descriptionMd,
    contextFolders: input.task?.contextFolders,
    isLoading: input.ui?.isLoading,
    url: input.task?.url,
  });

  return {
    ...base,
    ...input,
    task: { ...base.task, ...input.task },
    research: {
      ...base.research,
      ...input.research,
      settings: { ...base.research.settings, ...input.research?.settings },
      messages: input.research?.messages ?? base.research.messages,
      isGenerating: input.research?.isGenerating ?? base.research.isGenerating,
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

function extractTitleAndIdFromMarkdown(md: string): { id?: string; title?: string } {
  const heading = md.match(/^#\s+(.*)$/m);
  if (!heading) return {};
  const text = heading[1].trim();

  const match = text.match(/^\[(.+?)\]\s+(.*)$/);
  if (match) {
    return { id: match[1].trim(), title: match[2].trim() };
  }

  return { title: text };
}

export function parseTaiDocument(
  text: string,
  fallback?: { taskId?: string; projectId?: string; contextFolders?: TaiContextFolder[] }
): TaiParseResult {
  const trimmed = String(text || "").trim();

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<TaiDocument>;
      const doc = normalizeTaiDocument(parsed);
      return { doc, migrated: false };
    } catch {
      // continue to legacy parsing
    }
  }

  const legacyMd = String(text || "");
  const meta = extractTitleAndIdFromMarkdown(legacyMd);
  const doc = createDefaultTaiDocument({
    taskId: meta.id || fallback?.taskId,
    projectId: fallback?.projectId,
    title: meta.title,
    descriptionMd: legacyMd.trim(),
    contextFolders: fallback?.contextFolders,
  });

  doc.research.messages.push({
    id: `migrate-${Date.now()}`,
    role: "assistant",
    content:
      "Legacy .tai content migrated into structured task section. You can now edit research/implementation/review separately.",
    timestamp: nowIso(),
    type: "text",
  });

  const serialized = serializeTaiDocument(doc);
  return { doc, migrated: true, serialized };
}

export function serializeTaiDocument(doc: TaiDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
