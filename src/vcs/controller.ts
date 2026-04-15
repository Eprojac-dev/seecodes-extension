import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import { MiniVcsEngine } from "./engine";
import { VcsHistoryState } from "./types";
import { logError, logInfo } from "../log";
import { scanWorkspaceFiles, WorkspaceIgnore } from "../fileScanner";

export class VcsController implements vscode.Disposable {
  static instance?: VcsController;

  private engine: MiniVcsEngine | null = null;
  private readonly updateEmitter = new vscode.EventEmitter<void>();
  readonly onDidUpdate = this.updateEmitter.event;

  private disposables: vscode.Disposable[] = [];
  private pollTimer: NodeJS.Timeout | undefined;
  private lastMtimes = new Map<string, number>();
  private isPolling = false; // Guard against overlapping polls

  // Watcher for external changes
  private watcher: vscode.FileSystemWatcher | undefined;
  private externalChangeQueue = new Set<string>();
  private externalChangeTimer: NodeJS.Timeout | undefined;

  private ignoreChecker: WorkspaceIgnore | null = null;

  constructor(private readonly context: vscode.ExtensionContext) {
    VcsController.instance = this;
  }

  async start(): Promise<void> {
    if (!vscode.workspace.workspaceFolders?.length) return;

    const root = vscode.workspace.workspaceFolders[0].uri;
    const storePath = path.join(root.fsPath, ".idea", "agent", "vcs");

    this.ignoreChecker = new WorkspaceIgnore(root.fsPath);
    await this.ignoreChecker.init();

    const ignoreWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root.fsPath, "{.gitignore,.dockerignore}"));
    this.disposables.push(ignoreWatcher);
    const refreshIgnore = async () => {
        if (this.ignoreChecker) {
            await this.ignoreChecker.init();
        }
    };
    this.disposables.push(ignoreWatcher.onDidChange(refreshIgnore));
    this.disposables.push(ignoreWatcher.onDidCreate(refreshIgnore));
    this.disposables.push(ignoreWatcher.onDidDelete(refreshIgnore));

    this.engine = new MiniVcsEngine(
      root, 
      storePath, 
      (msg) => logInfo(`[vcs] ${msg}`),
      (relPath) => this.ignoreChecker ? this.ignoreChecker.ignores(relPath) : false
    );
    await this.engine.init();

    // Initial Baseline Check
    const history = this.engine.getHistoryState();
    if (history.commits.length === 0) {
        logInfo("[vcs] Fresh VCS detected. Capturing initial baseline...");
        try {
            const { files } = await scanWorkspaceFiles(root.fsPath);
            if (files.length > 0) {
                await this.engine.checkpointPaths(files, { 
                    actor: "system", 
                    reason: "initial", 
                    message: "Initial Baseline" 
                });
                // Initialize mtimes to avoid immediate poll triggers
                for (const f of files) {
                    try {
                        const st = await fs.stat(path.join(root.fsPath, f));
                        this.lastMtimes.set(f, st.mtimeMs);
                    } catch {}
                }
                this.updateEmitter.fire();
            }
        } catch (e) {
            logError("[vcs] Failed to capture initial baseline", e);
        }
    }

    // 1. File System Watcher for immediate external change detection
    // VS Code watcher respects files.watcherExclude (node_modules, .git usually)
    this.watcher = vscode.workspace.createFileSystemWatcher("**/*");
    this.disposables.push(this.watcher);

    const onWatcherEvent = (uri: vscode.Uri) => this.onExternalFsEvent(uri);
    this.disposables.push(this.watcher.onDidCreate(onWatcherEvent));
    this.disposables.push(this.watcher.onDidChange(onWatcherEvent));
    this.disposables.push(this.watcher.onDidDelete(onWatcherEvent));

    // 2. Background polling (fallback for offline changes or missed events)
    void this.pollForChanges();
    this.pollTimer = setInterval(() => void this.pollForChanges(), 30000);

    // 3. Editor events (Save)
    this.disposables.push(
      vscode.workspace.onDidSaveTextDocument(async (doc) => {
        if (!this.engine?.shouldTrackUri(doc.uri)) return;
        try {
          await this.engine.checkpointDocuments([doc], { actor: "user", reason: "save" });
          this.updateEmitter.fire();
        } catch (e) {
          logError("VCS save checkpoint failed", e);
        }
      })
    );

    // 4. VS Code File Operations (Rename/Delete/Create via Explorer)
    this.disposables.push(
      vscode.workspace.onDidCreateFiles(async (e) => {
        if (!this.engine) return;
        const paths = e.files.map((f) => this.toRelPath(f));
        await this.runPathCheckpoint(paths, { actor: "user", reason: "create" });
      })
    );

    this.disposables.push(
      vscode.workspace.onDidDeleteFiles(async (e) => {
        if (!this.engine) return;
        const paths = e.files.map((f) => this.toRelPath(f));
        await this.runPathCheckpoint(paths, { actor: "user", reason: "delete" });
      })
    );

    this.disposables.push(
      vscode.workspace.onDidRenameFiles(async (e) => {
        if (!this.engine) return;
        for (const file of e.files) {
          const oldPath = this.toRelPath(file.oldUri);
          const newPath = this.toRelPath(file.newUri);
          if (!oldPath && !newPath) continue;
          try {
            await this.engine.renamePath(oldPath || "", newPath || "", {
              actor: "user",
              reason: "rename",
            });
            this.updateEmitter.fire();
          } catch (err) {
            logError("VCS rename checkpoint failed", err);
          }
        }
      })
    );

    this.disposables.push(this.updateEmitter);
  }

  // Handle watcher events with debounce
  private onExternalFsEvent(uri: vscode.Uri) {
      if (!this.engine?.shouldTrackUri(uri)) return;
      
      const rel = this.toRelPath(uri);
      if (rel) {
          this.externalChangeQueue.add(rel);
          
          if (this.externalChangeTimer) clearTimeout(this.externalChangeTimer);
          this.externalChangeTimer = setTimeout(() => {
              void this.flushExternalChanges();
          }, 1000); // 1s buffer to group bursts (e.g. git checkout, batch copies)
      }
  }

  private async flushExternalChanges() {
      if (!this.engine || this.externalChangeQueue.size === 0) return;
      
      const paths = Array.from(this.externalChangeQueue);
      this.externalChangeQueue.clear();
      
      try {
          // Update mtimes to sync with poller (prevent double check)
          const rootPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          if (rootPath) {
              for (const p of paths) {
                  try {
                      const st = await fs.stat(path.join(rootPath, p));
                      this.lastMtimes.set(p, st.mtimeMs);
                  } catch {
                      this.lastMtimes.delete(p);
                  }
              }
          }

          // Checkpoint logic checks actual content hash, so false positives (touched files) 
          // won't create empty commits.
          const hash = await this.engine.checkpointPaths(paths, {
              actor: 'system',
              reason: 'external-change'
          });
          
          if (hash) {
              logInfo(`[vcs] Captured external changes: ${hash.slice(0,7)} (${paths.length} files)`);
              this.updateEmitter.fire();
          }
      } catch (e) {
          logError('Failed to checkpoint external changes', e);
      }
  }

  public async checkForChanges(): Promise<void> {
    return this.pollForChanges();
  }

  private async pollForChanges() {
    if (this.isPolling) return;
    
    if (!this.engine || !vscode.workspace.workspaceFolders?.length) return;
    this.isPolling = true;
    
    const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;

    try {
        const { files } = await scanWorkspaceFiles(rootPath);
        const candidates: string[] = [];

        for (const relPath of files) {
            if (!this.engine.shouldTrackPath(relPath)) continue;
            
            const absPath = path.join(rootPath, relPath);
            try {
                const st = await fs.stat(absPath);
                const mtime = st.mtimeMs;
                const last = this.lastMtimes.get(relPath);
                
                if (!last || mtime > last) {
                    candidates.push(relPath);
                    this.lastMtimes.set(relPath, mtime);
                }
            } catch {
                // Ignore
            }
        }

        if (candidates.length > 0) {
            const commitHash = await this.engine.checkpointPaths(candidates, { 
                actor: "system", 
                reason: "external-change" 
            });
            
            if (commitHash) {
                logInfo(`[vcs] Poller captured changes: ${commitHash.slice(0, 7)}`);
                this.updateEmitter.fire();
            }
        }
    } catch (e) {
        logError("VCS poll failed", e);
    } finally {
        this.isPolling = false;
    }
  }

  async getHistoryState(): Promise<VcsHistoryState | null> {
    if (!this.engine) return null;
    return this.engine.getHistoryState();
  }

  async getAllChangedFiles(): Promise<string[]> {
    if (!this.engine) return [];
    return this.engine.getAllChangedFiles();
  }

  async getChangedFilesCount(base: string, compare: string): Promise<number> {
    if (!this.engine) throw new Error("VCS not initialized.");
    return this.engine.getChangedFilesCount(base, compare);
  }

  async diff(base: string, compare: string): Promise<string> {
    if (!this.engine) throw new Error("VCS not initialized.");
    return this.engine.diffBetween(base, compare);
  }

  async checkout(target: string): Promise<void> {
    if (!this.engine) return;
    await this.engine.checkout(target);
    this.updateEmitter.fire();
  }

  async createBranch(name: string, from?: string): Promise<void> {
    if (!this.engine) return;
    await this.engine.createBranch(name, from);
    this.updateEmitter.fire();
  }

  async recordProposal(diffText: string, message?: string): Promise<void> {
    if (!this.engine) return;
    await this.engine.recordProposal(diffText, message);
    this.updateEmitter.fire();
  }

  async checkpointAiPaths(paths: string[], message?: string): Promise<void> {
    if (!this.engine) return;
    await this.engine.checkpointPaths(paths, {
      actor: "ai",
      reason: "ai-change",
      message,
    });
    this.updateEmitter.fire();
  }

  async createManualCheckpoint(paths: string[], message?: string): Promise<void> {
    if (!this.engine) return;
    await this.engine.checkpointPaths(paths, {
      actor: "user",
      reason: "manual",
      message: message || "Manual Checkpoint"
    });
    this.updateEmitter.fire();
  }

  dispose(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.externalChangeTimer) clearTimeout(this.externalChangeTimer);
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    this.disposables = [];
  }

  private async runPathCheckpoint(
    rawPaths: Array<string | null>,
    opts: { actor: "user" | "ai"; reason: string }
  ) {
    if (!this.engine) return;
    const paths = rawPaths.filter((p): p is string => !!p);
    if (!paths.length) return;

    try {
      await this.engine.checkpointPaths(paths, opts);
      this.updateEmitter.fire();
    } catch (e) {
      logError("VCS path checkpoint failed", e);
    }
  }

  private toRelPath(uri: vscode.Uri): string | null {
    if (uri.scheme !== "file") return null;
    if (!vscode.workspace.workspaceFolders?.length) return null;
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const rel = path.relative(root, uri.fsPath).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..")) return null;
    return rel;
  }
}
