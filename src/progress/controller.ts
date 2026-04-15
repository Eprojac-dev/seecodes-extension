import * as vscode from 'vscode';
import { ApiClient, TaskProgressData } from '../api';
import { TaskSessionManager, TaskSession } from '../session';
import { VcsController } from '../vcs/controller';
import { logError, logInfo } from '../log';
import { PROGRESS_CHANGE_LOG_TEMPLATE, PROGRESS_REVIEW_TEMPLATE } from '../prompts/progress';
import {
    buildProgressReviewRepairPrompt,
    parseTaskProgressReviewOutput,
    type TaskProgressReviewParseResult,
    type TaskProgressReviewPayload
} from './reviewOutput';
import { scanWorkspaceFiles } from '../fileScanner';
import { ProjectIndexer, optimizeExplainersForAnalysis, EXPLAINERS_REL_PATH } from '../indexer';
import * as path from 'path';
import * as fs from 'fs';
import { getEncoding } from 'js-tiktoken';
import { TaskSidebarProvider } from '../providers/SidebarProvider';
import { TaskCompetitionTracker } from './teamCompetition';
import { extractRecentActivityLogLine, sanitizeRecentActivityLogs } from './recentActivityLog';

const CHANGE_AGGREGATION_INTERVAL = 20 * 60 * 1000;
const REVIEW_INTERVAL = 60 * 60 * 1000; // 1 hour
const TEAM_COMPETITION_INTERVAL = 15 * 60 * 1000;
const LOGS_FILE = 'progress_logs.json';
const MANUAL_REVIEW_DAILY_LIMIT = 8;

interface ProgressState {
    taskId: string;
    logs: string[];
    lastReviewCommit?: string | null;
    lastSnapshotId?: string | null;
    lastCompetitionCommit?: string | null;
    manualReviewDay?: string | null;
    manualReviewCount?: number;
    autoReviewDisabledDay?: string | null;
}

export class ProgressController implements vscode.Disposable {
    private timerChange: NodeJS.Timeout | undefined;
    private timerReview: NodeJS.Timeout | undefined;
    private lastSnapshotId: string | null = null;
    private lastReviewCommit: string | null = null;
    private lastCompetitionCommit: string | null = null;
    private accumulatedLogs: string[] = [];
    private indexer: ProjectIndexer;
    
    private tokenizer = getEncoding("o200k_base");
    
    private currentTaskId: string | null = null;
    private currentPermitKey: string | null = null;
    private abortController: AbortController | null = null;
    private manualReviewDay: string | null = null;
    private manualReviewCount = 0;
    private autoReviewDisabledDay: string | null = null;
    private lastAutoReviewSkipNoticeDay: string | null = null;
    private competitionTracker: TaskCompetitionTracker;

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly sessionManager: TaskSessionManager,
        private readonly vcs: VcsController
    ) {
        this.indexer = new ProjectIndexer(context);
        this.competitionTracker = new TaskCompetitionTracker(
            this.sessionManager,
            this.vcs,
            async (commit) => {
                this.lastCompetitionCommit = commit;
                await this.saveState();
            },
            (message, level = 'info') => this.log(message, level),
            TEAM_COMPETITION_INTERVAL
        );
        
        this.initialize();

        this.context.subscriptions.push(this.sessionManager.onDidChange(() => {
             this.initialize(); 
        }));

        this.start();
        
        this.context.subscriptions.push(this.vcs.onDidUpdate(() => {
        }));
    }

    private log(msg: string, level: 'info' | 'warn' | 'error' = 'info') {
        if (level === 'error') {
            logError(msg);
        } else {
            logInfo(msg);
        }
        TaskSidebarProvider.log(msg, level);
    }

    private start() {
        this.timerChange = setInterval(() => this.generateChangeLog(), CHANGE_AGGREGATION_INTERVAL);
        this.timerReview = setInterval(() => this.runReview(false), REVIEW_INTERVAL);
        this.competitionTracker.start();
    }

    public async triggerManualReview() {
        this.normalizeManualReviewState();
        const today = this.currentUtcDayKey();

        if (this.manualReviewCount >= MANUAL_REVIEW_DAILY_LIMIT) {
            this.log(
                `Manual task status reviews are limited to ${MANUAL_REVIEW_DAILY_LIMIT} per day. Automatic reviews stay paused until tomorrow.`,
                'warn'
            );
            return;
        }

        this.manualReviewDay = today;
        this.manualReviewCount += 1;
        this.autoReviewDisabledDay = today;
        await this.saveState();

        this.log(`Manual task progress review triggered (${this.manualReviewCount}/${MANUAL_REVIEW_DAILY_LIMIT} today). Automatic reviews are paused until tomorrow.`, 'info');
        await this.runReview(true);
    } 

    private getLogsPath(): string | null {
         if (!vscode.workspace.workspaceFolders?.length) return null;
         return path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.idea', 'agent', LOGS_FILE);
    }

    private async initialize() {
        const session = await this.sessionManager.get();
        
        if (!session) {
            if (this.abortController) {
                this.abortController.abort();
                this.abortController = null;
            }
            this.currentTaskId = null;
            this.currentPermitKey = null;
            return;
        }

        if (session.permitKey !== this.currentPermitKey) {
            if (this.abortController) {
                this.abortController.abort();
            }
            this.abortController = new AbortController();
            this.currentPermitKey = session.permitKey;
        }

        if (session.taskId !== this.currentTaskId) {
            this.currentTaskId = session.taskId;
            await this.loadState(session.taskId);
            if (!this.lastCompetitionCommit) {
                const history = await this.vcs.getHistoryState();
                this.lastCompetitionCommit = history?.head?.commit || null;
                this.competitionTracker.hydrate(this.lastCompetitionCommit);
                await this.saveState();
            }
        }
            
        setTimeout(() => {
            this.bootstrapTaskIfNeeded().catch(err => {
                logError('Bootstrap failed', err);
            });
        }, 1000);
    }

    private async loadState(taskId: string) {
        const p = this.getLogsPath();
        if (!p) return;
        
        this.accumulatedLogs = [];
        this.lastReviewCommit = null;
        this.lastSnapshotId = null;
        this.lastCompetitionCommit = null;
        this.manualReviewDay = null;
        this.manualReviewCount = 0;
        this.autoReviewDisabledDay = null;
        
        try {
            if (fs.existsSync(p)) {
                const raw = await fs.promises.readFile(p, 'utf8');
                const data = JSON.parse(raw) as ProgressState;
                const sanitizedLogs = sanitizeRecentActivityLogs(
                    Array.isArray(data.logs) ? data.logs.map(String) : []
                );
                
                if (data.taskId === taskId) {
                    this.accumulatedLogs = sanitizedLogs.logs;
                    this.lastReviewCommit = data.lastReviewCommit || null;
                    this.lastSnapshotId = data.lastSnapshotId || null;
                    this.lastCompetitionCommit = data.lastCompetitionCommit || null;
                    this.manualReviewDay = data.manualReviewDay || null;
                    this.manualReviewCount = Number(data.manualReviewCount || 0);
                    this.autoReviewDisabledDay = data.autoReviewDisabledDay || null;
                    logInfo(`Restored ${this.accumulatedLogs.length} progress logs for task ${taskId}.`);
                    if (sanitizedLogs.changed) {
                        logInfo(`Normalized recent activity logs for task ${taskId}.`);
                        await this.saveState();
                    }
                } else {
                    logInfo(`Found logs for task ${data.taskId}, but current is ${taskId}. Resetting logs.`);
                    await this.saveState();
                }
            }
        } catch (e) {
            logError("Failed to load progress logs", e);
        }
        this.competitionTracker.hydrate(this.lastCompetitionCommit);
    }

    private currentUtcDayKey(date: Date = new Date()): string {
        return date.toISOString().slice(0, 10);
    }

    private normalizeManualReviewState(now: Date = new Date()) {
        const today = this.currentUtcDayKey(now);
        if (this.manualReviewDay !== today) {
            this.manualReviewDay = today;
            this.manualReviewCount = 0;
        }
        if (this.autoReviewDisabledDay !== today) {
            this.autoReviewDisabledDay = null;
        }
    }

    private buildReviewFailureStatus(rawError: string): { message: string; level: 'warn' | 'error' } {
        const cleaned = String(rawError || 'Unknown error')
            .replace(/^Worker exception:\s*/i, '')
            .trim();

        if (/cooldown active/i.test(cleaned) || /try again in/i.test(cleaned)) {
            return {
                message: cleaned || 'Cooldown active. Please try again later.',
                level: 'warn'
            };
        }

        return { message: `Task Review failed: ${cleaned}`, level: 'error' };
    }

    private async saveState() {
        if (!this.currentTaskId) return;
        const p = this.getLogsPath();
        if (!p) return;

        const data: ProgressState = {
            taskId: this.currentTaskId,
            logs: this.accumulatedLogs,
            lastReviewCommit: this.lastReviewCommit,
            lastCompetitionCommit: this.lastCompetitionCommit,
            lastSnapshotId: this.lastSnapshotId,
            manualReviewDay: this.manualReviewDay,
            manualReviewCount: this.manualReviewCount,
            autoReviewDisabledDay: this.autoReviewDisabledDay
        };

        try {
            const dir = path.dirname(p);
            await fs.promises.mkdir(dir, { recursive: true });
            await fs.promises.writeFile(p, JSON.stringify(data, null, 2), 'utf8');
        } catch (e) {
            logError("Failed to save progress logs", e);
        }
    }

    public async bootstrapTaskIfNeeded() {
        const session = await this.sessionManager.get();
        if (!session) return;
        if (!vscode.workspace.workspaceFolders?.length) return;
        
        const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
        const vcsStorePath = path.join(rootPath, '.idea', 'agent', 'vcs');
        const explainersPath = path.join(rootPath, EXPLAINERS_REL_PATH);
        
        let needsBootstrap = false;
        
        try {
            await fs.promises.access(vcsStorePath, fs.constants.F_OK);
        } catch {
            needsBootstrap = true;
        }
        
        const { files } = await scanWorkspaceFiles(rootPath);
        if (!needsBootstrap) {
            try {
                const data = await fs.promises.readFile(explainersPath, 'utf8');
                const store = JSON.parse(data);
                const explainerKeys = Object.keys(store);
                if (explainerKeys.length < files.length * 0.8) {
                    needsBootstrap = true;
                }
            } catch {
                needsBootstrap = true;
            }
        }
        
        if (!needsBootstrap) {
            logInfo("Task bootstrap not needed.");
            return;
        }
        
        logInfo("Bootstrapping new task (missing VCS or explainers incomplete)...");
        TaskSidebarProvider.log("Bootstrapping new task...", "info");
        
        const api = new ApiClient(session);
        const taskCtx = await api.getTaskContext();
        const taskTitle = taskCtx?.context?.title || "Unknown Task";
        const taskDesc = taskCtx?.context?.descriptionMd || "";
        const signal = this.abortController?.signal;
        
        TaskSidebarProvider.log("Identifying key files for the task...", "info");
        const filesString = files.slice(0, 5000).join('\n');
        const prompt = `You are a Senior Software Engineer.
Given the following JIRA Task and the current repository files tree, identify 15 to 50 potential files that could help to solve this task or provide necessary context.

Task Title: ${taskTitle}
Task Description:
${taskDesc}

Files Tree:
${filesString}

Output strictly a JSON array of file paths. Example: ["src/main.ts", "package.json"]
`;
        
        let selectedFiles: string[] = [];
        try {
            const init = await api.tasksInit({ model: 'strict', files: ['list.md'] });
            if (init.runId && init.uploads['list.md']) {
                await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(prompt, 'utf8'));
                await api.tasksStart({ runId: init.runId, model: 'strict', userPrompt: "identify relevant files" });
                
                const status = await api.pollUntilDone({ runId: init.runId, timeoutMs: 300000, signal });
                if (status.status === 'succeeded') {
                    const output = await api.tasksGetOutput(init.runId);
                    const match = output.match(/\[.*?\]/s);
                    if (match) {
                        selectedFiles = JSON.parse(match[0]);
                    }
                }
            }
        } catch (e) {
            logError("Bootstrap file identification failed", e);
        }
        
        if (signal?.aborted) return;
        
        if (!Array.isArray(selectedFiles) || selectedFiles.length === 0) {
            selectedFiles = files.slice(0, 30);
        }
        
        selectedFiles = selectedFiles.filter(f => files.includes(f));
        
        TaskSidebarProvider.log(`Generating explainers for ${selectedFiles.length} files...`, "info");
        try {
            await this.indexer.indexSpecificFiles(selectedFiles, session, api, []);
        } catch (e) {
            logError("Failed to index specific files during bootstrap", e);
        }
    }

    private async generateChangeLog() {
        const session = await this.sessionManager.get();
        if (!session) return;
        if (session.taskId !== this.currentTaskId) {
            this.currentTaskId = session.taskId;
            await this.loadState(session.taskId);
        }

        if (!vscode.workspace.workspaceFolders?.length) return;

        const history = await this.vcs.getHistoryState();
        if (!history || !history.head.commit) return;

        const currentCommit = history.head.commit;
        if (this.lastSnapshotId === currentCommit) return;

        const baseCommit = this.lastSnapshotId;
        
        if (!baseCommit) {
            this.lastSnapshotId = currentCommit;
            await this.saveState();
            return;
        }

        const signal = this.abortController?.signal;

        logInfo("Generating progress change log...");
        
        try {
            const changedFilesCount = await this.vcs.getChangedFilesCount(baseCommit, currentCommit);
            if (changedFilesCount === 0) {
                this.lastSnapshotId = currentCommit;
                await this.saveState();
                return;
            }

            let diffContext = '';
            if (changedFilesCount > 50) {
                diffContext = `Massive files refresh (${changedFilesCount} files changed). Diff too large to display.`;
            } else {
                const diff = await this.vcs.diff(baseCommit, currentCommit);
                if (!diff || diff.length < 10) {
                    this.lastSnapshotId = currentCommit;
                    await this.saveState();
                    return; 
                }

                if (diff.length > 300_000) {
                    diffContext = `Massive files refresh (${changedFilesCount} files changed, diff too large for context).`;
                } else {
                    const tokenCount = this.tokenizer.encode(diff).length;
                    
                    if (tokenCount > 60_000) {
                        diffContext = `Massive files refresh (${changedFilesCount} files changed, diff too large for context).`;
                    } else {
                        diffContext = diff;
                    }
                }
            }

            const api = new ApiClient(session);
            const taskContext = await api.getTaskContext();
            if (signal?.aborted) return;

            const taskDesc = taskContext?.context?.title || "Unknown Task";
            const lang = session.statusLanguage || 'English';
            const languageInstruction = lang === 'English' ? '' : `IMPORTANT: Generate your response in ${lang}.`;

            const prompt = PROGRESS_CHANGE_LOG_TEMPLATE
                .replace("{{taskContext}}", taskDesc)
                .replace("{{diff}}", diffContext)
                .replace("{{languageInstruction}}", languageInstruction);

            const init = await api.tasksInit({ model: 'strict light', files: ['list.md'] });
            if (signal?.aborted) return;

            if (init.runId) {
                if (init.uploads['list.md']) {
                    await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(prompt, 'utf8'));
                }
                await api.tasksStart({ runId: init.runId, model: 'strict light', userPrompt: "generate change log" });
                
                const status = await api.pollUntilDone({ runId: init.runId, timeoutMs: 120000, signal });
                if (signal?.aborted) return;

                if (status.status === 'succeeded') {
                    const output = await api.tasksGetOutput(init.runId);
                    if (signal?.aborted) return;
                    const logLine = extractRecentActivityLogLine(output);
                    if (logLine) {
                        const entry = `[${new Date().toISOString()}] ${logLine}`;
                        this.accumulatedLogs.push(entry);
                        logInfo(`Progress Log: ${logLine}`);
                        
                        await this.saveState();
                    } else {
                        logInfo("Skipped storing recent activity log because AI did not return a usable summary line.");
                    }
                }
            }
            
            this.lastSnapshotId = currentCommit;
            await this.saveState();

        } catch (e: any) {
            if (e.message === 'Task cancelled by user.') {
                logInfo("Change Log cancelled due to session change.");
                return;
            }
            logError("Failed to generate change log", e);
        }
    }

    private async parseReviewOutputOrRepair(
        api: ApiClient,
        rawOutput: string,
        lang: string,
        signal?: AbortSignal
    ): Promise<{ data: TaskProgressReviewPayload; recovered: boolean; notes: string[] }> {
        const parsed = parseTaskProgressReviewOutput(rawOutput);
        if (parsed.value) {
            return {
                data: parsed.value,
                recovered: parsed.recovered,
                notes: parsed.notes
            };
        }

        const initialNotes =
            parsed.notes.length > 0
                ? parsed.notes
                : ['Primary parse could not extract a valid task review JSON object.'];

        const repairMessage =
            `AI review output was not valid JSON. Attempting automatic repair. ${initialNotes.join(' ')}`;
        logInfo(repairMessage);
        TaskSidebarProvider.log(repairMessage, 'warn');

        const repaired = await this.repairProgressReviewOutput(api, rawOutput, lang, signal);
        if (repaired.value) {
            return {
                data: repaired.value,
                recovered: true,
                notes: [...initialNotes, ...repaired.notes, 'Recovered via automatic JSON repair.']
            };
        }

        throw new Error(
            `AI review output could not be converted into the required JSON schema. ${[
                ...initialNotes,
                ...repaired.notes
            ].join(' ')}`
        );
    }

    private async repairProgressReviewOutput(
        api: ApiClient,
        rawOutput: string,
        lang: string,
        signal?: AbortSignal
    ): Promise<TaskProgressReviewParseResult> {
        if (signal?.aborted) throw new Error('Task cancelled by user.');

        try {
            const model = 'strict light';
            const prompt = buildProgressReviewRepairPrompt(rawOutput, lang);
            const init = await api.tasksInit({ model, files: ['list.md'] });

            if (signal?.aborted) throw new Error('Task cancelled by user.');
            if (!init.runId || !init.uploads['list.md']) {
                return {
                    value: null,
                    recovered: false,
                    notes: ['Repair task could not be initialized.']
                };
            }

            await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(prompt, 'utf8'));
            if (signal?.aborted) throw new Error('Task cancelled by user.');

            await api.tasksStart({
                runId: init.runId,
                model,
                userPrompt: 'repair task progress review json'
            });

            const status = await api.pollUntilDone({
                runId: init.runId,
                timeoutMs: 120_000,
                intervalMs: 2_000,
                signal
            });

            if (signal?.aborted) throw new Error('Task cancelled by user.');
            if (status.status !== 'succeeded') {
                return {
                    value: null,
                    recovered: false,
                    notes: [`Repair task failed: ${status.error || status.status || 'unknown error'}`]
                };
            }

            const repairedOutput = await api.tasksGetOutput(init.runId);
            return parseTaskProgressReviewOutput(repairedOutput);
        } catch (e: any) {
            if (e?.message === 'Task cancelled by user.') {
                throw e;
            }

            logError('Task review JSON repair failed', e);
            return {
                value: null,
                recovered: false,
                notes: [`Repair attempt failed: ${e?.message || String(e)}`]
            };
        }
    }

    private async runReview(force: boolean = false) {
        const session = await this.sessionManager.get();
        if (!session) {
            TaskSidebarProvider.log("Cannot run review: No active session.", 'warn');
            return;
        }
        if (!vscode.workspace.workspaceFolders?.length) return;

        const history = await this.vcs.getHistoryState();
        const currentCommit = history?.head?.commit || null;

        if (!force) {
            if (this.lastReviewCommit === currentCommit) {
                logInfo("Skipping auto review: no changes in VCS since last review.");
                return;
            }
        }

        this.normalizeManualReviewState();

        if (!force) {
            const today = this.currentUtcDayKey();
            if (this.autoReviewDisabledDay === today) {
                if (this.lastAutoReviewSkipNoticeDay !== today) {
                    this.lastAutoReviewSkipNoticeDay = today;
                    logInfo("Skipping automatic task review because a manual review was triggered today.");
                }
                return;
            }
        } else {
            this.lastAutoReviewSkipNoticeDay = null;
        }

        const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
        const signal = this.abortController?.signal;

        logInfo("Starting Task Progress Review...");
        TaskSidebarProvider.log("Starting Task Progress Review...");

        try {
            const api = new ApiClient(session);
            const taskCtx = await api.getTaskContext();
            if (signal?.aborted) return;

            const taskDesc = taskCtx?.context?.descriptionMd || taskCtx?.context?.title || "";

            await this.indexer.ensureExplainers(rootPath, session, api);
            if (signal?.aborted) return;
            
            const explainersPath = path.join(rootPath, EXPLAINERS_REL_PATH);
            let explainersContent = '';
            if (fs.existsSync(explainersPath)) {
                const data = fs.readFileSync(explainersPath, 'utf8');
                explainersContent = optimizeExplainersForAnalysis(data, 200000); 
            }

            const lang = session.statusLanguage || 'English';
            const languageInstruction = lang === 'English' ? '' : `IMPORTANT: Generate all response content (bullet points, risk flags, etc) in ${lang} language.`;

            const prompt = PROGRESS_REVIEW_TEMPLATE
                .replace("{{taskContext}}", taskDesc)
                .replace("{{progressLogs}}", this.accumulatedLogs.join('\n'))
                .replace("{{fileContext}}", explainersContent.slice(0, 100000))
                .replace("{{languageInstruction}}", languageInstruction);

            const init = await api.tasksInit({ model: 'strict', files: ['list.md'] });
            if (signal?.aborted) return;

            if (init.runId) {
                if (init.uploads['list.md']) {
                    await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(prompt, 'utf8'));
                }
                TaskSidebarProvider.log("Sending review task to AI...");
                const reviewUserPrompt = force ? "task progress review manual" : "task progress review automatic";
                await api.tasksStart({ runId: init.runId, model: 'strict', userPrompt: reviewUserPrompt });
                
                const status = await api.pollUntilDone({ runId: init.runId, timeoutMs: 300000, signal });
                if (signal?.aborted) return;

                if (status.status === 'succeeded') {
                    const output = await api.tasksGetOutput(init.runId);
                    if (signal?.aborted) return;

                    const parsedReview = await this.parseReviewOutputOrRepair(api, output, lang, signal);
                    if (signal?.aborted) return;

                    if (parsedReview.recovered && parsedReview.notes.length > 0) {
                        this.log(`Recovered AI review output automatically. ${parsedReview.notes.join(' ')}`);
                    }

                    TaskSidebarProvider.log("AI review generated. Sending to Jira...");
                    await api.saveTaskProgress({
                        ...parsedReview.data,
                        logs: this.accumulatedLogs
                    });
                    try {
                        await this.competitionTracker.captureNow();
                    } catch (snapshotError) {
                        logError('Failed to refresh the team competition snapshot after task review', snapshotError);
                        TaskSidebarProvider.log('Task review synced, but the team competition snapshot could not be refreshed automatically.', 'warn');
                    }

                    this.lastReviewCommit = currentCommit;
                    await this.saveState();

                    vscode.window.showInformationMessage("Task Progress Review completed and synced.");
                    TaskSidebarProvider.log("Task Progress Review completed and synced successfully.", 'info');
                } else {
                    const failure = this.buildReviewFailureStatus(String(status.error || status.status || 'unknown failure'));
                    TaskSidebarProvider.log(failure.message, failure.level);
                }
            }

        } catch (e: any) {
            if (e.message === 'Task cancelled by user.') {
                logInfo("Task Review cancelled due to session change.");
                return;
            }
            logError("Task Review failed", e);
            const failure = this.buildReviewFailureStatus(String(e.message || e));
            TaskSidebarProvider.log(failure.message, failure.level);
        }
    }

    dispose() {
        if (this.timerChange) clearInterval(this.timerChange);
        if (this.timerReview) clearInterval(this.timerReview);
        this.competitionTracker.dispose();
        if (this.abortController) {
            this.abortController.abort();
            this.abortController = null;
        }
    }
}
