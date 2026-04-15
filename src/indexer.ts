import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { constants as fsConstants } from 'fs';
import * as crypto from 'crypto';
import { ApiClient } from './api';
import type { ProjectIndexExplainerEntry, ProjectIndexQueryMatch } from './api';
import { TaskSession } from './session';
import { scanWorkspaceFiles, scanContextFiles } from './fileScanner';
import { logInfo, logError, outputChannel } from './log';
import { ContextFolder } from './templates/types';
import { INDEXING_PROMPT } from './prompts/base';
import { TokenEstimator } from './tokenEstimator';
import { VcsController } from './vcs/controller';

export const EXPLAINERS_REL_PATH = '.idea/agent/explainers.json';
const BATCH_SIZE = 30;
const MAX_RETRIES = 2;
const REMOTE_QUERY_BATCH_SIZE = 200;
const REMOTE_UPSERT_BATCH_SIZE = 100;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

type ExplainerEntry = {
    hash: string;
    updatedAt: number;
    short: string;
    detailed: string;
    important_symbols: string[];
    dependencies?: string[];
    exports?: string[];
};

type ExplainersStore = Record<string, ExplainerEntry>;
type FileHashRecord = {
    path: string;
    hash: string;
};

export class ProjectIndexer {
    private indexingPromise: Promise<void> | null = null;

    constructor(private readonly context: vscode.ExtensionContext) {}

    private normalizePathKey(filePath: string): string {
        return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    }

    private computeSha256Hex(content: Buffer | string): string {
        return crypto.createHash('sha256').update(content).digest('hex');
    }

    private sanitizeStringList(values: unknown, limit = 200): string[] {
        if (!Array.isArray(values)) return [];

        const out: string[] = [];
        const seen = new Set<string>();
        for (const value of values) {
            const text = String(value || '').trim();
            if (!text || seen.has(text)) continue;
            seen.add(text);
            out.push(text);
            if (out.length >= limit) break;
        }
        return out;
    }

    private isValidExplainerPayload(obj: any): boolean {
        if (!obj || typeof obj !== 'object') return false;
        if (typeof obj.short !== 'string') return false;
        if (typeof obj.detailed !== 'string') return false;
        if (!Array.isArray(obj.important_symbols)) return false;
        if (obj.dependencies && !Array.isArray(obj.dependencies)) return false;
        if (obj.exports && !Array.isArray(obj.exports)) return false;
        return true;
    }

    private isStoredExplainer(obj: any): obj is ExplainerEntry {
        return this.isValidExplainerPayload(obj) && SHA256_HEX_RE.test(String(obj.hash || ''));
    }

    private toStoredExplainer(
        raw: ProjectIndexExplainerEntry | ExplainerEntry | any,
        hashOverride?: string,
        updatedAt?: number
    ): ExplainerEntry {
        const nextUpdatedAt = Number(updatedAt ?? raw?.updatedAt ?? Date.now());
        return {
            hash: String(hashOverride || raw?.hash || '').trim().toLowerCase(),
            updatedAt: Number.isFinite(nextUpdatedAt) ? nextUpdatedAt : Date.now(),
            short: String(raw?.short || '').trim(),
            detailed: String(raw?.detailed || '').trim(),
            important_symbols: this.sanitizeStringList(raw?.important_symbols, 200),
            dependencies: this.sanitizeStringList(raw?.dependencies, 200),
            exports: this.sanitizeStringList(raw?.exports, 200)
        };
    }

    private async loadStore(explainersPath: string): Promise<ExplainersStore> {
        try {
            if (!(await this.fileExists(explainersPath))) {
                return {};
            }

            const data = await fs.readFile(explainersPath, 'utf8');
            const parsed = JSON.parse(data);
            const normalized: ExplainersStore = {};
            let dropped = 0;

            if (parsed && typeof parsed === 'object') {
                for (const [rawPath, rawEntry] of Object.entries(parsed as Record<string, any>)) {
                    const pathKey = this.normalizePathKey(rawPath);
                    if (!pathKey || !this.isStoredExplainer(rawEntry)) {
                        dropped += 1;
                        continue;
                    }

                    normalized[pathKey] = this.toStoredExplainer(
                        rawEntry,
                        String(rawEntry.hash || ''),
                        Number(rawEntry.updatedAt || Date.now())
                    );
                }
            }

            if (dropped > 0) {
                logInfo(`Discarded ${dropped} stale or invalid explainer entries while loading ${EXPLAINERS_REL_PATH}.`);
            }

            return normalized;
        } catch (e) {
            logError('Failed to load existing explainers.json', e);
            return {};
        }
    }

    private buildCandidatePaths(
        store: ExplainersStore,
        workspaceFiles: string[],
        changedWorkspaceFiles: string[],
        contextFiles: string[]
    ): string[] {
        const currentFiles = Array.from(new Set(
            [...workspaceFiles, ...contextFiles]
                .map((filePath) => this.normalizePathKey(filePath))
                .filter((filePath): filePath is string => Boolean(filePath))
        ));

        const candidateSet = new Set<string>();
        if (Object.keys(store).length === 0) {
            currentFiles.forEach((filePath) => candidateSet.add(filePath));
            return Array.from(candidateSet).sort();
        }

        for (const filePath of changedWorkspaceFiles) {
            const key = this.normalizePathKey(filePath);
            if (key) candidateSet.add(key);
        }

        for (const filePath of contextFiles) {
            const key = this.normalizePathKey(filePath);
            if (key) candidateSet.add(key);
        }

        for (const filePath of currentFiles) {
            if (!store[filePath]) {
                candidateSet.add(filePath);
            }
        }

        return Array.from(candidateSet).sort();
    }

    private async buildHashRecords(
        paths: string[],
        root: string,
        contextFolders: ContextFolder[]
    ): Promise<{ records: FileHashRecord[]; missingPaths: string[] }> {
        const uniquePaths = Array.from(new Set(
            paths
                .map((filePath) => this.normalizePathKey(filePath))
                .filter((filePath): filePath is string => Boolean(filePath))
        ));

        const records: FileHashRecord[] = [];
        const missingPaths: string[] = [];

        for (const filePath of uniquePaths) {
            const absPath = this.resolveRealPath(filePath, root, contextFolders);
            if (!absPath) {
                missingPaths.push(filePath);
                continue;
            }

            try {
                const content = await fs.readFile(absPath);
                records.push({
                    path: filePath,
                    hash: this.computeSha256Hex(content)
                });
            } catch {
                missingPaths.push(filePath);
            }
        }

        return { records, missingPaths };
    }

    private async queryRemoteMatches(
        projectId: string,
        api: ApiClient,
        records: FileHashRecord[]
    ): Promise<Record<string, ProjectIndexQueryMatch>> {
        const matches: Record<string, ProjectIndexQueryMatch> = {};
        if (!projectId || records.length === 0) return matches;

        for (let i = 0; i < records.length; i += REMOTE_QUERY_BATCH_SIZE) {
            const chunk = records.slice(i, i + REMOTE_QUERY_BATCH_SIZE);
            try {
                const response = await api.queryProjectIndexes(
                    projectId,
                    chunk.map(({ path, hash }) => ({ path, hash }))
                );
                Object.assign(matches, response.matches || {});
            } catch (e) {
                logError(`Failed to query remote project indexes for batch ${Math.floor(i / REMOTE_QUERY_BATCH_SIZE) + 1}`, e);
                return matches;
            }
        }

        return matches;
    }

    private planIndexWork(
        store: ExplainersStore,
        records: FileHashRecord[],
        remoteMatches: Record<string, ProjectIndexQueryMatch>
    ): { toIndex: string[]; reusedEntries: ExplainersStore; remoteUpserts: ExplainersStore } {
        const toIndex: string[] = [];
        const reusedEntries: ExplainersStore = {};
        const remoteUpserts: ExplainersStore = {};

        for (const record of records) {
            const localEntry = store[record.path];
            const remoteMatch = remoteMatches[record.path];
            const remoteEntry = remoteMatch?.entry || null;

            const remoteSamePathHash =
                Boolean(remoteMatch?.pathMatched) &&
                Boolean(remoteEntry) &&
                SHA256_HEX_RE.test(String(remoteEntry?.hash || '')) &&
                String(remoteEntry?.hash || '').toLowerCase() === record.hash;

            if (localEntry && this.isStoredExplainer(localEntry) && localEntry.hash === record.hash) {
                const reused = this.toStoredExplainer(localEntry, record.hash);
                reusedEntries[record.path] = reused;
                if (!remoteSamePathHash) {
                    remoteUpserts[record.path] = reused;
                }
                continue;
            }

            if (
                remoteEntry &&
                this.isValidExplainerPayload(remoteEntry) &&
                SHA256_HEX_RE.test(String(remoteEntry.hash || '')) &&
                String(remoteEntry.hash || '').toLowerCase() === record.hash
            ) {
                const reused = this.toStoredExplainer(remoteEntry, record.hash);
                reusedEntries[record.path] = reused;
                remoteUpserts[record.path] = reused;
                continue;
            }

            toIndex.push(record.path);
        }

        return { toIndex, reusedEntries, remoteUpserts };
    }

    private async syncRemoteProjectIndexes(
        api: ApiClient,
        projectId: string,
        entries: ExplainersStore,
        deletePaths: string[]
    ): Promise<void> {
        if (!projectId) return;

        const normalizedEntries: ExplainersStore = {};
        for (const [rawPath, rawEntry] of Object.entries(entries || {})) {
            const pathKey = this.normalizePathKey(rawPath);
            if (!pathKey || !this.isStoredExplainer(rawEntry)) continue;
            normalizedEntries[pathKey] = this.toStoredExplainer(rawEntry, rawEntry.hash);
        }

        const deleteQueue = Array.from(new Set(
            (deletePaths || [])
                .map((filePath) => this.normalizePathKey(filePath))
                .filter((filePath): filePath is string => Boolean(filePath))
        ));

        const entryPairs = Object.entries(normalizedEntries);
        for (let i = 0; i < entryPairs.length; i += REMOTE_UPSERT_BATCH_SIZE) {
            const chunkEntries = Object.fromEntries(entryPairs.slice(i, i + REMOTE_UPSERT_BATCH_SIZE));
            try {
                await api.upsertProjectIndexes(projectId, chunkEntries, []);
            } catch (e) {
                logError(`Failed to sync remote project indexes for batch ${Math.floor(i / REMOTE_UPSERT_BATCH_SIZE) + 1}`, e);
                break;
            }
        }

        for (let i = 0; i < deleteQueue.length; i += REMOTE_UPSERT_BATCH_SIZE) {
            try {
                await api.upsertProjectIndexes(
                    projectId,
                    {},
                    deleteQueue.slice(i, i + REMOTE_UPSERT_BATCH_SIZE)
                );
            } catch (e) {
                logError(`Failed to prune remote project indexes for batch ${Math.floor(i / REMOTE_UPSERT_BATCH_SIZE) + 1}`, e);
                break;
            }
        }
    }

    public async ensureExplainers(root: string, session: TaskSession, api: ApiClient, contextFolders: ContextFolder[] = []): Promise<boolean> {
        const explainersPath = path.join(root, EXPLAINERS_REL_PATH);
        
        const exists = await this.fileExists(explainersPath);
        if (exists) {
            if (!this.indexingPromise) {
                logInfo('explainers.json exists. Triggering background freshness check...');
                this.runIndexing(session, api, contextFolders).catch(err => {
                    logError('Background indexing failed', err);
                });
            }
            return true;
        }

        logInfo('explainers.json missing. Generating (this may take a while)...');
        
        try {
            await this.runIndexing(session, api, contextFolders);
        } catch (e) {
            logError('Blocking indexing failed', e);
            throw e;
        }
        await this.runIndexing(session, api, contextFolders);
        return await this.fileExists(explainersPath);
    }

    public runIndexing(session: TaskSession, api: ApiClient, contextFolders: ContextFolder[] = []): Promise<void> {
        const inFlight = this.indexingPromise;
        if (inFlight) {
            logInfo('Indexing already in progress, joining existing job.');
            return inFlight;
        }

        const run = this._doIndexing(session, api, contextFolders).then(
            () => {
                this.indexingPromise = null;
            },
            (err) => {
                this.indexingPromise = null;
                throw err;
            }
        );

        this.indexingPromise = run;
        return run;
    }

    public async indexSpecificFiles(files: string[], session: TaskSession, api: ApiClient, contextFolders: ContextFolder[] = []): Promise<void> {
        if (!vscode.workspace.workspaceFolders?.length) return;
        const root = vscode.workspace.workspaceFolders[0].uri.fsPath;

        const explainersPath = path.join(root, EXPLAINERS_REL_PATH);
        let store = await this.loadStore(explainersPath);

        const normalizedFiles = Array.from(new Set(
            files
                .map((filePath) => this.normalizePathKey(filePath))
                .filter((filePath): filePath is string => Boolean(filePath))
        ));

        const { records, missingPaths } = await this.buildHashRecords(normalizedFiles, root, contextFolders);
        const deletePaths = missingPaths.filter((filePath) => Boolean(store[filePath]));
        for (const filePath of deletePaths) {
            delete store[filePath];
        }

        const remoteMatches = await this.queryRemoteMatches(session.projectId, api, records);
        const { toIndex, reusedEntries, remoteUpserts } = this.planIndexWork(store, records, remoteMatches);
        Object.assign(store, reusedEntries);

        if (Object.keys(reusedEntries).length > 0 || deletePaths.length > 0) {
            await this.saveStore(explainersPath, store);
        }
        await this.syncRemoteProjectIndexes(api, session.projectId, remoteUpserts, deletePaths);

        if (toIndex.length === 0) {
            logInfo('Specific files are already up to date in local and remote explainers.');
            return;
        }

        logInfo(`Indexing ${toIndex.length} specific files...`);
        const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        statusBar.text = "$(sync~spin) SeeCodes Indexing specific files...";
        statusBar.show();

        const modelId = 'strict light';
        try {
            let processedCount = 0;
            let i = 0;
            while (i < toIndex.length) {
                let batch = toIndex.slice(i, i + BATCH_SIZE);
                
                const estimator = new TokenEstimator();
                while (batch.length > 1) {
                    const est = await estimator.estimate({
                        rootPath: root,
                        includedFiles: batch,
                        contextFolders,
                        prompt: INDEXING_PROMPT,
                        model: modelId
                    });
                    if (est.overLimit) {
                        batch = batch.slice(0, Math.floor(batch.length / 2));
                    } else {
                        break;
                    }
                }
                
                const percent = Math.round((processedCount / toIndex.length) * 100);
                statusBar.text = `$(sync~spin) SeeCodes Indexing ${percent}% (${processedCount}/${toIndex.length})...`;
                
                await this.processBatch(batch, root, api, modelId, session.projectId, store, explainersPath, contextFolders);
                
                processedCount += batch.length;
                i += batch.length;
            }
            logInfo('Specific files indexing complete.');
        } finally {
            statusBar.dispose();
        }
    }

    private async _doIndexing(session: TaskSession, api: ApiClient, contextFolders: ContextFolder[] = []): Promise<void> {
        if (!vscode.workspace.workspaceFolders?.length) return;
        const root = vscode.workspace.workspaceFolders[0].uri.fsPath;

        const models = await api.getModels();
        let modelId = 'strict';
        if (models.some((m) => m.id === 'strict light')) {
            modelId = 'strict light';
        } else if (models.some((m) => m.id === 'strict')) {
            modelId = 'strict';
        } else if (models.length > 0) {
            modelId = models[0].id || 'strict';
        }

        const explainersPath = path.join(root, EXPLAINERS_REL_PATH);
        let store: ExplainersStore = await this.loadStore(explainersPath);

        const { files: workspaceFiles } = await scanWorkspaceFiles(root);
        const ctxFiles = await scanContextFiles(contextFolders);

        let changedWorkspaceFiles: string[] = workspaceFiles;
        if (VcsController.instance) {
            changedWorkspaceFiles = await VcsController.instance.getAllChangedFiles();
        }

        const currentFiles = Array.from(new Set(
            [...workspaceFiles, ...ctxFiles]
                .map((filePath) => this.normalizePathKey(filePath))
                .filter((filePath): filePath is string => Boolean(filePath))
        )).sort();
        const currentSet = new Set(currentFiles);
        const prunedKeys = Object.keys(store).filter(k => !currentSet.has(k));
        for (const k of prunedKeys) {
            delete store[k];
        }

        const candidatePaths = this.buildCandidatePaths(
            store,
            workspaceFiles,
            changedWorkspaceFiles,
            ctxFiles
        );

        if (candidatePaths.length === 0) {
            if (!(await this.fileExists(explainersPath))) {
                await this.saveStore(explainersPath, store);
            }
            if (prunedKeys.length > 0) {
                await this.syncRemoteProjectIndexes(api, session.projectId, {}, prunedKeys);
            }
            logInfo('Indexing up to date.');
            return;
        }

        const { records } = await this.buildHashRecords(candidatePaths, root, contextFolders);
        const remoteMatches = await this.queryRemoteMatches(session.projectId, api, records);
        const { toIndex, reusedEntries, remoteUpserts } = this.planIndexWork(store, records, remoteMatches);
        Object.assign(store, reusedEntries);

        if (Object.keys(reusedEntries).length > 0 || prunedKeys.length > 0 || !(await this.fileExists(explainersPath))) {
            await this.saveStore(explainersPath, store);
        }
        await this.syncRemoteProjectIndexes(api, session.projectId, remoteUpserts, prunedKeys);

        if (toIndex.length === 0) {
            logInfo('Indexing up to date.');
            return;
        }

        logInfo(`Found ${toIndex.length} files to index (${prunedKeys.length} pruned, ${Object.keys(reusedEntries).length} reused by SHA-256).`);

        const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        statusBar.text = "$(sync~spin) SeeCodes Indexing...";
        statusBar.show();

        outputChannel.appendLine(`Starting indexing for ${toIndex.length} files...`);

        try {
            let processedCount = 0;
            let i = 0;
            while (i < toIndex.length) {
                let batch = toIndex.slice(i, i + BATCH_SIZE);
                
                const estimator = new TokenEstimator();
                while (batch.length > 1) {
                    const est = await estimator.estimate({
                        rootPath: root,
                        includedFiles: batch,
                        contextFolders,
                        prompt: INDEXING_PROMPT,
                        model: modelId
                    });
                    if (est.overLimit) {
                        logInfo(`Batch too large (${est.totalTokens} > ${est.limitTokens}). Reducing from ${batch.length} to ${Math.floor(batch.length / 2)} files.`);
                        batch = batch.slice(0, Math.floor(batch.length / 2));
                    } else {
                        break;
                    }
                }
                
                const percent = Math.round((processedCount / toIndex.length) * 100);
                statusBar.text = `$(sync~spin) SeeCodes Indexing ${percent}% (${processedCount}/${toIndex.length})...`;
                
                logInfo(`Indexing batch of ${batch.length} files`);

                await this.processBatch(batch, root, api, modelId, session.projectId, store, explainersPath, contextFolders);
                
                processedCount += batch.length;
                i += batch.length;
                outputChannel.append('.'); 
            }

            outputChannel.appendLine(' Done.');
            logInfo('Indexing complete.');
        } finally {
            statusBar.dispose();
        }
    }

    private resolveRealPath(virtualPath: string, root: string, contextFolders: ContextFolder[]): string | null {
        if (virtualPath.startsWith('context/')) {
            const parts = virtualPath.split('/');
            if (parts.length < 3) return null;
            const folderName = parts[1];
            const relInFolder = parts.slice(2).join('/');
            
            const folder = contextFolders.find(cf => path.basename(cf.path) === folderName);
            if (!folder) return null;
            
            return path.join(folder.path, relInFolder);
        }
        return path.join(root, virtualPath);
    }

    private async processBatch(
        files: string[], 
        root: string, 
        api: ApiClient, 
        model: string,
        projectId: string,
        store: ExplainersStore,
        storePath: string,
        contextFolders: ContextFolder[]
    ) {
        let pendingFiles = [...files];
        let attempt = 0;

        while (pendingFiles.length > 0 && attempt <= MAX_RETRIES) {
            attempt++;
            if (attempt > 1) {
                logInfo(`Retrying indexing for ${pendingFiles.length} files (attempt ${attempt})...`);
            }

            try {
                const fileContents: Record<string, string> = {};
                let combinedContent = "";
                
                for (const f of pendingFiles) {
                    try {
                        const abs = this.resolveRealPath(f, root, contextFolders);
                        if (!abs) continue;

                        const txt = await fs.readFile(abs, 'utf8');
                        const MAX_FILE_SIZE = 32000;
                        const content = txt.length > MAX_FILE_SIZE ? txt.slice(0, MAX_FILE_SIZE) + "\n...(truncated)" : txt;
                        
                        fileContents[f] = content;
                        combinedContent += `### File: \`${f}\`\n\`\`\`\n${content}\n\`\`\`\n\n`;
                    } catch {
                    }
                }

                if (Object.keys(fileContents).length === 0) break;

                const listMd = `${INDEXING_PROMPT}\n\n## Files\n\n${combinedContent}`;

                logInfo(`Sending indexing task for ${Object.keys(fileContents).length} files. Size: ${listMd.length} chars.`);

                const init = await api.tasksInit({ model, files: ['list.md'] });
                if (!init.runId || !init.uploads || !init.uploads['list.md']) throw new Error('Task init failed');

                await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(listMd, 'utf8'));

                await api.tasksStart({ 
                    runId: init.runId, 
                    model, 
                    userPrompt: "generate explainers" 
                });

                const statusDoc = await api.pollUntilDone({
                    runId: init.runId,
                    timeoutMs: 300_000, 
                    intervalMs: 2000
                });

                if (statusDoc.status !== 'succeeded') {
                    throw new Error(`Indexing task failed: ${statusDoc.error}`);
                }

                const output = await api.tasksGetOutput(init.runId);
                const parsed = this.parseJsonOutput(output);

                // normalize keys to prevent slash/dot-slash mismatches
                const normalizedParsed: Record<string, any> = {};
                for (const [k, v] of Object.entries(parsed)) {
                    let nk = this.normalizePathKey(k);
                    if (nk.startsWith('./')) nk = nk.slice(2);
                    normalizedParsed[nk] = v;
                }

                const successes: string[] = [];
                const successEntries: ExplainersStore = {};
                const now = Date.now();

                for (const f of pendingFiles) {
                    const normalizedF = this.normalizePathKey(f);
                    const res = normalizedParsed[normalizedF];
                    if (this.isValidExplainerPayload(res)) {
                        try {
                            const abs = this.resolveRealPath(f, root, contextFolders);
                            if (abs) {
                                const content = await fs.readFile(abs);
                                const entry = this.toStoredExplainer(
                                    res,
                                    this.computeSha256Hex(content),
                                    now
                                );

                                store[normalizedF] = entry;
                                successEntries[normalizedF] = entry;
                                successes.push(normalizedF);
                            }
                        } catch {
                        }
                    }
                }
                
                logInfo(`Batch processed. ${successes.length}/${pendingFiles.length} files successfully indexed.`);

                if (Object.keys(successEntries).length > 0) {
                    await this.saveStore(storePath, store);
                    await this.syncRemoteProjectIndexes(api, projectId, successEntries, []);
                }
                pendingFiles = pendingFiles.filter(f => !successes.includes(f));

                if (pendingFiles.length === 0) break;

            } catch (e) {
                if (attempt > MAX_RETRIES) throw e;
                logError(`Batch processing error (attempt ${attempt})`, e);
                await new Promise(r => setTimeout(r, 2000));
            }
        }
    }

    private parseJsonOutput(text: string): Record<string, any> {
        try {
            let clean = text.trim();
            const codeBlockRegex = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/is;
            const match = codeBlockRegex.exec(clean);
            if (match) {
                clean = match[1].trim();
            }
            return JSON.parse(clean);
        } catch (e) {
            logError('Failed to parse indexing JSON output. Raw output length: ' + text.length, e);
            return {};
        }
    }

    private async saveStore(fsPath: string, store: ExplainersStore) {
        try {
            const dir = path.dirname(fsPath);
            await fs.mkdir(dir, { recursive: true });

            const ordered: ExplainersStore = {};
            for (const key of Object.keys(store).sort()) {
                ordered[key] = store[key];
            }

            await fs.writeFile(fsPath, JSON.stringify(ordered, null, 2), 'utf8');
        } catch (e) {
            logError('Failed to save explainers.json', e);
        }
    }

    private async fileExists(filePath: string): Promise<boolean> {
        try {
            await fs.access(filePath, fsConstants.F_OK);
            return true;
        } catch {
            return false;
        }
    }
}

export function optimizeExplainersForAnalysis(jsonContent: string, maxBytes: number = 200000): string {
    try {
        const store = JSON.parse(jsonContent);
        const entries = Object.entries(store);
        
        let optimized: Record<string, any> = {};
        let currentSize = 2;

        for (const [key, val] of entries) {
            if (!val || typeof val !== 'object') continue;
            const entry = val as any;
            
            const item: any = {
                short: entry.short,
                important_symbols: (entry.important_symbols || []).slice(0, 20) 
            };
            if (entry.dependencies && entry.dependencies.length > 0) {
                item.dependencies = entry.dependencies.slice(0, 20);
            }
            if (entry.exports && entry.exports.length > 0) {
                item.exports = entry.exports.slice(0, 20);
            }
            
            const itemStr = JSON.stringify(key) + ':' + JSON.stringify(item) + ',';
            if (currentSize + itemStr.length > maxBytes) break;
            
            optimized[key] = item;
            currentSize += itemStr.length;
        }
        
        let output = JSON.stringify(optimized);
        if (output.length <= maxBytes) return output;

        optimized = {};
        currentSize = 2;
        
        for (const [key, val] of entries) {
            if (!val || typeof val !== 'object') continue;
            const entry = val as any;
            
            const item: any = { short: entry.short };
            if (entry.dependencies && entry.dependencies.length > 0) {
                item.dependencies = entry.dependencies.slice(0, 10);
            }
            if (entry.exports && entry.exports.length > 0) {
                item.exports = entry.exports.slice(0, 5);
            }
            
            const itemStr = JSON.stringify(key) + ':' + JSON.stringify(item) + ',';
            if (currentSize + itemStr.length > maxBytes) break;
            
            optimized[key] = item;
            currentSize += itemStr.length;
        }

        output = JSON.stringify(optimized);
        if (output.length <= maxBytes) return output;

        const keys = Object.keys(store);
        const keysJson = JSON.stringify(keys);
        if (keysJson.length <= maxBytes) return keysJson;
        
        const avgKeyLen = 40;
        const count = Math.floor(maxBytes / (avgKeyLen + 3));
        return JSON.stringify(keys.slice(0, count));

    } catch {
        return jsonContent.slice(0, maxBytes);
    }
}
