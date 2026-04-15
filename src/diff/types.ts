export type DiffFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'binary'
  | 'unknown';

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[]; // raw unified diff lines INCLUDING prefix char (' ', '+', '-', '\')
}

export interface DiffFile {
  key: string; // stable key used by UI + selection
  path: string; // preferred path for workspace apply (usually newPath unless deleted)
  oldPath?: string;
  newPath?: string;
  status: DiffFileStatus;
  isBinary: boolean;
  hunks: DiffHunk[];
  meta: {
    rawHeaderLines: string[];
  };
}

export interface DiffModel {
  files: DiffFile[];
}

export interface DiffSelection {
  // key must match DiffFile.key
  files: Record<
    string,
    {
      apply: boolean;
      hunks?: boolean[]; // if omitted => apply all hunks
    }
  >;
}

export interface ApplyDiffOptions {
  dryRun?: boolean;
  logger?: (msg: string) => void;

  /**
   * Legacy option: previously "bestEffort" meant we would resync per-line while applying.
   * We now apply hunks only when we can anchor their preimage in the CURRENT file.
   * (So bestEffort is effectively "fuzzier location search", not "blindly mutate".)
   */
  bestEffort?: boolean;

  /**
   * When true (default), each selected hunk is validated against CURRENT workspace files
   * (preimage match, already-applied detection, or conflict) before any mutation.
   */
  validate?: boolean;

  /**
   * Some diffs can contain hunks that have no preimage anchor (e.g. only "+" lines).
   * Those are risky to apply to non-empty files. Default false (skip as "unanchored").
   */
  allowUnanchored?: boolean;

  /**
   * When true, any conflict causes applyDiffToWorkspace to throw at end.
   * Default false: conflicts are skipped + reported in logs/stats.
   */
  throwOnConflict?: boolean;
}


