import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ApiClient } from '../../api';
import { TaskSession } from '../../session';
import { logError, logInfo } from '../../log';
import { captureFilesSnapshot } from '../../taskSnapshot';
import { getTemplate } from '../../templates/registry';
import { scanContextFiles } from '../../fileScanner';
import { VcsController } from '../../vcs/controller';
import { convertUnifiedDiffToTai } from '../implementation-utils';
import { TokenEstimator } from '../../tokenEstimator';
import { ProjectIndexer, optimizeExplainersForAnalysis } from '../../indexer';
import { makeFullFileUnifiedHunks } from '../../diff/compare';
import { buildDependencyAnalyzerPrompt } from '../../prompts/base';
import { TaskSidebarProvider } from '../../providers/SidebarProvider';

export class ImplementationController {
    private indexer: ProjectIndexer;

    constructor(private readonly context: vscode.ExtensionContext) {
        this.indexer = new ProjectIndexer(context);
    }

    private log(msg: string) {
        logInfo(msg);
        TaskSidebarProvider.log(msg, 'info');
    }

    private logErr(msg: string, err?: any) {
        logError(msg, err);
        TaskSidebarProvider.log(`${msg}: ${err?.message || err}`, 'error');
    }

    private async saveDebugFile(rootUri: vscode.Uri, filename: string, content: string) {
        try {
            const uri = vscode.Uri.joinPath(rootUri, '.idea', 'agent', filename);
            await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(uri.fsPath)));
            await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
        } catch (e) {
            console.error(`Failed to save debug file ${filename}`, e);
        }
    }

    public async runImplementation(
        session: TaskSession,
        prompt: string,
        settings: any,
        postMessage: (msg: any) => void,
        rootUri: vscode.Uri,
        requestId: string,
        signal?: AbortSignal
    ) {
        try {
            this.log(`Starting implementation task: ${prompt}`);
            const api = new ApiClient(session);
            const model = settings.model || 'strict';

            if (signal?.aborted) throw new Error("Cancelled");

            let files = settings.includedFiles || [];
            const contextFolders = settings.contextFolders || [];

            if (settings.contextMode === 'manual' && contextFolders.length > 0) {
                const ctxFiles = await scanContextFiles(contextFolders);
                const set = new Set(files);
                ctxFiles.forEach((f: string) => set.add(f));
                files = Array.from(set);
            }

            const estimator = new TokenEstimator();
            while (files.length > 1) {
                const est = await estimator.estimate({
                    rootPath: rootUri.fsPath,
                    includedFiles: files,
                    contextFolders,
                    prompt,
                    template: 'diff',
                    model
                });
                if (est.overLimit) {
                    this.log(`Input too big (${est.totalTokens} > ${est.limitTokens}). Selecting 2x less files...`);
                    files = files.slice(0, Math.floor(files.length / 2));
                } else {
                    break;
                }
            }

            const snapshot = await captureFilesSnapshot(files, { contextFolders });

            const template = getTemplate('diff');
            const listMd = template.render({
                session,
                model,
                userPrompt: prompt,
                snapshot,
                contextFolders
            });

            await this.saveDebugFile(rootUri, 'listing.md', listMd);

            const init = await api.tasksInit({ model, files: ['list.md'] });
            if (!init.runId) throw new Error('Failed to init task');

            if (init.uploads && init.uploads['list.md']) {
                await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(listMd, 'utf8'));
            }

            await api.tasksStart({ runId: init.runId, model, userPrompt: prompt });

            const statusDoc = await api.pollUntilDone({
                runId: init.runId,
                timeoutMs: 600_000,
                intervalMs: 2000,
                signal
            });

            if (statusDoc.status !== 'succeeded') {
                throw new Error(`Task failed: ${statusDoc.error}`);
            }

            const output = await api.tasksGetOutput(init.runId);

            await this.saveDebugFile(rootUri, 'out.md', output);

            let explainer = "";
            let diffText = "";
            
            const firstMatch = /###\s+File:\s*[`'"]?([^`'"\n]+)[`'"]?\s*\n/.exec(output);

            if (firstMatch) {
                explainer = output.substring(0, firstMatch.index).trim();
                diffText = await this.generateDiffFromOutput(output, snapshot, rootUri);
            } else {
                explainer = output;
            }

            const diffs = convertUnifiedDiffToTai(diffText);

            const vcsState = await VcsController.instance?.getHistoryState();
            const snapshotId = vcsState?.head.commit || vcsState?.head.value;

            this.log('Implementation task completed successfully');

            postMessage({
                type: 'tai:implementationResult',
                requestId,
                diffs,
                explainer,
                diffText,
                snapshotId
            });

        } catch (e: any) {
            if (e.message === "Cancelled") {
                this.log('Implementation task cancelled by user');
            } else {
                this.logErr('Implementation task failed', e);
            }
            postMessage({ type: 'tai:implementationResult', requestId, error: e.message });
        }
    }

    public async analyze(
        session: TaskSession,
        prompt: string,
        contextFolders: any[],
        postMessage: (msg: any) => void,
        rootUri: vscode.Uri,
        requestId: string,
        docTitle: string,
        docDescription: string,
        signal?: AbortSignal
    ) {
        try {
            const api = new ApiClient(session);
            const rootPath = rootUri.fsPath;

            if (signal?.aborted) throw new Error("Cancelled");

            try {
                await this.indexer.ensureExplainers(rootPath, session, api, contextFolders);
            } catch (e) {
                this.logErr('Ensure explainers failed', e);
            }

            if (signal?.aborted) throw new Error("Cancelled");

            let explainersContent = '';
            try {
                const explainersPath = path.join(rootPath, '.idea/agent/explainers.json');
                const data = await fs.promises.readFile(explainersPath, 'utf8');
                explainersContent = optimizeExplainersForAnalysis(data, 200000);
            } catch { }

            const jiraContent = `# ${docTitle}\n${docDescription}`;

            const analyzerPrompt = buildDependencyAnalyzerPrompt(prompt, jiraContent, explainersContent, 5, 50);

            const model = 'strict';
            const init = await api.tasksInit({ model, files: ['list.md'] });
            if (!init.runId) throw new Error('Init failed');

            if (init.uploads && init.uploads['list.md']) {
                await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(analyzerPrompt, 'utf8'));
            }

            await api.tasksStart({ runId: init.runId, model, userPrompt: "analyzing dependencies" });

            const statusDoc = await api.pollUntilDone({
                runId: init.runId,
                timeoutMs: 300_000,
                intervalMs: 2000,
                signal
            });

            if (statusDoc.status !== 'succeeded') throw new Error(statusDoc.error || 'Task failed');

            const output = await api.tasksGetOutput(init.runId);
            const files = this.parseJsonFiles(output);

            postMessage({ type: 'tai:analyze', requestId, result: files });

        } catch (e: any) {
            if (e.message === "Cancelled") {
                this.log('Analysis cancelled');
            } else {
                this.logErr('Analysis failed', e);
            }
            postMessage({ type: 'tai:analyze', requestId, error: e.message });
        }
    }

    public async estimateTokens(
        prompt: string,
        model: string,
        files: string[],
        contextFolders: any[],
        postMessage: (msg: any) => void,
        rootPath: string,
        requestId: string
    ) {
        try {
            const filesToEstimate = Array.isArray(files) ? files : [];
            
            const estimator = new TokenEstimator();
            const res = await estimator.estimate({
                rootPath,
                includedFiles: filesToEstimate,
                contextFolders: contextFolders || [],
                prompt: prompt || '',
                model: model || 'strict light'
            });

            postMessage({
                type: 'tai:estimateTokens',
                requestId,
                result: {
                    tokens: res.totalTokens,
                    maxTokens: res.limitTokens,
                    cost: 0
                }
            });
        } catch (e) {
            this.logErr('Estimator failed', e);
            postMessage({ type: 'tai:estimateTokens', requestId, error: String(e) });
        }
    }

    private async generateDiffFromOutput(output: string, snapshot: any, rootUri: vscode.Uri): Promise<string> {
        const files = this.parseLlmOutput(output);
        const unifiedLines: string[] = [];

        for (const [relPath, newContent] of files.entries()) {
            if (relPath.toLowerCase() === 'explainer.md') continue;

            let oldContent = '';
            const snapEntry = snapshot.files?.[relPath];

            if (snapEntry && !snapEntry.isBinary) {
                oldContent = snapEntry.text || '';
            } else {
                try {
                    const uri = vscode.Uri.joinPath(rootUri, relPath);
                    const bytes = await vscode.workspace.fs.readFile(uri);
                    oldContent = Buffer.from(bytes).toString('utf8');
                } catch {
                    oldContent = '';
                }
            }

            if (oldContent === newContent) continue;

            const hunks = makeFullFileUnifiedHunks(oldContent, newContent, { chunkLines: 1000 });
            if (hunks.length === 0) continue;

            unifiedLines.push(`diff --git a/${relPath} b/${relPath}`);
            if (!oldContent) {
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

        return unifiedLines.join('\n');
    }
    
    private parseLlmOutput(text: string): Map<string, string> {
        const files = new Map<string, string>();
        
        const normalized = text.replace(/\r\n/g, '\n');
        
        const regex = /###\s+File:\s*[`'"]?([^`'"\n]+)[`'"]?\s*(?:\r\n|\n)\s*(`{3,4})(?:[^\n]*)?(?:\r\n|\n)([\s\S]*?)(?:\r\n|\n)\s*\2/gi;
        
        let match;
        let count = 0;
        
        while ((match = regex.exec(normalized)) !== null) {
            const filename = match[1].trim();
            const content = match[3];
            files.set(filename, content);
            count++;
        }
        
        if (files.size === 0) {
            const simpleRegex = /###\s+File:\s*`?(.+?)`?\s*\n\s*```(?:.*?\n)?([\s\S]*?)\n```/g;
            let simpleMatch;
            while ((simpleMatch = simpleRegex.exec(normalized)) !== null) {
                files.set(simpleMatch[1].trim(), simpleMatch[2]);
            }
        }
        
        return files;
    }

    private parseJsonFiles(output: string): string[] {
        try {
            const match = output.match(/\[.*?\]/s);
            if (match) {
                const parsed = JSON.parse(match[0]);
                if (Array.isArray(parsed)) return parsed.map(String);
            }
        } catch { }
        return [];
    }
}
