import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ApiClient } from '../api';
import { TaskSessionManager, TaskSession } from '../session';
import { captureFilesSnapshot, TaskSnapshotStore, TaskFilesSnapshot, FilesSnapshot } from '../taskSnapshot';
import { logInfo, logError } from '../log';
import { getTemplate } from '../templates/registry';
import { ContextFolder } from '../templates/types';
import { getSidebarHtml } from './SidebarContent';
import { getTranslations } from '../l10n';
import { ProjectIndexer, optimizeExplainersForAnalysis, EXPLAINERS_REL_PATH } from '../indexer';
import { VcsController } from '../vcs/controller';
import { buildDependencyAnalyzerPrompt } from '../prompts/base';
import { CodeGraphGenerator } from '../graph/graphGenerator';
import { sanitizeRecentActivityLogs } from '../progress/recentActivityLog';
import { scanWorkspaceFiles, scanContextFiles } from '../fileScanner';
import { TokenEstimator } from '../tokenEstimator';
import { makeFullFileUnifiedHunks } from '../diff/compare';
import { DiffWizardPanel } from '../panels/DiffWizardPanel';

const SETTINGS_FILE = '.idea/agent/seecodes-settings.json';

type ProjectSettings = {
    model?: string;
    template?: string;
    contextFolders?: ContextFolder[];
};

function scrubContent(text: string): string {
    if (!text) return '';
    return text.replace(/[a-zA-Z0-9+/=]{128,}/g, (match) => {
        return match.slice(0, 128) + '...';
    });
}

type MessageHandler = (data: any) => Promise<void>;

export class TaskSidebarProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'seeCodes.taskSidebar';
    public static instance?: TaskSidebarProvider;

    private view?: vscode.WebviewView;
    private contextFolders: ContextFolder[] = [];
    private indexer: ProjectIndexer;
    
    private messageHandlers: Record<string, MessageHandler> = {
        'webview-ready': async () => {
            this.refresh();
            await this.sendVcsState();
        },
        'connect': async (data) => this.handleConnect(data.link),
        'disconnect': async () => {
            await this.sessionManager.clear();
            this.refresh();
        },
        'refresh': async () => this.refresh(),
        'run-task': async (data) => this.runTask(data),
        'estimate-tokens': async (data) => this.handleEstimateTokens(data),
        'get-files': async () => this.sendFiles(),
        'add-context-folder': async () => this.addContextFolder(),
        'remove-context-folder': async (data) => this.removeContextFolder(data.index),
        'save-settings': async (data) => this.saveSettingsFromMsg(data),
        'generate-codegraph': async () => this.generateCodeGraph(),
        'trigger-review': async () => {
            await vscode.commands.executeCommand('seeCodes.triggerReview');
        },
        'openDiffView': async (data) => {
            DiffWizardPanel.show(this._context, data.diffText, data.title, { taskId: data.taskId, prompt: data.prompt });
        },
        'vcs:getHistory': async () => this.sendVcsState(),
        'vcs:checkout': async (data) => {
            if (this.vcs) {
                await this.vcs.checkout(String(data.target || ''));
                await this.sendVcsState();
            }
        },
        'vcs:createBranch': async (data) => {
            if (this.vcs) {
                await this.vcs.createBranch(String(data.name || ''), String(data.from || ''));
                await this.sendVcsState();
            }
        },
        'vcs:diff': async (data) => {
            if (this.vcs) {
                try {
                    const diffText = await this.vcs.diff(String(data.base || ''), String(data.compare || ''));
                    this.view?.webview.postMessage({ type: 'vcs:diffResult', diffText });
                } catch (e: any) {
                    this.view?.webview.postMessage({ type: 'vcs:error', error: String(e?.message || e) });
                }
            }
        },
        'vcs:checkpoint': async (data) => {
            if (this.vcs) {
                try {
                    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                    if (root) {
                        const { files } = await scanWorkspaceFiles(root);
                        await this.vcs.createManualCheckpoint(files, String(data.message || ''));
                        await this.sendVcsState();
                    }
                } catch (e: any) {
                    this.view?.webview.postMessage({ type: 'vcs:error', error: String(e?.message || e) });
                }
            }
        },
        'pickFolder': async () => {
            const picked = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: 'Select folder',
            });
            const uri = picked?.[0];
            if (uri) {
                this.view?.webview.postMessage({ command: 'pickedFolder', path: uri.fsPath });
            }
        }
    };

    constructor(
        private readonly _context: vscode.ExtensionContext,
        private readonly sessionManager: TaskSessionManager,
        private readonly vcs?: VcsController
    ) {
        this.indexer = new ProjectIndexer(_context);
        TaskSidebarProvider.instance = this;

        if (this.vcs) {
            this._context.subscriptions.push(
                this.vcs.onDidUpdate(() => {
                    void this.sendVcsState();
                })
            );
        }
    }

    public static log(msg: string, level: 'info' | 'warn' | 'error' = 'info') {
        if (TaskSidebarProvider.instance) {
            TaskSidebarProvider.instance.postLog(msg, level);
        }
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ) {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._context.extensionUri],
        };

        this.refresh();

        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this.refresh();
            }
        });

        webviewView.webview.onDidReceiveMessage(async (data) => {
            const handler = this.messageHandlers[data.type];
            if (handler) {
                try {
                    await handler(data);
                } catch (e: any) {
                    logError(`Handler for ${data.type} failed`, e);
                    this.postLog(`Error handling ${data.type}: ${e.message}`, 'error');
                }
            } else {
                logError(`No handler for message type: ${data.type}`);
            }
        });
    }

    private async generateCodeGraph() {
        if (!vscode.workspace.workspaceFolders?.length) {
            this.postLog("No workspace folder open.", 'error');
            return;
        }
        const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
        this.postLog("Generating code graph (this may take a while)...");

        try {
            const generator = new CodeGraphGenerator(root);
            const graph = await generator.generate();

            const graphPath = path.join(root, '.idea', 'agent', 'codegraph.json');
            await fs.promises.mkdir(path.dirname(graphPath), { recursive: true });
            
            let json = '';
            try {
                json = JSON.stringify(graph, null, 2);
            } catch (jsonErr: any) {
                if (jsonErr.message && jsonErr.message.includes("Invalid string length")) {
                    throw new Error("Graph too large to serialize (Invalid string length). Try excluding files or reducing workspace size.");
                }
                throw jsonErr;
            }
            
            await fs.promises.writeFile(graphPath, json, 'utf8');

            this.postLog(`Code graph generated and saved to ${graphPath}`, 'info');
            vscode.window.showInformationMessage(`Code graph saved to .idea/agent/codegraph.json`);
        } catch (e: any) {
            this.postLog(`Code graph generation failed: ${e.message}`, 'error');
            logError("Graph generation failed", e);
        }
    }

    private async sendProgressData() {
        const session = await this.sessionManager.get();
        if (!session) return;

        const api = new ApiClient(session);
        const progress = await api.getTaskProgress(session.projectId);
        
        let logs: string[] = [];
        if (vscode.workspace.workspaceFolders?.length) {
            const p = path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.idea', 'agent', 'progress_logs.json');
            try {
                if (fs.existsSync(p)) {
                    const raw = await fs.promises.readFile(p, 'utf8');
                    const data = JSON.parse(raw);
                    if (data.taskId === session.taskId) {
                        logs = sanitizeRecentActivityLogs(
                            Array.isArray(data.logs) ? data.logs.map(String) : []
                        ).logs;
                    }
                }
            } catch (e) {}
        }

        this.view?.webview.postMessage({
            type: 'progress-data',
            value: {
                progress: progress,
                localLogs: logs
            }
        });
    }

    public refresh() {
        if (!this.view) return;
        const config = vscode.workspace.getConfiguration('seeCodes');
        let lang = config.get<string>('language') || 'auto';
        if (lang === 'auto') {
            lang = vscode.env.language;
        }
        const t = getTranslations(lang);

        this.view.webview.html = getSidebarHtml(this.view.webview, this._context.extensionUri, t);

        this.sessionManager.get().then(session => {
            this.view?.webview.postMessage({
                type: 'session-status',
                value: {
                    connected: !!session,
                    projectId: session?.projectId,
                    taskId: session?.taskId,
                    expiresAtIso: session?.expiresAt ? new Date(session.expiresAt * 1000).toISOString() : undefined
                }
            });

            if (session) {
                this.loadSettings();
                this.sendFiles();
                this.sendProgressData();
                new ApiClient(session).getModels().then(models => {
                    this.view?.webview.postMessage({ type: 'models-list', value: models });
                });
            }
        }).catch(err => {
            logError("Sidebar refresh failed to get session", err);
        });

        if (this.vcs) {
            this.vcs.checkForChanges()
                .catch(e => logError("Manual VCS poll failed", e))
                .finally(() => this.sendVcsState());
        } else {
            void this.sendVcsState();
        }
    }

    private async handleConnect(link: string) {
        if (link) {
            try {
                await this.sessionManager.setFromText(link);
                vscode.window.showInformationMessage('Connected.');
                this.refresh();
                await this.openTaskFile();
            } catch (e: any) {
                vscode.window.showErrorMessage(e.message);
            }
        }
    }

    public async openTaskFile() {
        const session = await this.sessionManager.get();
        if (!session) return;

        if (!vscode.workspace.workspaceFolders?.length) return;
        const root = vscode.workspace.workspaceFolders[0].uri;

        const dir = vscode.Uri.joinPath(root, '.idea', 'agent');
        try { await vscode.workspace.fs.createDirectory(dir); } catch { }

        try {
            logInfo(`Fetching complete task context for ${session.taskId} from backend...`);
            const api = new ApiClient(session);
            const contextResponse = await api.getTaskContext();

            if (contextResponse?.ok) {
                if (contextResponse.context?.descriptionMd) {
                     const taskMdUri = vscode.Uri.joinPath(dir, 'task.md');
                     const mdHeader = `# ${contextResponse.context.title || 'Task'}\n\n`;
                     await vscode.workspace.fs.writeFile(taskMdUri, Buffer.from(mdHeader + contextResponse.context.descriptionMd, 'utf8'));
                     logInfo('Saved task.md from backend context.');
                }
            }
        } catch (e) {
            logError('Failed to fetch/refresh task context from backend', e);
        }
    }

    private postLog(value: string, level: 'info' | 'warn' | 'error' = 'info') {
        this.view?.webview.postMessage({ type: 'log', value, level });
        if (level === 'error') logError(value);
        else logInfo(value);
    }
    
    private getTranslations() {
        const config = vscode.workspace.getConfiguration('seeCodes');
        let lang = config.get<string>('language') || 'auto';
        if (lang === 'auto') {
            lang = vscode.env.language;
        }
        return getTranslations(lang);
    }

    private async sendVcsState() {
        if (!this.view || !this.vcs) return;
        try {
            const state = await this.vcs.getHistoryState();
            this.view.webview.postMessage({ type: 'vcs:state', value: state });
        } catch (e) {
            logError('Failed to send VCS state', e);
        }
    }

    private async handleEstimateTokens(msg: any) {
        if (!vscode.workspace.workspaceFolders?.length) {
            this.view?.webview.postMessage({ type: 'token-estimate', value: null });
            return;
        }
        const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
        
        try {
            let filesToEstimate = Array.isArray(msg.includedFiles) ? msg.includedFiles : [];
            const mode = msg.mode || 'semi';

            if (mode === 'manual' && this.contextFolders.length > 0) {
                const ctxFiles = await scanContextFiles(this.contextFolders);
                const set = new Set(filesToEstimate);
                ctxFiles.forEach(f => set.add(f));
                filesToEstimate = Array.from(set);
            }

            const estimator = new TokenEstimator();
            const res = await estimator.estimate({
                rootPath,
                includedFiles: filesToEstimate,
                contextFolders: this.contextFolders,
                prompt: msg.prompt || '',
                template: msg.template || '',
                model: msg.model || 'strict light'
            });
            this.view?.webview.postMessage({ type: 'token-estimate', value: res });
        } catch (e) {
            logError('Token estimate failed', e);
            this.view?.webview.postMessage({ type: 'token-estimate', value: null, error: String(e) });
        }
    }

    private async sendFiles() {
        if (!vscode.workspace.workspaceFolders?.length) return;
        const root = vscode.workspace.workspaceFolders[0].uri.fsPath;

        try {
            const { files, gitIgnored } = await scanWorkspaceFiles(root);
            
            let allFiles = [...files];
            if (this.contextFolders.length > 0) {
                const ctxFiles = await scanContextFiles(this.contextFolders);
                allFiles = [...files, ...ctxFiles];
            }

            this.view?.webview.postMessage({
                type: 'files',
                value: {
                    files: allFiles,
                    meta: { gitIgnored }
                }
            });
        } catch (e) {
            logError('Scan files failed', e);
        }
    }

    private triggerIndexing(session: TaskSession) {
        if (!vscode.workspace.workspaceFolders?.length) return;
        const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
        const api = new ApiClient(session);
        this.indexer.runIndexing(session, api, this.contextFolders).catch(e => {
            logError('Indexing failed', e);
        });
    }
    
    private async runAnalyzer(
        session: TaskSession,
        api: ApiClient,
        userPrompt: string,
        rootUri: vscode.Uri,
        explainersContent: string,
        jiraContent: string
    ): Promise<string[]> {
        this.postLog('Analyzing task dependencies...');

        const analyzerPrompt = buildDependencyAnalyzerPrompt(userPrompt, jiraContent, explainersContent, 10, 50);

        const model = 'strict light';
        const init = await api.tasksInit({ model, files: ['list.md'] });
        if (!init.runId || !init.uploads || !init.uploads['list.md']) throw new Error('Analyzer task init failed');

        await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(analyzerPrompt, 'utf8'));
        await api.tasksStart({ runId: init.runId, model, userPrompt: "analyzing dependencies" });

        const statusDoc = await api.pollUntilDone({
            runId: init.runId,
            timeoutMs: 900_000,
            intervalMs: 2000,
        });

        if (statusDoc.status !== 'succeeded') {
            const err = statusDoc.error || 'Analyzer failed';
            this.postLog(`Analyzer skipped: Error: ${err}`, 'warn');
            return [];
        }

        const output = await api.tasksGetOutput(init.runId);

        try {
            const jsonMatch = output.match(/\[.*?\]/s);
            if (!jsonMatch) {
                this.postLog('Analyzer output invalid (no JSON array found)', 'warn');
                return [];
            }
            const files = JSON.parse(jsonMatch[0]);
            if (Array.isArray(files)) {
                this.postLog(`Analyzer identified ${files.length} relevant files.`);
                return files.map(String);
            }
        } catch (e) {
            this.postLog(`Analyzer output parse error: ${e}`, 'warn');
        }
        return [];
    }

    private async runTask(msg: any) {
        const session = await this.sessionManager.get();
        if (!session) {
            this.postLog(this.getTranslations().errorNotConnected, 'error');
            return;
        }

        if (!vscode.workspace.workspaceFolders?.length) {
            this.postLog(this.getTranslations().errorNoWorkspace, 'error');
            return;
        }

        const t = this.getTranslations();
        const rootUri = vscode.workspace.workspaceFolders[0].uri;
        const api = new ApiClient(session);

        const prompt = msg.prompt || '';
        const model = msg.model || 'strict light';
        const templateId = msg.template || 'diff';
        const mode = msg.mode || 'semi';
        let includedFiles = msg.includedFiles || [];

        try {
            if ((mode === 'automatic' || mode === 'semi') && includedFiles.length === 0) {
                try {
                    await this.indexer.ensureExplainers(rootUri.fsPath, session, api, this.contextFolders);
                } catch (e) {
                    this.postLog('Background indexing warning. Will proceed anyway.', 'warn');
                }

                let explainersContent = '';
                try {
                    const data = await fs.promises.readFile(path.join(rootUri.fsPath, EXPLAINERS_REL_PATH), 'utf8');
                    explainersContent = optimizeExplainersForAnalysis(data, 200000);
                } catch { }

                let jiraContent = '';
                try {
                    const ctxObj = await api.getTaskContext();
                    if (ctxObj && ctxObj.context) {
                         jiraContent = `# ${ctxObj.context.title}\n${ctxObj.context.descriptionMd}`;
                    }
                } catch { }

                const analyzed = await this.runAnalyzer(session, api, prompt, rootUri, explainersContent, jiraContent);
                
                if (mode === 'semi') {
                    if (analyzed.length > 0) {
                        this.view?.webview.postMessage({ type: 'analyzed-files', files: analyzed });
                    } else {
                        this.postLog('No files found by analyzer, please select manually.', 'warn');
                    }
                    return; 
                }
                
                includedFiles = analyzed;
            }

            await this.executeTask(session, api, rootUri, prompt, model, templateId, includedFiles, this.contextFolders, t, mode);
        } catch (e: any) {
            this.postLog(`Task failed: ${e.message}`, 'error');
        }
    }

    private async executeTask(
        session: TaskSession,
        api: ApiClient,
        rootUri: vscode.Uri,
        prompt: string,
        model: string,
        templateId: string,
        includedFiles: string[],
        contextFolders: ContextFolder[],
        t: any,
        mode: string
    ) {
        this.postLog(t.startingTask);
        
        let finalFiles = includedFiles;
        
        if (mode === 'manual' && contextFolders.length > 0) {
            const ctxFiles = await scanContextFiles(contextFolders);
            const set = new Set(finalFiles);
            ctxFiles.forEach(f => set.add(f));
            finalFiles = Array.from(set);
            logInfo(` Manual mode: Expanded context folders. Total files: ${finalFiles.length}`);
        } else {
            logInfo(` Auto/Semi mode: Using ${finalFiles.length} selected files.`);
        }

        const estimator = new TokenEstimator();
        while (finalFiles.length > 1) {
            const est = await estimator.estimate({
                rootPath: rootUri.fsPath,
                includedFiles: finalFiles,
                contextFolders,
                prompt,
                template: templateId,
                model
            });
            if (est.overLimit) {
                this.postLog(`Input too big (${est.totalTokens} > ${est.limitTokens}). Selecting 2x less files...`, 'warn');
                finalFiles = finalFiles.slice(0, Math.floor(finalFiles.length / 2));
            } else {
                break;
            }
        }

        logInfo(` Start. model=${model} template=${templateId} files=${finalFiles.length}`);

        const snapStart = Date.now();
        const snapshot = await captureFilesSnapshot(finalFiles, { contextFolders });
        const snapDur = Date.now() - snapStart;

        logInfo(` Snapshot captured in ${snapDur}ms.`);

        const tmpl = getTemplate(templateId);
        const listMd = tmpl.render({
            session,
            model,
            userPrompt: prompt,
            snapshot,
            contextFolders
        });

        try {
            const listingPath = vscode.Uri.joinPath(rootUri, '.idea/agent/listing.md');
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(rootUri, '.idea/agent'));
            await vscode.workspace.fs.writeFile(listingPath, Buffer.from(listMd, 'utf8'));
        } catch (e) {
            this.postLog(`Warning: Failed to save listing.md: ${e}`);
        }

        const init = await api.tasksInit({ model, files: ['list.md'] });
        if (!init.runId) throw new Error('Backend did not return runId');
        const runId = init.runId;

        if (init.uploads && init.uploads['list.md']) {
             await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(listMd, 'utf8'));
        }
        
        await api.tasksStart({ runId, model, userPrompt: prompt });

        TaskSnapshotStore.set({
            ...snapshot,
            taskId: String(runId),
            projectId: session.projectId
        } as TaskFilesSnapshot);

        this.postLog((t.taskStarted || 'Run started: {id}').replace('{id}', String(runId)));

        let lastPhase = '';
        const statusDoc = await api.pollUntilDone({
            runId,
            timeoutMs: 20 * 60_000,
            intervalMs: 3000,
            onTick: (sdoc) => {
                const st = String(sdoc?.status || '').toLowerCase();
                const phase =
                    st === 'queued' ? 'queued' :
                        (st === 'in_process' || st === 'processing_remote') ? 'running' :
                            st === 'succeeded' ? 'succeeded' :
                                st === 'failed' ? 'failed' : st || 'unknown';

                if (phase !== lastPhase) {
                    lastPhase = phase;
                    if (phase === 'queued') this.postLog(t.taskQueued);
                    else if (phase === 'running') this.postLog(t.taskRunning);
                }
            }
        });

        const finalStatus = String(statusDoc?.status || '').toLowerCase();
        if (finalStatus !== 'succeeded') {
            const err = statusDoc?.error ? String(statusDoc.error) : 'unknown';
            this.postLog((t.taskFailed || 'Task FAILED: {error}').replace('{error}', err), 'error');
            try {
                const logs = await api.tasksGetLogs(runId);
                if (logs?.trim()) {
                    this.postLog('--- logs/run.log ---');
                    for (const line of logs.split('\n').slice(-200)) {
                        if (line.trim()) this.postLog(line);
                    }
                }
            } catch { }
            throw new Error(err);
        }

        this.postLog(t.taskSucceeded);

        const outputRaw = await api.tasksGetOutput(runId);

        try {
            const outPath = vscode.Uri.joinPath(rootUri, '.idea/agent/out.md');
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(rootUri, '.idea/agent'));
            await vscode.workspace.fs.writeFile(outPath, Buffer.from(outputRaw, 'utf8'));
        } catch (e) {
            this.postLog(`Warning: Failed to save out.md: ${e}`);
        }

        const files = this.parseLlmOutput(outputRaw);
        if (files.has('explainer.md')) {
            const explainer = files.get('explainer.md') || '';
            try {
                const expPath = vscode.Uri.joinPath(rootUri, '.idea/agent/last-explainer.md');
                await vscode.workspace.fs.writeFile(expPath, Buffer.from(explainer, 'utf8'));
            } catch { }
        }

        if (templateId === 'review') {
            try {
                const reviewPath = vscode.Uri.joinPath(rootUri, '.idea/agent/review.md');
                await vscode.workspace.fs.writeFile(reviewPath, Buffer.from(outputRaw, 'utf8'));
                const doc = await vscode.workspace.openTextDocument(reviewPath);
                await vscode.window.showTextDocument(doc, { preview: false });
                this.postLog('Opened review in editor.');
            } catch (e) {
                this.postLog(`Error opening review file: ${e}`, 'error');
            }
        } else {
            try {
                const diffText = await this.generateDiffFromLlmOutput(outputRaw, String(runId));
                if (this.vcs) {
                    try {
                        await this.vcs.recordProposal(diffText, `AI proposal for ${session.taskId}`);
                    } catch (e) {
                        logError("Failed to record VCS proposal", e);
                    }
                }
                this.view?.webview.postMessage({
                    type: 'diff-result',
                    value: {
                        diffText,
                        taskId: String(runId),
                        prompt
                    }
                });
            } catch (e: any) {
                this.postLog(`Error generating diff: ${e.message}`, 'error');
            }
        }
    }

    private parseLlmOutput(text: string): Map<string, string> {
        const files = new Map<string, string>();
        const regex = /###\s+File:\s*`?(.+?)`?\s*\n\s*```(?:.*?\n)?([\s\S]*?)\n```/g;
        let match;
        while ((match = regex.exec(text)) !== null) {
            files.set(match[1].trim(), match[2]);
        }
        return files;
    }

    private async generateDiffFromLlmOutput(llmOutput: string, taskId: string): Promise<string> {
        const newFiles = this.parseLlmOutput(llmOutput);
        const snapshot = TaskSnapshotStore.get(taskId);
        
        const unifiedLines: string[] = [];

        for (const [relPath, newContent] of newFiles.entries()) {
            if (relPath.toLowerCase() === 'explainer.md') continue;

            let oldContent = '';
            let snapEntry = null;
            if (snapshot) {
                snapEntry = snapshot.files[relPath];
                if (snapEntry && !snapEntry.isBinary) {
                    oldContent = snapEntry.text || '';
                }
            }
            
            if (oldContent === newContent) continue;
            
            if (snapEntry && snapEntry.isBinary) continue;

            const hunks = makeFullFileUnifiedHunks(oldContent, newContent, { chunkLines: 200 });
            if (hunks.length === 0) continue;

            unifiedLines.push(`diff --git a/${relPath} b/${relPath}`);

            if (!snapEntry) {
                unifiedLines.push(`new file mode 100644`);
                unifiedLines.push(`--- /dev/null`);
                unifiedLines.push(`+++ b/${relPath}`);
            } else {
                unifiedLines.push(`--- a/${relPath}`);
                unifiedLines.push(`+++ b/${relPath}`);
            }

            for (const h of hunks) {
                unifiedLines.push(h.header);
                unifiedLines.push(...h.lines);
            }
        }
        return unifiedLines.join('\n') + '\n';
    }

    private async addContextFolder() {
        const uris = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            title: 'Select Context Folder'
        });
        if (!uris || uris.length === 0) return;

        const uri = uris[0];
        const pathStr = uri.fsPath;

        const desc = await vscode.window.showInputBox({
            title: 'Folder Description',
            prompt: 'Short description for the AI',
            placeHolder: 'Reference code'
        });

        this.contextFolders.push({ path: pathStr, description: desc || 'External Context' });
        this.view?.webview.postMessage({ type: 'context-folders', value: this.contextFolders });

        await this.saveSettings();
        await this.sendFiles();

        const session = await this.sessionManager.get();
        if (session) this.triggerIndexing(session);
    }

    private async removeContextFolder(index: number) {
        if (index >= 0 && index < this.contextFolders.length) {
            this.contextFolders.splice(index, 1);
            this.view?.webview.postMessage({ type: 'context-folders', value: this.contextFolders });

            await this.saveSettings();
            await this.sendFiles();

            const session = await this.sessionManager.get();
            if (session) this.triggerIndexing(session);
        }
    }

    private async loadSettings() {
        try {
            if (!vscode.workspace.workspaceFolders?.length) return;
            const root = vscode.workspace.workspaceFolders[0].uri;
            const uri = vscode.Uri.joinPath(root, SETTINGS_FILE);

            const bytes = await vscode.workspace.fs.readFile(uri);
            const str = Buffer.from(bytes).toString('utf8');
            const settings = JSON.parse(str) as ProjectSettings;

            if (settings.contextFolders) {
                this.contextFolders = settings.contextFolders;
            }

            this.view?.webview.postMessage({ type: 'settings', value: settings });
        } catch { }
    }

    private async saveSettingsFromMsg(msg: any) {
        if (msg.settings || msg.model) {
            const settings: ProjectSettings = {
                model: msg.settings?.model || msg.model,
                template: msg.settings?.template || msg.template,
                contextFolders: this.contextFolders
            };
            await this.saveSettings(settings);
        }
    }

    private async saveSettings(current?: ProjectSettings) {
        try {
            if (!vscode.workspace.workspaceFolders?.length) return;
            const root = vscode.workspace.workspaceFolders[0].uri;
            const uri = vscode.Uri.joinPath(root, SETTINGS_FILE);

            let toSave: ProjectSettings = current || {};
            if (!current) {
                try {
                    const bytes = await vscode.workspace.fs.readFile(uri);
                    toSave = JSON.parse(Buffer.from(bytes).toString('utf8'));
                } catch { }

                toSave.contextFolders = this.contextFolders;
            }

            const data = Buffer.from(JSON.stringify(toSave, null, 2), 'utf8');

            const dirUri = vscode.Uri.joinPath(root, '.idea', 'agent');
            try {
                await vscode.workspace.fs.createDirectory(dirUri);
            } catch { }

            await vscode.workspace.fs.writeFile(uri, data);
        } catch (e) {
            logError('Failed to save settings', e);
        }
    }
}
