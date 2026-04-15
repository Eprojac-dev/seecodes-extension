import * as vscode from 'vscode';
import { getTaiL10n } from './tai/l10n';
import { parseTaiDocument, TaiDocument } from './tai/document';
import { logError, logInfo } from './log';
import { TaskSessionManager } from './session';
import { TaskSidebarProvider } from './providers/SidebarProvider';
import { TaskInitController } from './tai/controllers/TaskInitController';
import { ResearchController } from './tai/controllers/ResearchController';
import { ImplementationController } from './tai/controllers/ImplementationController';
import { updateTaiDocument } from './tai/vscode-utils';
import { VcsController } from './vcs/controller';
import { applyTaiDiffs, buildWorkspaceFileLists } from './tai/implementation-utils';
import { scanContextFiles } from './fileScanner';

export class TaiEditorProvider implements vscode.CustomTextEditorProvider {

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new TaiEditorProvider(context);
    const providerRegistration = vscode.window.registerCustomEditorProvider(TaiEditorProvider.viewType, provider, {
        webviewOptions: {
            retainContextWhenHidden: true,
        },
        supportsMultipleEditorsPerDocument: false,
    });
    return providerRegistration;
  }

  private static readonly viewType = 'seeCodes.taiPreview';

  private initCtrl: TaskInitController;
  private researchCtrl: ResearchController;
  private implCtrl: ImplementationController;
  private panelDocuments = new Map<vscode.WebviewPanel, vscode.TextDocument>();
  
  // Track active operations for cancellation
  private abortControllers = new WeakMap<vscode.WebviewPanel, Map<string, AbortController>>();

  constructor(
    private readonly context: vscode.ExtensionContext
  ) { 
      this.initCtrl = new TaskInitController();
      this.researchCtrl = new ResearchController(context);
      this.implCtrl = new ImplementationController(context);
  }

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'media'),
      ],
    };

    webviewPanel.webview.html = this.getHtmlForWebview(webviewPanel.webview);

    const sessionManager = new TaskSessionManager(this.context);
    this.panelDocuments.set(webviewPanel, document);
    this.abortControllers.set(webviewPanel, new Map());
    
    // Cache session to avoid reading from secret storage on every keystroke
    let currentSession = await sessionManager.get();
    const sessionSub = sessionManager.onDidChange(s => {
        currentSession = s;
        // Optionally notify webview of connection status change immediately
        webviewPanel.webview.postMessage({
            type: 'session-status',
            value: { connected: !!s }
        });
    });
    
    // Initial update
    const updateWebview = async () => {
      const text = document.getText();
      const session = currentSession;
      const { doc } = parseTaiDocument(text, { taskId: session?.taskId, projectId: session?.projectId });
      
      // Get language from config
      const config = vscode.workspace.getConfiguration('seeCodes');
      const lang = config.get<string>('language') || 'auto';

      webviewPanel.webview.postMessage({
        type: 'tai:load',
        document: doc,
        l10n: getTaiL10n(lang),
        session: { connected: !!session }
      });

      // Auto-trigger research if applicable
      if (session) {
          const ac = new AbortController();
          this.trackAbortController(webviewPanel, 'research', ac);
          
          this.researchCtrl.triggerAutoResearch(session, document, ac.signal)
            .catch(err => {
                logError('Auto-research trigger failed', err);
            })
            .finally(() => {
                // don't remove, handleCancel does it or it gets overwritten
            });
      }
    };

    const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document.uri.toString() === document.uri.toString()) {
        const text = document.getText();
        const session = currentSession;
        
        const config = vscode.workspace.getConfiguration('seeCodes');
        const lang = config.get<string>('language') || 'auto';

        const { doc } = parseTaiDocument(text, { taskId: session?.taskId, projectId: session?.projectId });
        
        // Propagate updates to webview (e.g. when auto-research updates status)
        webviewPanel.webview.postMessage({
          type: 'tai:load',
          document: doc,
          l10n: getTaiL10n(lang),
          session: { connected: !!session }
        });
      }
    });

    webviewPanel.onDidDispose(() => {
      this.panelDocuments.delete(webviewPanel);
      // Cancel all running tasks for this panel
      const map = this.abortControllers.get(webviewPanel);
      if (map) {
          map.forEach(ac => ac.abort());
      }
      this.abortControllers.delete(webviewPanel);
      changeDocumentSubscription.dispose();
      sessionSub.dispose();
    });

    webviewPanel.webview.onDidReceiveMessage(async (e) => {
      try {
        switch (e.type) {
          case 'log':
              TaskSidebarProvider.log(`[Editor] ${e.value}`, e.level);
              return;
          case 'tai:ready':
              updateWebview();
              return;
          case 'tai:update':
              await updateTaiDocument(document, e.document);
              return;
          case 'tai:runImplementation':
              await this.handleRunImplementation(webviewPanel, e, sessionManager);
              return;
          case 'tai:runReview':
              // await this.handleRunReview(webviewPanel, document, e, sessionManager);
              return;
          case 'tai:researchAction':
              await this.handleResearchAction(webviewPanel, document, e, sessionManager);
              return;
          case 'tai:cancel':
              this.handleCancel(webviewPanel, e.section);
              return;
          case 'tai:getWorkspaceContext':
              await this.handleWorkspaceContext(webviewPanel, e);
              return;
          case 'tai:getVcsState':
              await this.handleVcsState(webviewPanel, e);
              return;
          case 'tai:getVcsDiff':
              await this.handleVcsDiff(webviewPanel, e);
              return;
          case 'tai:applyDiffs':
              await this.handleApplyDiffs(webviewPanel, e);
              return;
          case 'tai:restoreVcsState':
              await this.handleRestoreVcsState(webviewPanel, e);
              return;
          case 'tai:openExternal':
              if (e.url) vscode.env.openExternal(vscode.Uri.parse(e.url));
              return;
          case 'tai:addContextFolder':
              await this.handleAddContextFolder(webviewPanel, e);
              return;
          case 'tai:estimateTokens':
              await this.handleEstimateTokens(webviewPanel, e);
              return;
          case 'tai:analyze':
              await this.handleAnalyze(webviewPanel, e, sessionManager);
              return;
        }
      } catch (err: any) {
        logError('TaiEditor message error', err);
      }
    });
  }

  private trackAbortController(panel: vscode.WebviewPanel, section: string, ac: AbortController) {
      let map = this.abortControllers.get(panel);
      if (!map) {
          map = new Map();
          this.abortControllers.set(panel, map);
      }
      // Abort previous if exists
      const existing = map.get(section);
      if (existing) existing.abort();
      
      map.set(section, ac);
  }

  private handleCancel(panel: vscode.WebviewPanel, section: string) {
      const map = this.abortControllers.get(panel);
      if (map) {
          const ac = map.get(section);
          if (ac) {
              logInfo(`Aborting ${section} task...`);
              ac.abort();
              map.delete(section);
          }
      }
  }

  private async handleResearchAction(
    panel: vscode.WebviewPanel, 
    document: vscode.TextDocument, 
    msg: any, 
    sessionManager: TaskSessionManager
  ) {
      const { requestId, action, selectedText, customPrompt } = msg;
      const session = await sessionManager.get();
      if (!session) {
          panel.webview.postMessage({ type: 'tai:researchResult', requestId, error: 'Not connected' });
          return;
      }

      const ac = new AbortController();
      this.trackAbortController(panel, 'research', ac);

      try {
          const result = await this.researchCtrl.handleResearchAction(session, document, {
              action,
              selectedText,
              customPrompt
          }, ac.signal);
          
          // Fix: send 'value' instead of 'content' to ensure the request promise resolves to the string content
          panel.webview.postMessage({ type: 'tai:researchResult', requestId, value: result });
      } catch (e: any) {
          panel.webview.postMessage({ type: 'tai:researchResult', requestId, error: e.message });
      }
  }

  private async handleRunImplementation(
    panel: vscode.WebviewPanel, 
    msg: any, 
    sessionManager: TaskSessionManager
  ) {
    const { requestId, prompt, settings } = msg;
    const session = await sessionManager.get();
    
    if (!session) {
        panel.webview.postMessage({ type: 'tai:implementationResult', requestId, error: 'Not connected to Jira/Backend.' });
        return;
    }

    if (!vscode.workspace.workspaceFolders?.length) {
        panel.webview.postMessage({ type: 'tai:implementationResult', requestId, error: 'No workspace open.' });
        return;
    }
    const rootUri = vscode.workspace.workspaceFolders[0].uri;

    const ac = new AbortController();
    this.trackAbortController(panel, 'implementation', ac);

    // Use ImplementationController
    await this.implCtrl.runImplementation(
        session,
        prompt,
        settings,
        (m) => panel.webview.postMessage(m),
        rootUri,
        requestId,
        ac.signal
    );
  }

  private async handleWorkspaceContext(panel: vscode.WebviewPanel, msg: any) {
      const requestId = String(msg.requestId || '');
      const root = vscode.workspace.workspaceFolders?.[0]?.uri;
      if (!root) {
          panel.webview.postMessage({ type: 'tai:workspaceContext', requestId, files: [], excludedFiles: [] });
          return;
      }

      const uris = await vscode.workspace.findFiles('**/*', '{**/.git/**,**/node_modules/**}');
      const res = buildWorkspaceFileLists(root.fsPath, uris);

      const hasContextFoldersParam = Array.isArray(msg.contextFolders);
      let contextFolders: Array<{ path: string; description?: string }> = [];

      if (hasContextFoldersParam) {
          contextFolders = (msg.contextFolders || []).filter((f: any) => f && typeof f.path === 'string');
      } else {
          const doc = this.panelDocuments.get(panel);
          if (doc) {
              const parsed = parseTaiDocument(doc.getText());
              const implFolders = parsed.doc?.implementation?.settings?.contextFolders;
              const taskFolders = parsed.doc?.task?.contextFolders;
              const fallback = Array.isArray(implFolders) && implFolders.length > 0 ? implFolders : taskFolders;
              if (Array.isArray(fallback)) {
                  contextFolders = fallback.filter((f: any) => f && typeof f.path === 'string');
              }
          }
      }

      let files = res.files;

      if (contextFolders.length > 0) {
          const deduped: Array<{ path: string; description?: string }> = [];
          const seen = new Set<string>();

          for (const folder of contextFolders) {
              const folderPath = String(folder?.path || '');
              if (!folderPath || seen.has(folderPath)) continue;
              seen.add(folderPath);
              deduped.push({ path: folderPath, description: (folder as any).description });
          }

          if (deduped.length > 0) {
              try {
                  const ctxFiles = await scanContextFiles(deduped);
                  if (ctxFiles.length > 0) {
                      const set = new Set(files);
                      ctxFiles.forEach((f) => set.add(f));
                      files = Array.from(set).sort();
                  }
              } catch (err: any) {
                  logError('Failed to scan context folders for workspace context', err);
              }
          }
      }

      panel.webview.postMessage({ type: 'tai:workspaceContext', requestId, files, excludedFiles: res.excludedFiles });
  }

  private async handleVcsState(panel: vscode.WebviewPanel, msg: any) {
      const requestId = msg.requestId;
      const state = await VcsController.instance?.getHistoryState();
      panel.webview.postMessage({ type: 'tai:vcsState', requestId, state: state || null });
  }

  private async handleVcsDiff(panel: vscode.WebviewPanel, msg: any) {
      panel.webview.postMessage({ type: 'tai:vcsDiff', requestId: msg.requestId, diffs: [] });
  }

  private async handleApplyDiffs(panel: vscode.WebviewPanel, msg: any) {
      const requestId = msg.requestId;
      const root = vscode.workspace.workspaceFolders?.[0]?.uri;
      if (!root) {
          panel.webview.postMessage({ type: 'tai:applyDiffsResult', requestId, applied: false });
          return;
      }
      try {
          const changed = await applyTaiDiffs(root, msg.diffs || []);
          if (changed.length && VcsController.instance) {
              await VcsController.instance.checkpointAiPaths(changed, msg.message || "Applied AI changes");
          }
          panel.webview.postMessage({ type: 'tai:applyDiffsResult', requestId, applied: true });
      } catch (e: any) {
          logError("Apply diffs failed", e);
          panel.webview.postMessage({ type: 'tai:applyDiffsResult', requestId, applied: false });
      }
  }

  private async handleRestoreVcsState(panel: vscode.WebviewPanel, msg: any) {
      const requestId = msg.requestId;
      const target = msg.target;
      if (VcsController.instance && target) {
          try {
              await VcsController.instance.checkout(target);
              panel.webview.postMessage({ type: 'tai:restoreVcsStateResult', requestId, restored: true });
          } catch (e) {
              logError("Restore VCS state failed", e);
              panel.webview.postMessage({ type: 'tai:restoreVcsStateResult', requestId, restored: false });
          }
      } else {
          panel.webview.postMessage({ type: 'tai:restoreVcsStateResult', requestId, restored: false });
      }
  }

  private async handleAddContextFolder(panel: vscode.WebviewPanel, msg: any) {
      const requestId = msg.requestId;
      const uris = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: true,
          title: 'Select Context Folders'
      });
      
      const folders = [];
      if (uris) {
          for (const uri of uris) {
              folders.push({
                  id: Date.now().toString() + Math.random(),
                  path: uri.fsPath,
                  description: 'External context'
              });
          }
      }
      panel.webview.postMessage({ type: 'tai:addContextFolder', requestId, result: folders });
  }

  private async handleEstimateTokens(panel: vscode.WebviewPanel, msg: any) {
      const requestId = msg.requestId;
      if (!vscode.workspace.workspaceFolders?.length) {
          panel.webview.postMessage({ type: 'tai:estimateTokens', requestId, result: null });
          return;
      }
      const rootPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
      
      // Use ImplementationController
      await this.implCtrl.estimateTokens(
          msg.prompt,
          msg.model,
          msg.files,
          msg.contextFolders,
          (m) => panel.webview.postMessage(m),
          rootPath,
          requestId
      );
  }

  private async handleAnalyze(panel: vscode.WebviewPanel, msg: any, sessionManager: TaskSessionManager) {
      const requestId = msg.requestId;
      const prompt = msg.prompt;
      
      const session = await sessionManager.get();
      if (!session) {
          panel.webview.postMessage({ type: 'tai:analyze', requestId, error: 'Not connected' });
          return;
      }

      if (!vscode.workspace.workspaceFolders?.length) {
          panel.webview.postMessage({ type: 'tai:analyze', requestId, result: [] });
          return;
      }
      const rootUri = vscode.workspace.workspaceFolders[0].uri;

      // Extract basic context
      let docTitle = 'Task';
      let docDescription = '';
      const doc = this.panelDocuments.get(panel);
      if (doc) {
          const parsed = parseTaiDocument(doc.getText());
          docTitle = parsed.doc.task.title;
          docDescription = parsed.doc.task.descriptionMd;
      }

      const parsed = doc ? parseTaiDocument(doc.getText()) : null;
      const contextFolders = parsed?.doc.implementation.settings.contextFolders || 
                             parsed?.doc.task.contextFolders || [];

      const ac = new AbortController();
      this.trackAbortController(panel, 'implementation', ac); // Share 'implementation' scope or 'analysis' scope

      // Use ImplementationController
      await this.implCtrl.analyze(
          session,
          prompt,
          contextFolders,
          (m) => panel.webview.postMessage(m),
          rootUri,
          requestId,
          docTitle,
          docDescription,
          ac.signal
      );
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'tai-webview.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'tai-webview.css'));
    const nonce = getNonce();

    return `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data: https:;">
        <link href="${styleUri}" rel="stylesheet" />
        <title>SeeCodes Task</title>
      </head>
      <body>
        <div id="root"></div>
        <script nonce="${nonce}" src="${scriptUri}"></script>
      </body>
      </html>
    `;
  }
}

function getNonce() {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
