import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { ApiClient } from '../../api';
import { TaskSession } from '../../session';
import { TaiDocument, parseTaiDocument } from '../document';
import { ProjectIndexer, optimizeExplainersForAnalysis } from '../../indexer';
import { captureFilesSnapshot } from '../../taskSnapshot';
import { getTemplate } from '../../templates/registry';
import { updateTaiDocument } from '../vscode-utils';
import { logInfo, logError } from '../../log';
import { buildDependencyAnalyzerPrompt } from '../../prompts/base';
import { RESEARCH_PLAN_PROMPT, buildResearchAnalyzerPrompt, buildResearchEditPrompt } from '../../prompts/research';
import { TaskSidebarProvider } from '../../providers/SidebarProvider';
import { TokenEstimator } from '../../tokenEstimator';

const RESEARCH_ACTION_LABELS: Record<string, string> = {
    improve: "Improve clarity, structure, and flow.",
    simplify: "Simplify language and reduce complexity while preserving meaning.",
    elaborate: "Elaborate with more depth, examples, and supporting detail.",
};

export class ResearchController {
    constructor(private readonly context: vscode.ExtensionContext) { }

    private log(msg: string) {
        logInfo(msg);
        TaskSidebarProvider.log(msg, 'info');
    }

    private logErr(msg: string, err?: any) {
        logError(msg, err);
        TaskSidebarProvider.log(`${msg}: ${err?.message || err}`, 'error');
    }

    private async saveDebugFile(rootPath: string, filename: string, content: string) {
        try {
            const uri = vscode.Uri.file(path.join(rootPath, '.idea', 'agent', filename));
            await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(uri.fsPath)));
            await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
        } catch (e) {
            console.error(`Failed to save debug file ${filename}`, e);
        }
    }

    public async triggerAutoResearch(session: TaskSession, document: vscode.TextDocument, signal?: AbortSignal) {
        const { doc } = parseTaiDocument(document.getText());
        const autoRun = doc.research.settings?.autoRun ?? true;

        if (!autoRun) {
            return;
        }

        if (!doc.research.content && doc.research.messages.length === 0) {
            this.log('Starting automatic research generation...');

            doc.research.isGenerating = true;
            doc.research.messages.push({
                id: `auto-${Date.now()}`,
                role: "assistant",
                content: "(Auto-Research) Analyzing files and generating plan...",
                timestamp: new Date().toISOString(),
                type: "text"
            });
            await updateTaiDocument(document, doc);

            try {
                if (signal?.aborted) throw new Error("Cancelled");

                if (!vscode.workspace.workspaceFolders?.length) throw new Error("No workspace");
                const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
                const api = new ApiClient(session);
                const indexer = new ProjectIndexer(this.context);

                await indexer.ensureExplainers(rootPath, session, api, doc.task?.contextFolders || []);

                if (signal?.aborted) throw new Error("Cancelled");

                const explainersPath = path.join(rootPath, '.idea/agent/explainers.json');
                let explainersContent = '';
                if (fs.existsSync(explainersPath)) {
                    const data = fs.readFileSync(explainersPath, 'utf8');
                    explainersContent = optimizeExplainersForAnalysis(data, 200000);
                }

                const jiraContent = `# ${doc.task.title}\n${doc.task.descriptionMd}`;

                const files = await this.runAnalyzer(session, api, explainersContent, jiraContent, signal);
                this.log(`Auto-Research: Selected ${files.length} files.`);

                if (signal?.aborted) throw new Error("Cancelled");

                await this.generateResearchContent(
                    session, 
                    api, 
                    files, 
                    doc.task?.contextFolders || [], 
                    document, 
                    explainersContent, 
                    rootPath,
                    signal
                );

            } catch (e: any) {
                if (e.message === "Cancelled") {
                    this.log("Auto-Research cancelled.");
                } else {
                    this.logErr("Auto-Research failed", e);
                    const { doc: currentDoc } = parseTaiDocument(document.getText());
                    currentDoc.research.content = `Error generating research plan: ${e.message}`;
                    await updateTaiDocument(document, currentDoc);
                }
            } finally {
                const { doc: finalDoc } = parseTaiDocument(document.getText());
                if (finalDoc.research.isGenerating) {
                    finalDoc.research.isGenerating = false;
                    finalDoc.research.messages = finalDoc.research.messages.filter(m => !m.id.startsWith('auto-'));
                    await updateTaiDocument(document, finalDoc);
                }
            }
        }
    }

    public async handleResearchAction(session: TaskSession, document: vscode.TextDocument, payload: { action: string; selectedText: string; customPrompt?: string }, signal?: AbortSignal): Promise<string> {
        const action = String(payload.action || 'custom');
        this.log(`Research Action Triggered: ${action}`);
        
        try {
            return await this.runResearchRefactor(session, document, {
                action: action,
                selectedText: String(payload.selectedText || ''),
                customPrompt: String(payload.customPrompt || '')
            }, signal);
        } catch (e) {
            this.logErr(`Research action '${action}' failed`, e);
            throw e;
        }
    }

    private async runAnalyzer(
        session: TaskSession,
        api: ApiClient,
        explainersContent: string,
        jiraContent: string,
        signal?: AbortSignal
    ): Promise<string[]> {
        const prompt = buildDependencyAnalyzerPrompt(RESEARCH_PLAN_PROMPT, jiraContent, explainersContent, 10, 50);
        const model = 'strict light';

        const init = await api.tasksInit({ model, files: ['list.md'] });
        if (!init.runId || !init.uploads || !init.uploads['list.md']) throw new Error('Analyzer init failed');

        await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(prompt, 'utf8'));
        await api.tasksStart({ runId: init.runId, model, userPrompt: "auto-research analysis" });

        const status = await api.pollUntilDone({
            runId: init.runId,
            timeoutMs: 900_000,
            intervalMs: 2000,
            signal
        });

        if (status.status !== 'succeeded') throw new Error(`Analyzer task failed: ${status.error}`);

        const output = await api.tasksGetOutput(init.runId);
        try {
            const match = output.match(/\[.*?\]/s);
            if (match) return JSON.parse(match[0]);
        } catch { }
        return [];
    }

    private async generateResearchContent(
        session: TaskSession,
        api: ApiClient,
        files: string[],
        contextFolders: any[],
        document: vscode.TextDocument,
        explainersContent: string,
        rootPath: string,
        signal?: AbortSignal
    ) {
        const model = 'strict';

        let safeFiles = [...files];
        const estimator = new TokenEstimator();
        while (safeFiles.length > 1) {
            const est = await estimator.estimate({
                rootPath,
                includedFiles: safeFiles,
                contextFolders,
                prompt: RESEARCH_PLAN_PROMPT,
                template: 'research',
                model
            });
            if (est.overLimit) {
                this.log(`Research input too big (${est.totalTokens} > ${est.limitTokens}). Selecting 2x less files...`);
                safeFiles = safeFiles.slice(0, Math.floor(safeFiles.length / 2));
            } else {
                break;
            }
        }

        const snapshot = await captureFilesSnapshot(safeFiles, { contextFolders });
        
        const { doc } = parseTaiDocument(document.getText());
        const researchMd = doc.research.content || "";
        
        snapshot.files['research.md'] = {
            path: 'research.md',
            exists: true,
            isBinary: false,
            text: researchMd,
            md5: this.md5Text(researchMd)
        };
        if (!snapshot.includedFiles.includes('research.md')) {
             snapshot.includedFiles.push('research.md');
        }

        const template = getTemplate('research');
        const listMd = template.render({
            session,
            model,
            userPrompt: RESEARCH_PLAN_PROMPT,
            snapshot,
            contextFolders,
            explainers: explainersContent
        });
        
        await this.saveDebugFile(rootPath, 'listing.md', listMd);

        const init = await api.tasksInit({ model, files: ['list.md'] });
        if (init.uploads && init.uploads['list.md']) {
            await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(listMd, 'utf8'));
        }
        await api.tasksStart({ runId: init.runId, model, userPrompt: RESEARCH_PLAN_PROMPT });

        const status = await api.pollUntilDone({
            runId: init.runId,
            timeoutMs: 900_000,
            intervalMs: 3000,
            signal
        });

        if (status.status !== 'succeeded') throw new Error(`Research task failed: ${status.error}`);

        const output = await api.tasksGetOutput(init.runId);
        
        await this.saveDebugFile(rootPath, 'out.md', output);

        const parsed = this.parseLlmOutput(output);
        let content = "";
        let strategy = "none";
        
        for (const [key, val] of parsed) {
            if (key.toLowerCase().endsWith('research.md')) {
                content = val.trim();
                strategy = "explicit-file";
                break;
            }
        }
        
        if (!content && parsed.size === 1) {
            content = parsed.values().next().value!.trim();
            strategy = "single-file-fallback";
        }
        
        if (!content && parsed.size === 0) {
            const fenced = this.extractFirstFence(output);
            if (fenced) {
                content = fenced.trim();
                strategy = "raw-fence";
            } else {
                content = output.trim();
                strategy = "raw-output";
            }
        }
        
        if (!content && parsed.size > 0) {
            const first = parsed.values().next().value;
            content = first ? first.trim() : "";
            strategy = "multi-file-first-fallback";
        }

        if (!content) {
            content = output.trim();
            strategy = "final-fallback";
        }

        this.log(`Research generation complete. Strategy=${strategy} ContentLen=${content.length}`);

        const { doc: finalDoc } = parseTaiDocument(document.getText());
        finalDoc.research.content = content;
        finalDoc.research.lastRunAt = new Date().toISOString();
        
        finalDoc.research.messages = finalDoc.research.messages.filter(m => !m.id.startsWith('auto-'));
        finalDoc.research.isGenerating = false;

        await updateTaiDocument(document, finalDoc);
        await document.save();
    }

    private async runResearchRefactor(
        session: TaskSession,
        document: vscode.TextDocument,
        payload: { action: string; selectedText: string; customPrompt: string },
        signal?: AbortSignal
    ): Promise<string> {
        if (!vscode.workspace.workspaceFolders?.length) throw new Error("No workspace");
        const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;

        const { doc } = parseTaiDocument(document.getText(), {
            taskId: session.taskId,
            projectId: session.projectId
        });

        const action = String(payload.action || "custom").toLowerCase();
        const selectedQuote = String(payload.selectedText || "").trim();
        const customPrompt = String(payload.customPrompt || "").trim();

        const actionGuidance = customPrompt ||
            RESEARCH_ACTION_LABELS[action] ||
            "Refactor the research notes for better quality.";

        const taskMarkdown = this.buildTaskMarkdown(doc);
        const researchMarkdown = this.convertResearchToMarkdown(doc.research.content || "");

        const api = new ApiClient(session);
        const indexer = new ProjectIndexer(this.context);

        await indexer.ensureExplainers(rootPath, session, api, doc.task?.contextFolders || []);

        const explainersPath = path.join(rootPath, '.idea/agent/explainers.json');
        let explainersContent = '';
        if (fs.existsSync(explainersPath)) {
            const data = fs.readFileSync(explainersPath, 'utf8');
            explainersContent = optimizeExplainersForAnalysis(data, 200000);
        }

        const analyzerPrompt = buildResearchAnalyzerPrompt(
            actionGuidance,
            selectedQuote,
            taskMarkdown,
            researchMarkdown,
            explainersContent
        );

        const relevantFiles = await this.runResearchRefactorAnalyzer(api, analyzerPrompt, signal);
        this.log(`Research refactor: Identified ${relevantFiles.length} relevant files.`);

        const listMd = await this.buildResearchEditListMd(
            session,
            doc,
            relevantFiles,
            actionGuidance,
            selectedQuote,
            taskMarkdown,
            researchMarkdown,
            explainersContent,
            rootPath
        );
        
        await this.saveDebugFile(rootPath, 'research-refactor-in.md', listMd);

        const updated = await this.runStrictResearchEdit(api, actionGuidance, listMd, rootPath, doc.research.content.length, signal);
        return updated;
    }

    private async runResearchRefactorAnalyzer(api: ApiClient, analyzerPrompt: string, signal?: AbortSignal): Promise<string[]> {
        const model = 'strict light';
        const init = await api.tasksInit({ model, files: ['list.md'] });

        if (!init.runId || !init.uploads || !init.uploads['list.md']) {
            return [];
        }

        await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(analyzerPrompt, 'utf8'));
        await api.tasksStart({ runId: init.runId, model, userPrompt: "research-refactor analysis" });

        const status = await api.pollUntilDone({
            runId: init.runId,
            timeoutMs: 900_000,
            intervalMs: 2000,
            signal
        });

        if (status.status !== 'succeeded') return [];

        const output = await api.tasksGetOutput(init.runId);
        return this.parseFileListFromOutput(output);
    }

    private async buildResearchEditListMd(
        session: TaskSession,
        doc: TaiDocument,
        files: string[],
        actionGuidance: string,
        selectedQuote: string,
        taskMarkdown: string,
        researchMarkdown: string,
        explainersContent: string,
        rootPath: string
    ): Promise<string> {
        let uniqueFiles = Array.from(new Set(files.filter(Boolean)));
        
        const taskLine = doc.task.id ? `${doc.task.id}: ${doc.task.title}` : doc.task.title;
        const userPrompt = buildResearchEditPrompt(
            taskLine,
            actionGuidance,
            selectedQuote
        );

        const model = 'strict';
        const estimator = new TokenEstimator();
        while (uniqueFiles.length > 1) {
            const est = await estimator.estimate({
                rootPath,
                includedFiles: uniqueFiles,
                contextFolders: doc.task.contextFolders,
                prompt: userPrompt,
                template: 'research',
                model
            });
            if (est.overLimit) {
                this.log(`Refactor input too big (${est.totalTokens} > ${est.limitTokens}). Selecting 2x less files...`);
                uniqueFiles = uniqueFiles.slice(0, Math.floor(uniqueFiles.length / 2));
            } else {
                break;
            }
        }

        const snapshot = await captureFilesSnapshot(uniqueFiles, {
            contextFolders: doc.task.contextFolders
        });

        const taskMd = taskMarkdown.trim() ? taskMarkdown.trim() + "\n" : "# Task\n\n";
        const researchMd = researchMarkdown.trim() ? researchMarkdown.trim() + "\n" : "";

        snapshot.files['task.md'] = {
            path: 'task.md',
            exists: true,
            isBinary: false,
            text: taskMd,
            md5: this.md5Text(taskMd)
        };

        snapshot.files['research.md'] = {
            path: 'research.md',
            exists: true,
            isBinary: false,
            text: researchMd,
            md5: this.md5Text(researchMd)
        };

        snapshot.includedFiles = Array.from(new Set([...uniqueFiles, 'task.md', 'research.md']));

        const template = getTemplate('research');
        return template.render({
            session,
            model,
            userPrompt,
            snapshot,
            contextFolders: doc.task.contextFolders,
            explainers: explainersContent
        });
    }

    private async runStrictResearchEdit(api: ApiClient, actionGuidance: string, listMd: string, rootPath: string, prevLength: number, signal?: AbortSignal): Promise<string> {
        const model = 'strict';
        const init = await api.tasksInit({ model, files: ['list.md'] });

        if (!init.runId || !init.uploads || !init.uploads['list.md']) {
            throw new Error('Failed to initialize strict research edit.');
        }

        await api.uploadToPresignedPut(init.uploads['list.md'], Buffer.from(listMd, 'utf8'));
        await api.tasksStart({
            runId: init.runId,
            model,
            userPrompt: actionGuidance || "Refactor research.md"
        });

        const status = await api.pollUntilDone({
            runId: init.runId,
            timeoutMs: 900_000,
            intervalMs: 3000,
            signal
        });

        if (status.status !== 'succeeded') {
            throw new Error(`Research refactor failed: ${status.error}`);
        }

        const output = await api.tasksGetOutput(init.runId);
        
        await this.saveDebugFile(rootPath, 'research-refactor-out.md', output);

        const parsed = this.parseLlmOutput(output);
        let strategy = "none";
        let content = "";
        
        for (const [fname, val] of parsed) {
            if (fname.toLowerCase().endsWith('research.md')) {
                content = val.trim();
                strategy = "explicit-file";
                break;
            }
        }
        
        if (!content) {
            for (const [fname, val] of parsed) {
                if (fname.toLowerCase().includes('research')) {
                    content = val.trim();
                    strategy = "fuzzy-file";
                    break;
                }
            }
        }
        
        if (!content && parsed.size === 1) {
             content = (parsed.values().next().value || "").trim();
             strategy = "single-file";
        }

        if (!content && parsed.size === 0) {
            const fenced = this.extractFirstFence(output);
            if (fenced) {
                content = fenced.trim();
                strategy = "raw-fence";
            } else {
                content = output.trim();
                strategy = "raw-output";
            }
        }

        if (!content && parsed.size > 0) {
            const first = parsed.values().next().value;
            content = first ? first.trim() : "";
            strategy = "multi-file-fallback";
        }

        this.log(`Research refactor complete. Strategy=${strategy} ContentLen=${content.length} (Prev: ${prevLength})`);
        return content || output.trim();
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
        
        if (count === 0 && text.length > 50) {
             this.log(`parseLlmOutput: No files found in ${text.length} chars. Sample: ${text.slice(0, 100).replace(/\n/g, '\\n')}`);
        } else {
             this.log(`parseLlmOutput: Found ${count} files: ${Array.from(files.keys()).join(', ')}`);
        }
        
        return files;
    }

    private extractFirstFence(output: string): string | null {
        const normalized = output.replace(/\r\n/g, '\n');
        const match = normalized.match(/(`{3,4})(?:[^\n]*)?\n([\s\S]*?)\n\s*\1/);
        if (!match) return null;
        return match[2];
    }

    private parseFileListFromOutput(output: string): string[] {
        try {
            const match = output.match(/\[.*?\]/s);
            if (!match) return [];
            const parsed = JSON.parse(match[0]);
            if (!Array.isArray(parsed)) return [];
            return parsed.map((f) => String(f).trim()).filter(Boolean);
        } catch {
            return [];
        }
    }

    private buildTaskMarkdown(doc: TaiDocument): string {
        const idPrefix = doc.task.id ? `${doc.task.id}: ` : "";
        const title = doc.task.title || "Task";
        const desc = doc.task.descriptionMd || "";
        return `# ${idPrefix}${title}\n\n${desc}`.trim() + "\n";
    }

    private md5Text(text: string): string {
        const normalized = String(text ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "");
        return crypto.createHash("md5").update(normalized, "utf8").digest("hex");
    }

    private convertResearchToMarkdown(content: string): string {
        const raw = String(content || "").trim();
        if (!raw) return "";
        if (!this.isProbablyHtml(raw)) return raw;

        let md = raw;
        md = md.replace(/<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, code) => {
            const decoded = this.decodeHtmlEntities(code);
            return `\n\`\`\`\n${decoded.trimEnd()}\n\`\`\`\n`;
        });
        md = md.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n\n");
        md = md.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n\n");
        md = md.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n\n");
        md = md.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, quote) => {
            const stripped = this.decodeHtmlEntities(this.stripTags(quote)).trim();
            return `\n> ${stripped.replace(/\n+/g, "\n> ")}\n\n`;
        });
        md = md.replace(/<br\s*\/?>/gi, "\n");
        md = md.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "\n$1\n\n");
        md = md.replace(/<ul[^>]*>/gi, "\n");
        md = md.replace(/<\/ul>/gi, "\n");
        md = md.replace(/<ol[^>]*>/gi, "\n");
        md = md.replace(/<\/ol>/gi, "\n");
        md = md.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, item) => {
            const cleaned = this.decodeHtmlEntities(this.stripTags(item)).trim();
            return `- ${cleaned}\n`;
        });
        md = md.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, "**$1**");
        md = md.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, "**$1**");
        md = md.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, "*$1*");
        md = md.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, "*$1*");
        md = md.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_m, code) => {
            const decoded = this.decodeHtmlEntities(this.stripTags(code));
            return `\`${decoded.trim()}\``;
        });
        md = md.replace(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");
        md = md.replace(/<img[^>]*alt="([^"]*)"[^>]*src="([^"]+)"[^>]*>/gi, "![$1]($2)");
        md = md.replace(/<\/?(?!(?:table|thead|tbody|tr|th|td)\b)[a-z][^>]*>/gi, "");
        md = this.decodeHtmlEntities(md);
        md = md.replace(/\n{3,}/g, "\n\n").trim();
        return md + "\n";
    }

    private isProbablyHtml(text: string): boolean {
        return /<[a-z][\s\S]*>/i.test(text);
    }

    private decodeHtmlEntities(text: string): string {
        return text
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, "\"")
            .replace(/&#39;/g, "'")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">");
    }

    private stripTags(text: string): string {
        return String(text || "").replace(/<[^>]+>/g, "");
    }
}
