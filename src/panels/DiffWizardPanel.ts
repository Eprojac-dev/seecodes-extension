import * as vscode from "vscode";
import * as path from "path";
import * as crypto from "crypto";
import { applyDiffToWorkspace, applyHunksToText, invertHunk } from "../diff/apply";
import { parseUnifiedDiff } from "../diff/parser";
import { validateDiffAgainstWorkspace } from "../diff/validate";
import { makeFullFileUnifiedHunks, md5Text, renderUnifiedDiff } from "../diff/compare";
import { DiffFile, DiffModel, DiffHunk } from "../diff/types";
import { logError, logInfo, showLogs } from "../log";
import { TaskSnapshotStore, TaskFilesSnapshot } from "../taskSnapshot";
import { VcsController } from "../vcs/controller";

type BaselineEntry = {
  capturedAt: number;
  effectivePath: string;
  text: string;
  md5: string;
};

type ExpectedBuildStats = {
  hunks: number;
  applied: number;
  conflicts: number;
  alreadyApplied: number;
  unanchored: number;
  added: number;
  removed: number;
};

type ExpectedEntry = {
  path: string;
  exists: boolean;
  text: string;
  md5: string;
  buildStats: ExpectedBuildStats;
  note?: string;
};

type ComparisonFileModel = {
  key: string;
  path: string;
  status: string;
  baselineCapturedAt: number;
  baselineEffectivePath: string;
  baselineMd5: string;
  currentReadAt: number;
  currentEffectivePath: string;
  currentMd5: string;
  expectedMd5: string;
  currentToExpectedHunks: DiffHunk[];
  applyStats: {
    hunks: number;
    applied: number;
    conflicts: number;
    unanchored: number;
    alreadyApplied: number;
    added: number;
    removed: number;
  };
  state:
    | "current_matches_expected"
    | "current_matches_baseline"
    | "workspace_modified_since_open"
    | "expected_build_had_skips";
  note?: string;
};

type WorkspaceComparisonModel = {
  generatedAt: number;
  baselineCapturedAt: number;
  files: Record<string, ComparisonFileModel>;
};

export class DiffWizardPanel {
  public static current?: DiffWizardPanel;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  private originalDiffText: string = "";
  private diffText: string = "";
  private refreshSeq = 0;
  private baselineCapturedAt = 0;
  private baselineByPath = new Map<string, BaselineEntry>();
  private expectedByPath = new Map<string, ExpectedEntry>();
  private expectedKey = "";
  private trackedPaths = new Set<string>();
  private refreshTimer?: NodeJS.Timeout;
  private refreshPendingWhileHidden = false;

  private taskId?: string;
  private taskPrompt?: string; 
  private taskSnapshot?: TaskFilesSnapshot;

  private lastComparison?: WorkspaceComparisonModel;

  private constructor(private readonly context: vscode.ExtensionContext, title: string) {
    this.panel = vscode.window.createWebviewPanel(
      "seeCodes.diffWizard",
      title,
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")] }
    );

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.html = this.getHtml(this.panel.webview);

    this.disposables.push(
      this.panel.onDidChangeViewState(() => {
        if (this.panel.visible) {
          if (this.refreshPendingWhileHidden) {
            this.refreshPendingWhileHidden = false;
            void this.refreshFromWorkspace();
          } else {
            void this.refreshFromWorkspace();
          }
        }
      })
    );

    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        try {
          if (!this.trackedPaths.size) return;
          const rel = this.toWorkspaceRelPath(e.document.uri);
          if (!rel) return;
          if (this.trackedPaths.has(rel)) {
            this.scheduleRefresh("textDocumentChanged");
          }
        } catch {
        }
      })
    );

    const watcher = vscode.workspace.createFileSystemWatcher("**/*");
    this.disposables.push(watcher);

    const onFsEvent = (uri: vscode.Uri) => {
      try {
        if (!this.trackedPaths.size) return;
        const rel = this.toWorkspaceRelPath(uri);
        if (!rel) return;
        if (this.trackedPaths.has(rel)) {
          this.scheduleRefresh("fileSystemEvent");
        }
      } catch {
      }
    };

    this.disposables.push(watcher.onDidCreate(onFsEvent));
    this.disposables.push(watcher.onDidChange(onFsEvent));
    this.disposables.push(watcher.onDidDelete(onFsEvent));
  }

  public static show(
    context: vscode.ExtensionContext,
    diffText: string,
    title: string,
    opts?: { taskId?: string, prompt?: string }
  ) {
    logInfo(`DiffWizardPanel.show: title="${title}" diffBytes=${Buffer.byteLength(diffText || "", "utf8")}`);

    if (DiffWizardPanel.current) {
      DiffWizardPanel.current.panel.title = title;
      DiffWizardPanel.current.taskId = opts?.taskId;
      DiffWizardPanel.current.taskPrompt = opts?.prompt;
      DiffWizardPanel.current.taskSnapshot = TaskSnapshotStore.get(opts?.taskId);
      DiffWizardPanel.current.resetForNewDiff(diffText || "");
      DiffWizardPanel.current.panel.reveal(vscode.ViewColumn.Active);
      void DiffWizardPanel.current.refreshFromWorkspace();
      return;
    }

    const p = new DiffWizardPanel(context, title);
    p.taskId = opts?.taskId;
    p.taskPrompt = opts?.prompt;
    p.taskSnapshot = TaskSnapshotStore.get(opts?.taskId);
    p.resetForNewDiff(diffText || "");

    DiffWizardPanel.current = p;
    p.wire();
    void p.refreshFromWorkspace();
  }

  private resetForNewDiff(diffText: string) {
    this.originalDiffText = diffText || "";
    this.diffText = this.originalDiffText;
    this.baselineCapturedAt = this.taskSnapshot?.capturedAt || Date.now();
    this.baselineByPath.clear();
    this.expectedByPath.clear();
    this.expectedKey = "";
    this.rebuildTrackedPathsFromOriginalDiff();
  }

  private wire() {
    this.panel.webview.onDidReceiveMessage(async (msg) => {
      try {
        if (msg.type === "diffWizardReady") {
          void this.refreshFromWorkspace();
          return;
        }
        if (msg.type === "diffWizardRefreshRequest") {
          void this.refreshFromWorkspace();
          return;
        }
        if (msg.type === "diffWizardCancel") {
          this.panel.dispose();
          return;
        }
        
        // --- ACTION HANDLERS ---
        if (msg.type === "acceptHunk") {
            await this.handleAcceptHunk(msg.fileKey, msg.hunkIndex);
            return;
        }
        if (msg.type === "declineHunk") {
            await this.handleDeclineHunk(msg.fileKey, msg.hunkIndex);
            return;
        }
        if (msg.type === "acceptFile") {
            await this.handleAcceptFile(msg.fileKey);
            return;
        }
        if (msg.type === "declineFile") {
            await this.handleDeclineFile(msg.fileKey);
            return;
        }
        if (msg.type === "acceptAll") {
            await this.handleAcceptAll();
            return;
        }

      } catch (e) {
        logError("DiffWizardPanel: message handler failed", e);
        vscode.window.showErrorMessage(`Task Changes failed: ${e}`);
      }
    });
  }

  // --- Handlers ---

  private async handleAcceptHunk(fileKey: string, hunkIndex: number) {
      logInfo(`[diffWizard] Accepting hunk file=${fileKey} hunkIndex=${hunkIndex}`);
      if (!this.lastComparison) return;
      const fileModel = this.lastComparison.files[fileKey];
      if (!fileModel || !fileModel.currentToExpectedHunks || !fileModel.currentToExpectedHunks[hunkIndex]) return;

      const hunk = fileModel.currentToExpectedHunks[hunkIndex];
      
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
      if (!ws) return;

      const relPath = this.safeNormalizeRel(fileModel.path);
      if (!relPath) return;

      try {
        const read = await this.readWorkspaceText(relPath);
        const originalText = read.text;
        
        const res = applyHunksToText(originalText, [hunk], undefined, { bestEffort: true, validate: true, allowUnanchored: false });
        if (res.appliedHunks > 0) {
            const uri = vscode.Uri.joinPath(ws, relPath);
            await vscode.workspace.fs.writeFile(uri, Buffer.from(res.text, 'utf8'));
            logInfo(`Applied hunk to ${relPath}`);
            await this.checkpointAi([relPath], `AI applied hunk: ${fileModel.path}`);
        } else {
            vscode.window.showWarningMessage("Could not apply hunk (conflicts or drift).");
        }
      } catch (e: any) {
          vscode.window.showErrorMessage(`Failed to apply hunk: ${e.message}`);
      }
  }

  private async handleDeclineHunk(fileKey: string, hunkIndex: number) {
      logInfo(`[diffWizard] Declining hunk file=${fileKey} hunkIndex=${hunkIndex}`);
      if (!this.lastComparison) return;
      const fileModel = this.lastComparison.files[fileKey];
      if (!fileModel || !fileModel.currentToExpectedHunks || !fileModel.currentToExpectedHunks[hunkIndex]) return;

      const hunk = fileModel.currentToExpectedHunks[hunkIndex];
      
      const expectedEntry = this.expectedByPath.get(fileKey);
      if (!expectedEntry) return;

      try {
          const inv = invertHunk(hunk);
          const newExpRes = applyHunksToText(expectedEntry.text, [inv], undefined, { bestEffort: true, validate: false }); 
          
          await this.updateOriginalDiffForFile(fileKey, newExpRes.text);
      } catch (e: any) {
          vscode.window.showErrorMessage(`Failed to decline hunk: ${e.message}`);
      }
  }

  private async handleAcceptFile(fileKey: string) {
      logInfo(`[diffWizard] Accepting file ${fileKey}`);
      if (!this.lastComparison) return;
      const fileModel = this.lastComparison.files[fileKey];
      if (!fileModel) return;

      const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
      if (!ws) return;
      const relPath = this.safeNormalizeRel(fileModel.path);
      if (!relPath) return;

      const expectedEntry = this.expectedByPath.get(fileKey);
      if (!expectedEntry) return;

      try {
        const uri = vscode.Uri.joinPath(ws, relPath);
        if (fileModel.status === 'deleted') {
            await vscode.workspace.fs.delete(uri, { recursive: false, useTrash: false });
        } else {
            await vscode.workspace.fs.writeFile(uri, Buffer.from(expectedEntry.text, 'utf8'));
        }
        logInfo(`Accepted file ${relPath}`);
        await this.checkpointAi([relPath], `AI applied file: ${fileModel.path}`);
      } catch (e: any) {
          vscode.window.showErrorMessage(`Failed to accept file: ${e.message}`);
      }
  }

  private async handleDeclineFile(fileKey: string) {
      logInfo(`[diffWizard] Declining file ${fileKey}`);
      if (!this.lastComparison) return;
      const fileModel = this.lastComparison.files[fileKey];
      if (!fileModel) return;

      try {
        const read = await this.readWorkspaceText(fileModel.path);
        const currentText = read.text;
        
        await this.updateOriginalDiffForFile(fileKey, currentText);
      } catch (e: any) {
          vscode.window.showErrorMessage(`Failed to decline file: ${e.message}`);
      }
  }

  private async handleAcceptAll() {
      logInfo(`[diffWizard] Accepting all remaining changes.`);
      try {
        const result = await applyDiffToWorkspace(this.originalDiffText, undefined, {
            logger: (m) => logInfo(m),
            bestEffort: true,
            validate: true,
            allowUnanchored: false,
            throwOnConflict: false,
            dryRun: false
        });

        const model = parseUnifiedDiff(this.originalDiffText);
        const paths = model.files.map((f) => f.path);
        if (result.appliedFiles > 0 || result.alreadyAppliedHunks > 0) {
          const checkpointMessage =
            result.conflictedHunks > 0 || result.unanchoredHunks > 0
              ? "AI applied partial changes from Task Changes panel"
              : "AI applied all changes";
          await this.checkpointAi(paths, checkpointMessage);
        }

        if (result.conflictedHunks > 0 || result.unanchoredHunks > 0) {
          logInfo(
            `[diffWizard] Accept all completed with unresolved hunks. appliedHunks=${result.appliedHunks} conflicted=${result.conflictedHunks} unanchored=${result.unanchoredHunks}`
          );
          vscode.window.showWarningMessage(
            `Accepted ${result.appliedHunks} hunks, but skipped ${result.conflictedHunks + result.unanchoredHunks} conflicted/unanchored hunk(s). Review the remaining changes in the Task Changes panel.`
          );
          await this.refreshFromWorkspace();
          return;
        }

        logInfo(`[diffWizard] Accepted all changes. appliedFiles=${result.appliedFiles} appliedHunks=${result.appliedHunks} alreadyApplied=${result.alreadyAppliedHunks}`);

        this.panel.dispose();
      } catch (e: any) {
          vscode.window.showErrorMessage(`Failed to accept all: ${e.message}`);
      }
  }

  private async updateOriginalDiffForFile(fileKey: string, newExpectedText: string) {
      const baseline = this.baselineByPath.get(fileKey);
      const baselineText = baseline ? baseline.text : "";
      
      const newOriginalHunks = makeFullFileUnifiedHunks(baselineText, newExpectedText, { chunkLines: 220 });

      let model: DiffModel;
      try {
          model = parseUnifiedDiff(this.originalDiffText);
      } catch {
          return;
      }

      const file = model.files.find(f => f.path === fileKey || f.key === fileKey);
      
      if (file) {
          file.hunks = newOriginalHunks;
          if (baselineText === newExpectedText) {
             file.status = 'modified'; 
             file.hunks = [];
          }
      } else {
          return;
      }

      this.originalDiffText = renderUnifiedDiff(model);
      this.diffText = this.originalDiffText;
      this.expectedKey = ""; 
      logInfo(`[diffWizard] Rebuilt panel diff after user action. file=${fileKey} bytes=${Buffer.byteLength(this.originalDiffText, 'utf8')}`);
      
      await this.refreshFromWorkspace();
  }

  private async checkpointAi(paths: string[], message: string) {
    if (!paths.length) return;
    try {
      await VcsController.instance?.checkpointAiPaths(paths, message);
    } catch (e) {
      logError("Failed to write AI checkpoint to local history", e);
    }
  }

  // --- End Handlers ---

  private scheduleRefresh(reason: string) {
    if (!this.panel.visible) {
      this.refreshPendingWhileHidden = true;
      return;
    }
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      void this.refreshFromWorkspace();
    }, 250);
  }

  private rebuildTrackedPathsFromOriginalDiff() {
    this.trackedPaths.clear();
    if (!this.originalDiffText) return;
    let model: DiffModel | undefined;
    try {
      model = parseUnifiedDiff(this.originalDiffText);
    } catch {
      model = undefined;
    }
    if (!model) return;
    for (const f of model.files) {
      const p1 = this.safeNormalizeRel(f.path);
      if (p1) this.trackedPaths.add(p1);
      if (f.oldPath) {
        const p2 = this.safeNormalizeRel(f.oldPath);
        if (p2) this.trackedPaths.add(p2);
      }
      if (f.newPath) {
        const p3 = this.safeNormalizeRel(f.newPath);
        if (p3) this.trackedPaths.add(p3);
      }
    }
  }

  private toWorkspaceRelPath(uri: vscode.Uri): string | null {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!ws) return null;
    if (uri.scheme !== "file") return null;
    const rel = vscode.workspace.asRelativePath(uri, false);
    return this.safeNormalizeRel(rel);
  }

  private safeNormalizeRel(p: string | undefined): string | null {
    if (!p) return null;
    const raw = String(p).replace(/\\/g, "/").replace(/^\/+/, "");
    const norm = path.posix.normalize(raw);
    if (!norm || norm === "." || norm.startsWith("..") || path.posix.isAbsolute(norm)) return null;
    return norm;
  }

  private async readWorkspaceText(relPath: string): Promise<{ exists: boolean; text: string }> {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!ws) throw new Error("No workspace folder is open.");
    const safe = this.safeNormalizeRel(relPath);
    if (!safe) return { exists: false, text: "" };
    const uri = vscode.Uri.joinPath(ws, safe);

    const openDoc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (openDoc) {
      return { exists: true, text: openDoc.getText() };
    }

    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      return { exists: true, text: Buffer.from(bytes).toString("utf8") };
    } catch {
      return { exists: false, text: "" };
    }
  }

  private async readEffectiveFileText(f: DiffFile): Promise<{ effectivePath: string; exists: boolean; text: string }> {
    const desired = this.safeNormalizeRel(f.path) || f.path;
    const readDesired = await this.readWorkspaceText(desired);
    if (readDesired.exists) {
      return { effectivePath: desired, exists: true, text: readDesired.text };
    }
    if (f.status === "renamed" && f.oldPath) {
      const oldp = this.safeNormalizeRel(f.oldPath) || f.oldPath;
      const readOld = await this.readWorkspaceText(oldp);
      if (readOld.exists) {
        return { effectivePath: oldp, exists: true, text: readOld.text };
      }
    }
    return { effectivePath: desired, exists: false, text: "" };
  }

  private async ensureBaselineCapturedForModel(model: DiffModel) {
    for (const f of model.files) {
      const key = f.path;
      if (this.baselineByPath.has(key)) continue;
      const snap = this.taskSnapshot;
      if (snap) {
        const snapKey =
          (f.status === "renamed" && f.oldPath ? this.safeNormalizeRel(f.oldPath) : null) ||
          this.safeNormalizeRel(f.path);
        if (snapKey && snap.files[snapKey] && snap.files[snapKey].exists && !snap.files[snapKey].isBinary) {
          const text = snap.files[snapKey].text || "";
          this.baselineByPath.set(key, {
            capturedAt: snap.capturedAt,
            effectivePath: snapKey,
            text,
            md5: md5Text(text),
          });
          continue;
        }
        if (snapKey && snap.files[snapKey] && !snap.files[snapKey].exists) {
          this.baselineByPath.set(key, {
            capturedAt: snap.capturedAt,
            effectivePath: snapKey,
            text: "",
            md5: md5Text(""),
          });
          continue;
        }
      }
      const read = await this.readEffectiveFileText(f);
      const text = read.text || "";
      this.baselineByPath.set(key, {
        capturedAt: Date.now(),
        effectivePath: read.effectivePath,
        text,
        md5: md5Text(text),
      });
    }
  }

  public dispose() {
    DiffWizardPanel.current = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const x = this.disposables.pop();
      if (x) x.dispose();
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const mediaUri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', f));
    const styleBase = mediaUri('style.base.css');
    
    const scripts = ['utils.js', 'diffParser.js', 'diffPanel.js'];
    const scriptTags = scripts.map(f => `<script src="${mediaUri(f)}"></script>`).join('\n');
    
    const styleHunks = mediaUri('style.diff.hunks.css');
    const styleLayout = mediaUri('style.diff.layout.css');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${styleBase}" rel="stylesheet">
  <link href="${styleLayout}" rel="stylesheet">
  <link href="${styleHunks}" rel="stylesheet">
  <title>Task Changes</title>
</head>
<body>
  <div id="root">
    <div style="padding: 20px; text-align: center; color: var(--vscode-descriptionForeground);">
        Loading changes...
    </div>
  </div>
  ${scriptTags}
</body>
</html>`;
  }

  public async refreshFromWorkspace() {
    this.refreshSeq++;
    const seq = this.refreshSeq;

    let model: DiffModel;
    try {
        model = parseUnifiedDiff(this.originalDiffText);
    } catch {
        return; 
    }

    await this.ensureBaselineCapturedForModel(model);

    const files: Record<string, ComparisonFileModel> = {};
    
    for (const f of model.files) {
        const key = f.path; 
        
        const baseline = this.baselineByPath.get(key);
        const baselineText = baseline ? baseline.text : '';

        let expectedText = baselineText;
        let expectedBuildStats: ExpectedBuildStats = { hunks: f.hunks.length, applied: 0, conflicts: 0, alreadyApplied: 0, unanchored: 0, added: 0, removed: 0 };
        
        if (!f.isBinary && f.status !== 'binary') {
            const res = applyHunksToText(baselineText, f.hunks);
            expectedText = res.text;
            expectedBuildStats = {
                hunks: f.hunks.length,
                applied: res.appliedHunks,
                conflicts: res.skippedConflicts,
                alreadyApplied: res.skippedAlreadyApplied,
                unanchored: res.skippedUnanchored,
                added: res.added,
                removed: res.removed
            };
        }
        
        this.expectedByPath.set(key, {
            path: f.path,
            exists: true, 
            text: expectedText,
            md5: md5Text(expectedText),
            buildStats: expectedBuildStats
        });

        const readCurrent = await this.readEffectiveFileText(f);
        const currentText = readCurrent.text;

        let currentToExpectedHunks: DiffHunk[] = [];
        if (!f.isBinary && f.status !== 'binary') {
            currentToExpectedHunks = makeFullFileUnifiedHunks(currentText, expectedText);
        }

        let applyStats = { hunks: 0, applied: 0, conflicts: 0, unanchored: 0, alreadyApplied: 0, added: 0, removed: 0 };
        if (currentToExpectedHunks.length > 0) {
            const val = applyHunksToText(currentText, currentToExpectedHunks, undefined, { bestEffort: true, validate: true });
            applyStats = {
                hunks: currentToExpectedHunks.length,
                applied: val.appliedHunks,
                conflicts: val.skippedConflicts,
                unanchored: val.skippedUnanchored,
                alreadyApplied: val.skippedAlreadyApplied,
                added: val.added,
                removed: val.removed
            };
        }
        const expectedSkippedHunks = expectedBuildStats.conflicts + expectedBuildStats.unanchored;
        let state: ComparisonFileModel['state'] = 'workspace_modified_since_open';
        let note: string | undefined;
        if (expectedSkippedHunks > 0) {
            state = 'expected_build_had_skips';
            note = `Expected AI output skipped ${expectedSkippedHunks} hunk(s) while reconstructing the diff from the baseline snapshot.`;
        } else if (currentText === expectedText) {
            state = 'current_matches_expected';
            note = 'Current workspace already matches the expected AI output.';
        } else if (currentText === baselineText) {
            state = 'current_matches_baseline';
            note = 'Current workspace still matches the baseline snapshot captured when the panel opened.';
        } else {
            note = 'Current workspace differs from both the baseline snapshot and the expected AI output.';
        }

        files[key] = {
            key,
            path: f.path,
            status: f.status,
            baselineCapturedAt: baseline?.capturedAt || 0,
            baselineEffectivePath: baseline?.effectivePath || '',
            baselineMd5: baseline?.md5 || '',
            currentReadAt: Date.now(),
            currentEffectivePath: readCurrent.effectivePath,
            currentMd5: md5Text(currentText),
            expectedMd5: md5Text(expectedText),
            currentToExpectedHunks,
            applyStats,
            state,
            note
        };
    }

    this.lastComparison = {
        generatedAt: Date.now(),
        baselineCapturedAt: this.baselineCapturedAt,
        files
    };
    const comparisonFiles = Object.values(files);
    const matchesExpected = comparisonFiles.filter((file) => file.state === 'current_matches_expected').length;
    const matchesBaseline = comparisonFiles.filter((file) => file.state === 'current_matches_baseline').length;
    const workspaceDrift = comparisonFiles.filter((file) => file.state === 'workspace_modified_since_open').length;
    const expectedBuildSkips = comparisonFiles.filter((file) => file.state === 'expected_build_had_skips').length;
    logInfo(
      `[diffWizard] Comparison refreshed. files=${comparisonFiles.length} matchesExpected=${matchesExpected} matchesBaseline=${matchesBaseline} drift=${workspaceDrift} expectedBuildSkips=${expectedBuildSkips}`
    );

    if (seq === this.refreshSeq && this.panel.visible) {
        this.panel.webview.postMessage({
            type: 'diffWizardState',
            value: this.lastComparison,
            taskId: this.taskId,
            taskPrompt: this.taskPrompt
        });
    }
  }
}
