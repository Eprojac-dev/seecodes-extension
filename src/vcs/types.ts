export type VcsActor = "user" | "ai" | "system";

export interface VcsBlobObject {
  type: "blob";
  hash: string;
  encoding: "utf8";
  compression: "deflate";
  size: number;
  data: string;
}

export interface VcsTreeEntry {
  path: string;
  blob: string;
}

export interface VcsTreeObject {
  type: "tree";
  hash: string;
  entries: VcsTreeEntry[];
}

export interface VcsCommitStats {
  files: number;
  added: number;
  deleted: number;
}

export interface VcsCommitSummary {
  hash: string;
  tree: string;
  parents: string[];
  timestamp: string;
  actor: VcsActor;
  message: string;
  stats?: VcsCommitStats;
}

export interface VcsCommitObject extends VcsCommitSummary {
  type: "commit";
}

export interface VcsHeadRef {
  kind: "ref" | "detached";
  value: string;
}

export interface VcsIndexObject {
  type: "index";
  head: VcsHeadRef;
  refs: Record<string, string>;
  objects: Record<string, number>;
  commits: Record<string, VcsCommitSummary>;
  proposals?: {
    latest?: string;
  };
}

export interface VcsHistoryState {
  head: {
    kind: "ref" | "detached";
    value: string;
    commit: string | null;
  };
  refs: Record<string, string>;
  commits: VcsCommitSummary[];
  proposal: string | null;
}
