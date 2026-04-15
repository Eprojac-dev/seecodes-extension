import * as vscode from 'vscode';
import { SidebarProvider } from './sidebar';
import { logError, logInfo, showLogs } from './log';
import { TaskSessionManager, TaskSession } from './session';
import { TaiEditorProvider } from './taiEditor';
import { VcsController } from './vcs/controller';
import { ProgressController } from './progress/controller';
import { detectIssueFromBranchName } from './jira/issueDetection';

type ConnectPromptContext = {
  title: string;
  prompt: string;
  placeHolder: string;
};

class GitBranchWatcher implements vscode.Disposable {
    private readonly statusBarItem: vscode.StatusBarItem;
    private readonly disposables: vscode.Disposable[] = [];
    private readonly trackedRepositoryRoots = new Set<string>();
    private gitApi: any | null = null;
    private currentBranchName: string | null = null;
    private currentDetectedIssue: { issueKey: string; projectKey: string } | null = null;
    private lastUiStateKey: string | null = null;

    constructor(private readonly sessionManager: TaskSessionManager) {
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.statusBarItem.command = 'seeCodes.connectTask';
        this.statusBarItem.hide();
    }

    public async initialize(): Promise<void> {
        this.disposables.push(
            this.sessionManager.onDidChange(() => {
                void this.refreshStatus();
            })
        );
        this.disposables.push(
            vscode.window.onDidChangeActiveTextEditor(() => {
                void this.refreshStatus();
            })
        );

        try {
            const gitExt = vscode.extensions.getExtension('vscode.git');
            if (gitExt) {
                if (!gitExt.isActive) {
                    await gitExt.activate();
                }

                const apiFactory = gitExt.exports?.getAPI;
                if (typeof apiFactory === 'function') {
                    this.gitApi = apiFactory(1);

                    for (const repo of this.gitApi.repositories || []) {
                        this.trackRepository(repo);
                    }

                    if (typeof this.gitApi.onDidOpenRepository === 'function') {
                        this.disposables.push(
                            this.gitApi.onDidOpenRepository((repo: any) => {
                                this.trackRepository(repo);
                                void this.refreshStatus();
                            })
                        );
                    }
                }
            }
        } catch (e) {
            logError('Failed to initialize GitBranchWatcher', e);
        }

        await this.refreshStatus();
    }

    public async getConnectionPromptContext(): Promise<ConnectPromptContext> {
        await this.sessionManager.get();
        const session = await this.sessionManager.getStoredSession();
        const detectedIssue = this.currentDetectedIssue;
        const branchName = this.currentBranchName;
        const genericPlaceholder = 'vscode://eprojac.seecodes-continious-review/project/ABC/task/ABC-123?code=...';

        if (detectedIssue && session && session.taskId !== detectedIssue.issueKey) {
            return {
                title: `Reconnect ${detectedIssue.issueKey}`,
                prompt: `This VS Code window is connected to ${session.taskId}, but the current branch suggests ${detectedIssue.issueKey}. Paste the Jira-generated secure launch link for ${detectedIssue.issueKey}.`,
                placeHolder: `vscode://eprojac.seecodes-task-runner/project/${detectedIssue.projectKey}/task/${detectedIssue.issueKey}?code=...`
            };
        }

        if (detectedIssue) {
            return {
                title: `Connect ${detectedIssue.issueKey}`,
                prompt: branchName
                    ? `Branch "${branchName}" suggests Jira issue ${detectedIssue.issueKey}. Paste the Jira-generated secure launch link for this issue.`
                    : `Paste the Jira-generated secure launch link for ${detectedIssue.issueKey}.`,
                placeHolder: `vscode://eprojac.seecodes-task-runner/project/${detectedIssue.projectKey}/task/${detectedIssue.issueKey}?code=...`
            };
        }

        if (session) {
            return {
                title: `Reconnect ${session.taskId}`,
                prompt: branchName
                    ? `Branch "${branchName}" does not contain a Jira issue key. Paste the Jira-generated secure launch link that this window should use.`
                    : 'Paste the Jira-generated secure launch link that this window should use.',
                placeHolder: genericPlaceholder
            };
        }

        return {
            title: 'Connect SeeCodes Task',
            prompt: branchName
                ? `Branch "${branchName}" does not contain a Jira issue key. Paste the Jira-generated secure launch link for this workspace.`
                : 'Paste the Jira-generated secure launch link for this workspace.',
            placeHolder: genericPlaceholder
        };
    }

    private trackRepository(repo: any): void {
        const repoRoot = this.normalizeFsPath(repo?.rootUri);
        if (!repoRoot || this.trackedRepositoryRoots.has(repoRoot) || !repo?.state?.onDidChange) {
            return;
        }

        this.trackedRepositoryRoots.add(repoRoot);
        this.disposables.push(
            repo.state.onDidChange(() => {
                void this.refreshStatus();
            })
        );
    }

    private getPreferredRepository(): any | undefined {
        const repositories = Array.isArray(this.gitApi?.repositories) ? this.gitApi.repositories : [];
        if (!repositories.length) {
            return undefined;
        }

        const activePath = this.normalizeFsPath(vscode.window.activeTextEditor?.document?.uri);
        if (activePath) {
            for (const repo of repositories) {
                const repoRoot = this.normalizeFsPath(repo?.rootUri);
                if (repoRoot && this.isSameOrUnder(activePath, repoRoot)) {
                    return repo;
                }
            }
        }

        const workspaceRoot = this.normalizeFsPath(vscode.workspace.workspaceFolders?.[0]?.uri);
        if (workspaceRoot) {
            for (const repo of repositories) {
                const repoRoot = this.normalizeFsPath(repo?.rootUri);
                if (
                    repoRoot &&
                    (this.isSameOrUnder(workspaceRoot, repoRoot) || this.isSameOrUnder(repoRoot, workspaceRoot))
                ) {
                    return repo;
                }
            }
        }

        return repositories[0];
    }

    private async refreshStatus(): Promise<void> {
        const repo = this.getPreferredRepository();
        const branchName = String(repo?.state?.HEAD?.name || '').trim() || null;
        const detectedIssue = detectIssueFromBranchName(branchName);

        this.currentBranchName = branchName;
        this.currentDetectedIssue = detectedIssue;

        await this.sessionManager.setBranchHints(branchName, detectedIssue?.issueKey ?? null);
        await this.sessionManager.get();
        const session = await this.sessionManager.getStoredSession();
        const problem = this.buildProblem(session, branchName, detectedIssue);

        const uiStateKey = `${branchName ?? ''}|${detectedIssue?.issueKey ?? ''}|${session?.taskId ?? ''}`;
        if (uiStateKey !== this.lastUiStateKey) {
            this.lastUiStateKey = uiStateKey;
            SidebarProvider.instance?.refresh();
        }

        if (!problem) {
            this.hideError();
            return;
        }

        this.statusBarItem.text = problem.text;
        this.statusBarItem.tooltip = problem.tooltip;
        this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        this.statusBarItem.color = undefined;
        this.statusBarItem.show();
    }

    private buildProblem(
        session: TaskSession | null,
        branchName: string | null,
        detectedIssue: { issueKey: string; projectKey: string } | null
    ): { text: string; tooltip: vscode.MarkdownString } | null {
        const safeBranchName = branchName ? branchName.replace(/[`\\]/g, '') : '';
        const branchLine = branchName
            ? `Current branch: \`${safeBranchName}\`.`
            : 'No Git branch with a Jira issue key was detected for this workspace.';

        if (session && detectedIssue && session.taskId === detectedIssue.issueKey) {
            return null;
        }

        if (!session && detectedIssue) {
            return {
                text: `$(error) SeeCodes: connect ${detectedIssue.issueKey}`,
                tooltip: this.buildTooltip([
                    '**SeeCodes needs a Jira task link for this VS Code window.**',
                    `Detected from current branch: \`${detectedIssue.issueKey}\`.`,
                    'Open the matching Jira issue, use **Generate VS Code Task Link**, and paste it here.'
                ])
            };
        }

        if (!session) {
            return {
                text: '$(error) SeeCodes: connect task',
                tooltip: this.buildTooltip([
                    '**SeeCodes needs a Jira task link for this VS Code window.**',
                    branchLine,
                    'This editor instance cannot be matched to a Jira task automatically yet.',
                    'Open the correct Jira issue, use **Generate VS Code Task Link**, and paste it here.'
                ])
            };
        }

        if (!detectedIssue) {
            return {
                text: '$(error) SeeCodes: verify branch task',
                tooltip: this.buildTooltip([
                    '**SeeCodes cannot verify the connected task for this VS Code window.**',
                    `Connected task: \`${session.taskId}\`.`,
                    branchLine,
                    'Because the current branch is not parseable as a Jira issue key, reconnect this window if it should use a different task.'
                ])
            };
        }

        return {
            text: `$(error) SeeCodes: ${detectedIssue.issueKey} != ${session.taskId}`,
            tooltip: this.buildTooltip([
                '**SeeCodes detected a Jira task mismatch for this VS Code window.**',
                `Connected task link: \`${session.taskId}\`.`,
                `Detected from current branch: \`${detectedIssue.issueKey}\`.`,
                'Reconnect this editor instance with the Jira link for the branch task before running AI actions.'
            ])
        };
    }

    private buildTooltip(lines: string[]): vscode.MarkdownString {
        const tooltip = new vscode.MarkdownString(undefined, true);
        tooltip.isTrusted = false;
        tooltip.supportThemeIcons = true;

        const body = lines
            .map((line) => String(line || '').trim())
            .filter(Boolean)
            .join('\n\n');

        if (body) {
            tooltip.appendMarkdown(body);
            tooltip.appendMarkdown('\n\n');
        }

        tooltip.appendMarkdown(
            'Click this status item to paste the Jira-generated secure VS Code task link for this window.'
        );
        return tooltip;
    }

    private normalizeFsPath(uri: vscode.Uri | undefined | null): string {
        return String(uri?.fsPath || '')
            .replace(/\\/g, '/')
            .replace(/\/+$/, '')
            .toLowerCase();
    }

    private isSameOrUnder(candidate: string, root: string): boolean {
        return !!candidate && !!root && (candidate === root || candidate.startsWith(`${root}/`));
    }

    private hideError(): void {
        this.statusBarItem.backgroundColor = undefined;
        this.statusBarItem.color = undefined;
        this.statusBarItem.hide();
    }

    public dispose(): void {
        this.hideError();
        this.statusBarItem.dispose();

        while (this.disposables.length > 0) {
            const disposable = this.disposables.pop();
            disposable?.dispose();
        }
    }
}

export async function activate(context: vscode.ExtensionContext) {
  const extId = 'eprojac.seecodes-continious-review';
  const ext = vscode.extensions.getExtension(extId);
  const version = ext?.packageJSON?.version ?? 'unknown';

  logInfo(`Activating SeeCodes extension (v${version})...`);

  const session = new TaskSessionManager(context);

  const gitBranchWatcher = new GitBranchWatcher(session);
  await gitBranchWatcher.initialize();
  context.subscriptions.push(gitBranchWatcher);

  const vcsController = new VcsController(context);
  await vcsController.start();
  context.subscriptions.push(vcsController);
  
  const progressController = new ProgressController(context, session, vcsController);
  context.subscriptions.push(progressController);

  const openPackagedLicense = async () => {
    try {
      const licenseUri = vscode.Uri.joinPath(context.extensionUri, 'LICENSE.txt');
      const doc = await vscode.workspace.openTextDocument(licenseUri);
      await vscode.window.showTextDocument(doc, {
        preview: true,
        viewColumn: vscode.ViewColumn.Active,
      });
      logInfo('Opened packaged LICENSE.txt.');
    } catch (e: any) {
      logError('View license failed', e);
      showLogs(false);
      vscode.window.showErrorMessage(`Unable to open SeeCodes license: ${e?.message ?? String(e)}`);
    }
  };

  const hasInitialized = context.globalState.get<boolean>('seecodes.hasInitializedV2');
  if (!hasInitialized) {
    logInfo('Detected fresh install/update. Clearing previous session state to ensure fresh start...');
    await session.clear();
    await context.globalState.update('seecodes.hasInitializedV2', true);
  }

  const sidebarProvider = new SidebarProvider(context, session, vcsController);

  context.subscriptions.push(
    session.onDidChange(() => {
      try {
        sidebarProvider.refresh();
      } catch {
        // ignore
      }
    })
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('seeCodes.taskSidebar', sidebarProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  context.subscriptions.push(TaiEditorProvider.register(context));

  context.subscriptions.push(
    vscode.commands.registerCommand('seeCodes.connectTask', async () => {
      try {
        const promptContext = await gitBranchWatcher.getConnectionPromptContext();
        const link = await vscode.window.showInputBox({
          title: promptContext.title,
          prompt: promptContext.prompt,
          placeHolder: promptContext.placeHolder,
          ignoreFocusOut: true,
        });
        if (!link) return;

        const s = await session.setFromText(link);
        vscode.window.showInformationMessage(`Connected this workspace: ${s.projectId} / ${s.taskId}`);
        sidebarProvider.refresh();
        await sidebarProvider.openTaskFile();
      } catch (e: any) {
        logError('Connect task failed', e);
        showLogs(false);
        vscode.window.showErrorMessage(`Connect task failed: ${e?.message ?? String(e)}`);
      }
    }),
    vscode.commands.registerCommand('seeCodes.clearTask', async () => {
      try {
        await session.clear();
        vscode.window.showInformationMessage('Disconnected SeeCodes task for this workspace.');
        sidebarProvider.refresh();
      } catch (e: any) {
        logError('Clear task failed', e);
        showLogs(false);
        vscode.window.showErrorMessage(`Clear task failed: ${e?.message ?? String(e)}`);
      }
    }),
    vscode.commands.registerCommand('seeCodes.refresh', () => {
      sidebarProvider.refresh();
    }),
    vscode.commands.registerCommand('seeCodes.triggerReview', async () => {
        try {
            await progressController.triggerManualReview();
            sidebarProvider.refresh();
        } catch (e) {
            logError("Manual review trigger failed", e);
        }
    }),
    vscode.commands.registerCommand('seeCodes.viewLicense', openPackagedLicense)
  );

  context.subscriptions.push(
    vscode.window.registerUriHandler({
      async handleUri(uri: vscode.Uri) {
        try {
          logInfo(`URI handler invoked: path="${uri.path}" hasQuery=${Boolean(uri.query)}`);
          
          const s = await session.setFromUri(uri);
          vscode.window.showInformationMessage(`Connected this workspace: ${s.projectId} / ${s.taskId}`);
          sidebarProvider.refresh();
          
          await sidebarProvider.openTaskFile();
        } catch (e: any) {
          logError('Failed to parse Jira task URI', e);
          showLogs(false);
          vscode.window.showErrorMessage(`Invalid task link: ${e?.message ?? String(e)}`);
        }
      },
    })
  );

  logInfo('Activation complete.');
}

export async function deactivate() {
  // no-op
}
