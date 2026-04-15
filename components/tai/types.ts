export type TaiMessageRole = "user" | "assistant";

export type TaiMessageType = "text" | "diff" | "explainer" | "review" | "research" | "code-change";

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
  id: string;
  path: string;
  description: string;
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

export type TaiContextMode = "automatic" | "semi-automatic" | "manual";

export interface TaiImplementationSettings {
  model: string;
  contextMode: TaiContextMode;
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

export interface TaiStatus {
  research: "idle" | "running" | "error";
  implementation: "idle" | "running" | "error";
  review: "idle" | "running" | "error";
}

export interface TaiWorkspaceContext {
  files: string[];
  excludedFiles: string[];
}

export interface TaiVcsHead {
  kind: "ref" | "detached";
  value: string;
  commit?: string | null;
}

export interface TaiVcsCommitStats {
  files: number;
  added: number;
  deleted: number;
}

export interface TaiVcsCommitSummary {
  hash: string;
  tree?: string;
  parents: string[];
  timestamp: string;
  actor: string;
  message: string;
  stats?: TaiVcsCommitStats;
}

export interface TaiVcsState {
  head?: TaiVcsHead;
  refs: Record<string, string>;
  commits: TaiVcsCommitSummary[];
  proposal?: string | null;
}

export interface TaiVcsDiffResult {
  diffs: TaiFileDiff[];
  snapshotId?: string;
  message?: string;
}

export interface TaiTokenEstimate {
  tokens: number;
  maxTokens: number;
  cost: number;
}

export interface TaiBridge {
  doc: TaiDocument;
  l10n: Record<string, string>;
  connected: boolean;
  status: TaiStatus;
  updateDoc: (
    updater: TaiDocument | ((prev: TaiDocument) => TaiDocument)
  ) => void;
  runImplementation: (payload: {
    prompt: string;
    settings: TaiImplementationSettings;
  }) => void;
  runReview: (payload: { diffText: string; settings: TaiReviewSettings }) => void;
  requestResearchAction: (payload: {
    action: string;
    selectedText: string;
    customPrompt?: string;
  }) => Promise<string>;
  requestWorkspaceContext: (contextFolders?: TaiContextFolder[]) => Promise<TaiWorkspaceContext>;
  requestVcsState: () => Promise<TaiVcsState | null>;
  requestVcsDiff: () => Promise<TaiVcsDiffResult>;
  applyImplementationDiffs: (payload: {
    diffs: TaiFileDiff[];
    message?: string;
  }) => Promise<boolean>;
  restoreVcsState: (target: string) => Promise<boolean>;
  openExternal: (url: string) => void;
  requestAddContextFolder: () => Promise<TaiContextFolder[]>;
  requestTokenEstimate: (
    model: string, 
    files: string[], 
    prompt: string, 
    contextFolders?: TaiContextFolder[],
    mode?: string
  ) => Promise<TaiTokenEstimate>;
  requestAnalysis: (prompt: string) => Promise<string[]>;
  cancel: (section: "research" | "implementation" | "review") => void;
}
