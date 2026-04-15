import * as vscode from "vscode";
import * as path from "path";
import * as zlib from "zlib";
import { promisify } from "util";
import { createHash } from "crypto";
import { applyHunksToText } from "../diff/apply";
import { parseUnifiedDiff } from "../diff/parser";
import { makeFullFileUnifiedHunks, renderUnifiedDiff } from "../diff/compare";
import { DiffFile, DiffHunk, DiffModel } from "../diff/types";
import { VcsStorage } from "./storage";
import {
  VcsActor,
  VcsBlobObject,
  VcsCommitObject,
  VcsCommitSummary,
  VcsHeadRef,
  VcsHistoryState,
  VcsIndexObject,
  VcsTreeEntry,
  VcsTreeObject,
  VcsCommitStats,
} from "./types";

const deflate = promisify(zlib.deflate);
const inflate = promisify(zlib.inflate);

const DEFAULT_BRANCH = "refs/heads/main";

const BINARY_EXTS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".cur",
  ".bmp", ".tif", ".tiff", ".svg", ".heic", ".heif", ".avif", ".jp2",
  ".pdf", ".zip", ".gz", ".bz2", ".xz", ".7z", ".rar", ".tar", ".tgz",
  ".mp3", ".mp4", ".mov", ".mkv", ".wav", ".flac", ".m4a", ".ogg", ".webm",
  ".ttf", ".otf", ".woff", ".woff2", ".eot", ".jar", ".exe", ".dll",
  ".so", ".dylib", ".bin", ".dat", ".db", ".sqlite", ".sqlite3", ".wasm",
  ".vsix", ".psd", ".ai", ".eps", ".sketch"
]);

function sha256(input: Buffer | string): string {
  return createHash("sha256").update(input).digest("hex");
}

function normalizeRelPath(rawPath: string): string | null {
  const raw = String(rawPath ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  const norm = path.posix.normalize(raw);
  if (!norm || norm === "." || norm.startsWith("..") || path.posix.isAbsolute(norm)) {
    return null;
  }
  return norm;
}

function isBinaryPath(relPath: string): boolean {
  const ext = path.posix.extname(relPath || "").toLowerCase();
  return ext ? BINARY_EXTS.has(ext) : false;
}

function mapEquals(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, val] of a) {
    if (b.get(key) !== val) return false;
  }
  return true;
}

function sortEntries(tree: Map<string, string>): VcsTreeEntry[] {
  return Array.from(tree.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([pathKey, blob]) => ({ path: pathKey, blob }));
}

function buildTreeHash(entries: VcsTreeEntry[]): string {
  const payload = entries.map((e) => `${e.path}\0${e.blob}`).join("\n");
  return sha256(`tree\0${payload}`);
}

function buildCommitHash(commit: Omit<VcsCommitSummary, "hash">): string {
  const payload = JSON.stringify({
    tree: commit.tree,
    parents: commit.parents,
    timestamp: commit.timestamp,
    actor: commit.actor,
    message: commit.message,
    stats: commit.stats,
  });
  return sha256(`commit\0${payload}`);
}

function formatCommitMessage(actor: VcsActor, reason: string, paths: string[], custom?: string): string {
  if (custom && custom.trim()) return custom.trim();
  if (actor === 'ai') {
      return `AI: ${paths.slice(0, 3).join(", ")}${paths.length > 3 ? "..." : ""}`;
  }
  const fileList = paths.join(", ");
  return fileList.length > 50 ? fileList.slice(0, 50) + "..." : fileList;
}

function nowIso(): string {
  return new Date().toISOString();
}

function countStats(hunks: DiffHunk[]): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const h of hunks) {
    for (const line of h.lines) {
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) deleted++;
    }
  }
  return { added, deleted };
}

export class MiniVcsEngine {
  private readonly storage: VcsStorage;
  private objectOffsets = new Map<string, number>();
  private commits = new Map<string, VcsCommitSummary>();
  private trees = new Map<string, Map<string, string>>();
  private blobCache = new Map<string, string>();

  private head: VcsHeadRef = { kind: "ref", value: DEFAULT_BRANCH };
  private refs: Record<string, string> = {};
  private headCommit: string | null = null;
  private currentTree = new Map<string, string>();
  private proposalLatest: string | null = null;

  private writeQueue: Promise<void> = Promise.resolve();
  private initialized = false;

  constructor(
    private readonly workspaceRoot: vscode.Uri,
    storePath: string,
    private readonly logger?: (msg: string) => void,
    private readonly isIgnored?: (relPath: string) => boolean
  ) {
    this.storage = new VcsStorage(storePath);
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.storage.ensureInitialized();

    const lastIndex = await this.storage.loadLastIndex();
    if (lastIndex?.index) {
      this.applyIndex(lastIndex.index);
    } else {
      await this.scanAll();
    }

    if (this.head.kind === "ref") {
      const commit = this.refs[this.head.value];
      this.headCommit = commit || null;
    } else {
      this.headCommit = this.head.value || null;
    }

    if (this.headCommit) {
      const headSummary = this.commits.get(this.headCommit);
      if (headSummary) {
        try {
          this.currentTree = await this.loadTree(headSummary.tree);
        } catch {
          this.currentTree = new Map();
        }
      }
    }

    this.initialized = true;
  }

  shouldTrackUri(uri: vscode.Uri): boolean {
    if (uri.scheme !== "file") return false;
    const rel = normalizeRelPath(path.relative(this.workspaceRoot.fsPath, uri.fsPath));
    return rel ? this.shouldTrackPath(rel) : false;
  }

  shouldTrackPath(relPath: string): boolean {
    const normalized = normalizeRelPath(relPath);
    if (!normalized) return false;
    if (isBinaryPath(normalized)) return false;
    
    if (this.isIgnored && this.isIgnored(normalized)) return false;

    const lower = normalized.toLowerCase();
    if (lower.startsWith(".git/") || lower.includes("/.git/")) return false;
    if (lower === ".idea/agent/vcs") return false;
    
    if (lower.includes("node_modules/") || lower.includes("target/") || lower.includes("bin/")) return false;

    return true;
  }

  getHistoryState(): VcsHistoryState {
    const commits = Array.from(this.commits.values()).sort((a, b) => {
      return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
    });

    return {
      head: {
        kind: this.head.kind,
        value: this.head.value,
        commit: this.headCommit,
      },
      refs: { ...this.refs },
      commits,
      proposal: this.proposalLatest,
    };
  }

  async getAllChangedFiles(): Promise<string[]> {
    await this.ensureReady();
    const changed = new Set<string>();

    const sortedCommits = Array.from(this.commits.values()).sort((a, b) => {
      return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
    });

    if (sortedCommits.length <= 1) return [];

    let prevTree = await this.loadTree(sortedCommits[0].tree);

    for (let i = 1; i < sortedCommits.length; i++) {
      const currTree = await this.loadTree(sortedCommits[i].tree);
      
      const prevKeys = new Set(prevTree.keys());
      const currKeys = new Set(currTree.keys());
      
      for (const k of currKeys) {
          if (!prevKeys.has(k) || currTree.get(k) !== prevTree.get(k)) {
              changed.add(k);
          }
      }
      for (const k of prevKeys) {
          if (!currKeys.has(k)) {
              changed.add(k);
          }
      }
      
      prevTree = currTree;
    }

    return Array.from(changed);
  }

  async getChangedFilesCount(baseRef: string, targetRef: string): Promise<number> {
    await this.ensureReady();
    const baseHash = this.resolveCommit(baseRef);
    const targetHash = this.resolveCommit(targetRef);

    if (!baseHash || !targetHash) return 0;

    const baseCommit = this.commits.get(baseHash);
    const targetCommit = this.commits.get(targetHash);
    if (!baseCommit || !targetCommit) return 0;

    const baseTree = await this.loadTree(baseCommit.tree);
    const targetTree = await this.loadTree(targetCommit.tree);

    let changed = 0;
    const allPaths = new Set([...baseTree.keys(), ...targetTree.keys()]);
    for (const p of allPaths) {
      if (baseTree.get(p) !== targetTree.get(p)) {
        changed++;
      }
    }
    return changed;
  }

  async checkpointDocuments(
    docs: vscode.TextDocument[],
    opts: { actor: VcsActor; reason: string; message?: string }
  ): Promise<string | null> {
    await this.ensureReady();
    const updates = new Map<string, string | null>();

    for (const doc of docs) {
      if (!this.shouldTrackUri(doc.uri)) continue;
      const rel = normalizeRelPath(path.relative(this.workspaceRoot.fsPath, doc.uri.fsPath));
      if (!rel || isBinaryPath(rel)) continue;
      updates.set(rel, doc.getText());
    }

    return this.commitFromUpdates(updates, opts);
  }

  async checkpointPaths(
    paths: string[],
    opts: { actor: VcsActor; reason: string; message?: string }
  ): Promise<string | null> {
    await this.ensureReady();
    const updates = new Map<string, string | null>();

    for (const raw of paths || []) {
      const rel = normalizeRelPath(raw);
      if (!rel || !this.shouldTrackPath(rel) || isBinaryPath(rel)) continue;
      const text = await this.readWorkspaceText(rel);
      updates.set(rel, text);
    }

    return this.commitFromUpdates(updates, opts);
  }

  async renamePath(
    oldPath: string,
    newPath: string,
    opts: { actor: VcsActor; reason: string; message?: string }
  ): Promise<string | null> {
    await this.ensureReady();
    const updates = new Map<string, string | null>();
    const oldRel = normalizeRelPath(oldPath);
    const newRel = normalizeRelPath(newPath);

    if (oldRel && this.shouldTrackPath(oldRel)) {
      updates.set(oldRel, null);
    }

    if (newRel && this.shouldTrackPath(newRel) && !isBinaryPath(newRel)) {
      const text = await this.readWorkspaceText(newRel);
      updates.set(newRel, text);
    }

    return this.commitFromUpdates(updates, opts);
  }

  async createBranch(name: string, from?: string): Promise<string> {
    await this.ensureReady();
    const trimmed = String(name || "").trim();
    if (!trimmed) throw new Error("Branch name is required.");

    const sanitized = trimmed.replace(/[^\w\-./]/g, "-");
    const ref = sanitized.startsWith("refs/") ? sanitized : `refs/heads/${sanitized}`;
    const target = this.resolveCommit(from) || this.headCommit;

    if (!target) throw new Error("No commit to branch from.");

    await this.withLock(async () => {
      this.refs[ref] = target;
      await this.appendIndex();
    });

    return ref;
  }

  async checkout(refOrCommit: string): Promise<void> {
    await this.ensureReady();
    const resolved = this.resolveCommitRef(refOrCommit);
    if (!resolved) throw new Error(`Unknown commit or ref: ${refOrCommit}`);

    // Ensure we are comparing against disk state
    await vscode.workspace.saveAll(true);

    await this.withLock(async () => {
      const commit = this.commits.get(resolved.hash);
      if (!commit) throw new Error("Commit not found in history.");

      const targetTree = await this.loadTree(commit.tree);
      await this.applyTreeToWorkspace(targetTree);

      this.currentTree = new Map(targetTree);
      this.headCommit = resolved.hash;

      if (resolved.refName) {
        this.head = { kind: "ref", value: resolved.refName };
      } else {
        this.head = { kind: "detached", value: resolved.hash };
      }

      await this.appendIndex();
    });
  }

  async diffBetween(baseRef: string, targetRef: string): Promise<string> {
    await this.ensureReady();
    const baseHash = this.resolveCommit(baseRef);
    const targetHash = this.resolveCommit(targetRef);

    if (!baseHash || !targetHash) throw new Error("Unable to resolve diff endpoints.");

    const baseCommit = this.commits.get(baseHash);
    const targetCommit = this.commits.get(targetHash);
    if (!baseCommit || !targetCommit) throw new Error("Commit not found for diff.");

    const baseTree = await this.loadTree(baseCommit.tree);
    const targetTree = await this.loadTree(targetCommit.tree);

    const diffModel = await this.buildDiffModel(baseTree, targetTree);
    return renderUnifiedDiff(diffModel);
  }

  async recordProposal(diffText: string, message?: string): Promise<string | null> {
    await this.ensureReady();
    const model = parseUnifiedDiff(diffText);

    if (!model.files.length) return null;

    return this.withLock(async () => {
      const newTree = new Map(this.currentTree);
      const changedPaths: string[] = [];
      const stats: VcsCommitStats = { files: 0, added: 0, deleted: 0 };

      for (const file of model.files) {
        const targetPath = normalizeRelPath(file.path);
        if (!targetPath || !this.shouldTrackPath(targetPath)) continue;

        if (file.status === "deleted") {
          if (newTree.delete(targetPath)) {
            changedPaths.push(targetPath);
            const s = countStats(file.hunks);
            stats.added += s.added;
            stats.deleted += s.deleted;
            stats.files++;
          }
          continue;
        }

        if (file.status === "renamed" && file.oldPath) {
          const oldRel = normalizeRelPath(file.oldPath);
          if (oldRel) newTree.delete(oldRel);
        }

        if (isBinaryPath(targetPath)) continue;

        const baseContent = await this.getCurrentContentForPath(targetPath);
        const res = applyHunksToText(baseContent, file.hunks, undefined, {
          bestEffort: true,
          validate: false,
          allowUnanchored: true,
        });

        const blobHash = await this.storeBlob(res.text);
        if (newTree.get(targetPath) !== blobHash) {
          newTree.set(targetPath, blobHash);
          changedPaths.push(targetPath);
          const s = countStats(file.hunks);
          stats.added += s.added;
          stats.deleted += s.deleted;
          stats.files++;
        }
      }

      if (mapEquals(newTree, this.currentTree)) return null;

      const treeHash = await this.storeTree(newTree);
      const parents = this.headCommit ? [this.headCommit] : [];
      const commitHash = await this.storeCommit(
        {
          tree: treeHash,
          parents,
          timestamp: nowIso(),
          actor: "ai",
          message: formatCommitMessage("ai", "proposal", changedPaths, message || "AI proposal"),
          stats,
        },
        false
      );

      this.proposalLatest = commitHash;
      await this.appendIndex();

      return commitHash;
    });
  }

  // Exposed for VcsController to create commits (e.g. initial baseline or manual)
  public async commitFromUpdates(
    updates: Map<string, string | null>,
    opts: { actor: VcsActor; reason: string; message?: string }
  ): Promise<string | null> {
    if (updates.size === 0) return null;

    return this.withLock(async () => {
      const nextTree = new Map(this.currentTree);
      const changedPaths: string[] = [];
      const stats: VcsCommitStats = { files: 0, added: 0, deleted: 0 };

      for (const [relPath, content] of updates) {
        if (!this.shouldTrackPath(relPath)) continue;

        const oldBlob = this.currentTree.get(relPath);
        let oldText = "";
        if (oldBlob) {
          oldText = await this.loadBlobText(oldBlob);
        }

        if (content === null) {
          if (nextTree.delete(relPath)) {
            changedPaths.push(relPath);
            const hunks = makeFullFileUnifiedHunks(oldText, "");
            const s = countStats(hunks);
            stats.added += s.added;
            stats.deleted += s.deleted;
            stats.files++;
          }
          continue;
        }

        if (isBinaryPath(relPath)) continue;

        const blobHash = await this.storeBlob(content);
        if (nextTree.get(relPath) !== blobHash) {
          nextTree.set(relPath, blobHash);
          changedPaths.push(relPath);
          const hunks = makeFullFileUnifiedHunks(oldText, content);
          const s = countStats(hunks);
          stats.added += s.added;
          stats.deleted += s.deleted;
          stats.files++;
        }
      }

      if (mapEquals(nextTree, this.currentTree)) {
        return null;
      }

      const treeHash = await this.storeTree(nextTree);
      const parents = this.headCommit ? [this.headCommit] : [];
      const commitHash = await this.storeCommit(
        {
          tree: treeHash,
          parents,
          timestamp: nowIso(),
          actor: opts.actor,
          message: formatCommitMessage(opts.actor, opts.reason, changedPaths, opts.message),
          stats,
        },
        true
      );

      this.currentTree = nextTree;
      await this.appendIndex();
      return commitHash;
    });
  }

  private resolveCommit(refOrCommit?: string | null): string | null {
    const raw = String(refOrCommit || "").trim();
    if (!raw || raw === "HEAD") return this.headCommit;
    if (this.refs[raw]) return this.refs[raw];
    const headRef = `refs/heads/${raw}`;
    if (this.refs[headRef]) return this.refs[headRef];
    if (this.commits.has(raw)) return raw;
    return null;
  }

  private resolveCommitRef(refOrCommit?: string | null): { hash: string; refName?: string } | null {
    const raw = String(refOrCommit || "").trim();
    if (!raw || raw === "HEAD") {
      return this.headCommit ? { hash: this.headCommit, refName: this.head.kind === "ref" ? this.head.value : undefined } : null;
    }
    if (this.refs[raw]) return { hash: this.refs[raw], refName: raw };
    const headRef = `refs/heads/${raw}`;
    if (this.refs[headRef]) return { hash: this.refs[headRef], refName: headRef };
    if (this.commits.has(raw)) return { hash: raw };
    return null;
  }

  private async buildDiffModel(baseTree: Map<string, string>, targetTree: Map<string, string>): Promise<DiffModel> {
    const files: DiffFile[] = [];
    const paths = new Set<string>([...baseTree.keys(), ...targetTree.keys()]);
    
    let changedCount = 0;
    for (const filePath of paths) {
      if (baseTree.get(filePath) !== targetTree.get(filePath)) changedCount++;
    }

    if (changedCount > 50) {
      const fakeHunk: DiffHunk = {
        header: `@@ -1,1 +1,2 @@`,
        oldStart: 1, oldLines: 1, newStart: 1, newLines: 2,
        lines: [`- `, `+${changedCount} files changed.`, `+Diff is too large to render inline.`]
      };
      files.push({
        key: 'MASSIVE_CHANGE_WARNING.md',
        path: 'MASSIVE_CHANGE_WARNING.md',
        oldPath: 'MASSIVE_CHANGE_WARNING.md',
        newPath: 'MASSIVE_CHANGE_WARNING.md',
        status: 'modified',
        isBinary: false,
        hunks: [fakeHunk],
        meta: { rawHeaderLines: [] },
      });
      return { files };
    }

    for (const filePath of paths) {
      const baseBlob = baseTree.get(filePath);
      const targetBlob = targetTree.get(filePath);
      if (baseBlob && targetBlob && baseBlob === targetBlob) continue;
      const baseText = baseBlob ? await this.loadBlobText(baseBlob) : "";
      const targetText = targetBlob ? await this.loadBlobText(targetBlob) : "";
      const status = baseBlob && !targetBlob ? "deleted" : !baseBlob && targetBlob ? "added" : "modified";
      const hunks = makeFullFileUnifiedHunks(baseText, targetText, { chunkLines: 220 });
      files.push({
        key: filePath,
        path: filePath,
        oldPath: status === "added" ? undefined : filePath,
        newPath: status === "deleted" ? undefined : filePath,
        status,
        isBinary: false,
        hunks,
        meta: { rawHeaderLines: [] },
      });
    }
    return { files };
  }

  private async readWorkspaceText(relPath: string): Promise<string | null> {
    const uri = vscode.Uri.joinPath(this.workspaceRoot, relPath);
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      return Buffer.from(bytes).toString("utf8");
    } catch {
      return null;
    }
  }

  private async getCurrentContentForPath(relPath: string): Promise<string> {
    const existingBlob = this.currentTree.get(relPath);
    if (existingBlob) return this.loadBlobText(existingBlob);
    const text = await this.readWorkspaceText(relPath);
    return text ?? "";
  }

  private async storeBlob(content: string): Promise<string> {
    const raw = Buffer.from(content ?? "", "utf8");
    const hash = sha256(Buffer.concat([Buffer.from("blob\0"), raw]));
    if (!this.objectOffsets.has(hash)) {
      const compressed = await deflate(raw);
      const record: VcsBlobObject = { type: "blob", hash, encoding: "utf8", compression: "deflate", size: raw.length, data: compressed.toString("base64") };
      const offset = await this.storage.appendRecord(record);
      this.objectOffsets.set(hash, offset);
    }
    return hash;
  }

  private async storeTree(tree: Map<string, string>): Promise<string> {
    const entries = sortEntries(tree);
    const hash = buildTreeHash(entries);
    if (!this.objectOffsets.has(hash)) {
      const record: VcsTreeObject = { type: "tree", hash, entries };
      const offset = await this.storage.appendRecord(record);
      this.objectOffsets.set(hash, offset);
    }
    this.trees.set(hash, new Map(tree));
    return hash;
  }

  private async storeCommit(commit: Omit<VcsCommitSummary, "hash">, advanceHead: boolean): Promise<string> {
    const hash = buildCommitHash(commit);
    if (!this.objectOffsets.has(hash)) {
      const record: VcsCommitObject = { type: "commit", hash, ...commit };
      const offset = await this.storage.appendRecord(record);
      this.objectOffsets.set(hash, offset);
    }
    this.commits.set(hash, { hash, ...commit });
    if (advanceHead) this.advanceHead(hash);
    return hash;
  }

  private advanceHead(commitHash: string) {
    if (this.head.kind === "ref") {
      this.refs[this.head.value] = commitHash;
    } else {
      const branch = `refs/heads/detached-${Date.now()}`;
      this.refs[branch] = commitHash;
      this.head = { kind: "ref", value: branch };
    }
    this.headCommit = commitHash;
  }

  private async loadBlobText(hash: string): Promise<string> {
    const cached = this.blobCache.get(hash);
    if (cached !== undefined) return cached;
    const offset = this.objectOffsets.get(hash);
    if (offset === undefined) throw new Error(`Blob not found: ${hash}`);
    const record = await this.storage.readRecordAt(offset);
    if (record?.type !== "blob") throw new Error(`Invalid blob record for ${hash}`);
    const compressed = Buffer.from(record.data, "base64");
    const raw = await inflate(compressed);
    const text = raw.toString("utf8");
    this.blobCache.set(hash, text);
    return text;
  }

  private async loadTree(hash: string): Promise<Map<string, string>> {
    const cached = this.trees.get(hash);
    if (cached) return cached;
    const offset = this.objectOffsets.get(hash);
    if (offset === undefined) throw new Error(`Tree not found: ${hash}`);
    const record = await this.storage.readRecordAt(offset);
    if (record?.type !== "tree") throw new Error(`Invalid tree record for ${hash}`);
    const map = new Map<string, string>();
    for (const entry of record.entries || []) {
      if (entry?.path && entry?.blob) map.set(entry.path, entry.blob);
    }
    this.trees.set(hash, map);
    return map;
  }

  /**
   * Applies the target tree to the workspace.
   * FIX: We explicitly DO NOT delete files that are missing in the target tree but present on disk.
   * This handles the case where the VCS has only indexed a subset of files (partial tracking).
   * Restoring to a commit should not wipe out untracked files.
   * 
   * It only overwrites files that exist in the target tree.
   * (If a file is in target tree, it is restored/created.)
   * (If a file is NOT in target tree, it is ignored - "kept intact").
   */
  private async applyTreeToWorkspace(targetTree: Map<string, string>): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    // We iterate ONLY over targetTree to restore/create files.
    // We do NOT iterate over currentTree or disk to find deletions.
    
    let changesCount = 0;

    for (const [relPath, targetBlob] of targetTree) {
        if (isBinaryPath(relPath)) continue;

        const uri = vscode.Uri.joinPath(this.workspaceRoot, relPath);
        const targetContent = await this.loadBlobText(targetBlob);
        
        let diskContent: string | null = null;
        try {
             // We verify existence to decide create vs replace
             const bytes = await vscode.workspace.fs.readFile(uri);
             diskContent = Buffer.from(bytes).toString('utf8');
        } catch {
            diskContent = null;
        }

        if (diskContent !== targetContent) {
             if (diskContent === null) {
                 edit.createFile(uri, { overwrite: true });
                 edit.insert(uri, new vscode.Position(0, 0), targetContent);
             } else {
                 const lines = diskContent.split('\n');
                 const lastLineIdx = Math.max(0, lines.length - 1);
                 const lastLineLen = lines[lastLineIdx].length;
                 const range = new vscode.Range(0, 0, lastLineIdx, lastLineLen);
                 edit.replace(uri, range, targetContent);
             }
             changesCount++;
        }
    }

    if (changesCount > 0) {
        const applied = await vscode.workspace.applyEdit(edit);
        if (!applied) {
             // Fallback: directly write if edit failed
             for (const [relPath, targetBlob] of targetTree) {
                  if (isBinaryPath(relPath)) continue;
                  const uri = vscode.Uri.joinPath(this.workspaceRoot, relPath);
                  const targetContent = await this.loadBlobText(targetBlob);
                  await vscode.workspace.fs.writeFile(uri, Buffer.from(targetContent, 'utf8'));
             }
        }
    }
  }

  private async fileExists(uri: vscode.Uri): Promise<boolean> {
    try { await vscode.workspace.fs.stat(uri); return true; } catch { return false; }
  }

  private async appendIndex(): Promise<void> {
    const objects: Record<string, number> = {};
    for (const [hash, offset] of this.objectOffsets) objects[hash] = offset;
    const commits: Record<string, VcsCommitSummary> = {};
    for (const [hash, summary] of this.commits) commits[hash] = summary;
    const index: VcsIndexObject = { type: "index", head: this.head, refs: { ...this.refs }, objects, commits, proposals: this.proposalLatest ? { latest: this.proposalLatest } : undefined };
    await this.storage.appendIndexRecord(index);
  }

  private async scanAll(): Promise<void> {
    const records = await this.storage.scanRecords();
    let lastIndex: VcsIndexObject | null = null;
    for (const { offset, record } of records) {
      if (!record || typeof record !== "object") continue;
      if (record.type === "blob" || record.type === "tree" || record.type === "commit") {
        if (record.hash) this.objectOffsets.set(record.hash, offset);
        if (record.type === "commit" && record.hash) {
          const summary: VcsCommitSummary = { hash: record.hash, tree: record.tree, parents: Array.isArray(record.parents) ? record.parents : [], timestamp: record.timestamp || nowIso(), actor: record.actor || "user", message: record.message || "", stats: record.stats };
          this.commits.set(record.hash, summary);
        }
      }
      if (record.type === "index") lastIndex = record as VcsIndexObject;
    }
    if (lastIndex) this.applyIndex(lastIndex);
    if (!this.refs[DEFAULT_BRANCH] && this.headCommit) this.refs[DEFAULT_BRANCH] = this.headCommit;
  }

  private applyIndex(index: VcsIndexObject): void {
    this.objectOffsets = new Map(Object.entries(index.objects || {}).map(([k, v]) => [k, v]));
    this.refs = { ...index.refs };
    this.head = index.head || { kind: "ref", value: DEFAULT_BRANCH };
    this.commits = new Map(Object.entries(index.commits || {}));
    this.proposalLatest = index.proposals?.latest || null;
    if (this.head.kind === "ref") this.headCommit = this.refs[this.head.value] || null;
    else this.headCommit = this.head.value || null;
    if (!this.refs[DEFAULT_BRANCH] && this.headCommit) this.refs[DEFAULT_BRANCH] = this.headCommit;
  }

  private async ensureReady(): Promise<void> {
    if (!this.initialized) await this.init();
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }
}
