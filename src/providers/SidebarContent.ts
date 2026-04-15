import * as vscode from 'vscode';

export function getSidebarHtml(webview: vscode.Webview, extensionUri: vscode.Uri, t: any): string {
  const mediaUri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', f));
  const secureLaunchPlaceholder =
    'vscode://eprojac.seecodes-continious-review/project/ABC/task/ABC-123?code=...';

  // Note: diffWizard.js is needed for diff logic, main.js for UI logic.
  const scripts = ['utils.js', 'diffParser.js', 'fileTree.js', 'token.js', 'diffWizard.js', 'main.js'];
  const scriptTags = scripts.map((f) => `<script src="${mediaUri(f)}"></script>`).join('\n');
  const l10nScript = `<script>window.l10n = ${JSON.stringify(t)};</script>`;
  const connectPlaceholder = String(
    t.connectPlaceholder ||
      'vscode://eprojac.seecodes-continious-review/project/ABC/task/ABC-123?code=...'
  ).replace(/([?&])(key|k)=/i, '$1code=');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${mediaUri('style.css')}" rel="stylesheet">
  <title>SeeCodes</title>
  ${l10nScript}
</head>
<body>
  <div id="app">
    <div id="connect-screen">
      <div class="container">
        <h2 style="margin-top: 0;">${t.connectTitle}</h2>
        <p style="font-size: 12px; opacity: 0.85;">${t.connectDesc}</p>
        <input id="connect-link" type="text" placeholder="${secureLaunchPlaceholder}" />
        <div class="row">
          <button id="btn-connect">${t.connectBtn}</button>
        </div>
      </div>
    </div>

    <div id="main-screen" class="hidden">
      <div class="header-row" style="display:flex; justify-content: space-between; align-items: center; padding: 5px; border-bottom: 1px solid var(--vscode-panel-border); gap: 10px;">
        <div style="font-size: 10px; opacity: 0.85; overflow:hidden; text-overflow: ellipsis; white-space: nowrap;">
          <span style="opacity:0.7;">${t.taskContext}:</span>
          <span id="ctx-project" style="margin-left: 6px;"></span>
          <span id="ctx-task" style="margin-left: 10px;"></span>
          <span id="ctx-exp" style="margin-left: 10px; opacity:0.7;"></span>
        </div>
        <div class="row" style="gap: 6px; margin: 0;">
          <button id="btn-refresh" class="secondary" style="width:auto; font-size:10px; padding:4px 8px; margin-bottom:0;">${t.refresh}</button>
          <button id="btn-disconnect" class="secondary" style="width:auto; font-size:10px; padding:4px 8px; margin-bottom:0;">${t.disconnectBtn}</button>
        </div>
      </div>

      <div class="tabs">
        <div class="tab" data-tab="jira">${t.jiraTab || 'Jira'}</div>
        <div class="tab active" data-tab="history">${t.history}</div>
        <div class="tab" data-tab="logs">${t.logs}</div>
      </div>

      <div id="tab-files" class="tab-content container">
        <div class="section sticky-top">
          <h3>${t.modeTitle}</h3>
          <div class="segmented-control">
            <input type="radio" name="fileMode" id="mode-auto" value="automatic">
            <label for="mode-auto">${t.modeAuto}</label>
            <input type="radio" name="fileMode" id="mode-semi" value="semi" checked>
            <label for="mode-semi">${t.modeSemi}</label>
            <input type="radio" name="fileMode" id="mode-manual" value="manual">
            <label for="mode-manual">${t.modeManual}</label>
          </div>
        </div>

        <div id="files-tree-wrapper">
          <div id="auto-mode-message" class="hidden" style="padding: 20px; text-align: center; opacity: 0.7;">
            ${t.autoModeMsg}
          </div>

          <div id="manual-mode-content">
            <div class="section">
              <h3>${t.context}</h3>
              <p style="font-size: 10px; opacity: 0.7; margin-bottom: 10px;">
                ${t.contextDesc}
              </p>
              <div class="token-box compact">
                <div class="token-title">${t.contextSize}</div>
                <div id="token-estimate-files" class="token-estimate">${t.estimating}</div>
              </div>
            </div>

            <div class="section">
              <h3>${t.extensions}</h3>
              <p style="font-size: 10px; opacity: 0.7; margin-bottom: 10px;">
                ${t.extensionsDesc}
              </p>
              <div id="extensions-list">${t.loading}</div>
            </div>

            <div class="section">
              <h3>${t.filesTitle}</h3>
              <div id="file-tree">${t.loading}</div>
            </div>

            <div class="section">
              <h3>${t.specialTitle}</h3>
              <p style="font-size: 10px; opacity: 0.7; margin-bottom: 10px;">
                ${t.specialDesc}
              </p>
              <div id="special-files-list">${t.loading}</div>
            </div>
          </div>
        </div>

        <details class="advanced-details" style="margin-top: 15px;">
          <summary class="advanced-summary">${t.advanced}</summary>
          <div class="advanced-content">
            <div class="section">
              <h3>${t.model}</h3>
              <select id="model-select">
                <option value="loading" disabled selected>${t.loading}</option>
              </select>
            </div>

            <div class="section">
              <h3>${t.promptTemplate}</h3>
              <select id="prompt-select">
                <option value="diff">${t.defaultEditor}</option>
                <option value="review">${t.review}</option>
                <option value="custom">${t.customEditor}</option>
              </select>
            </div>

            <div class="section">
              <h3>${t.contextFoldersTitle}</h3>
              <p style="font-size: 10px; opacity: 0.7; margin-bottom: 10px;">${t.contextFoldersDesc}</p>
              <button id="btn-add-context-folder" class="secondary" style="margin-bottom: 5px;">${t.addContextFolder}</button>
              <div id="context-folders-list" class="context-folder-list"></div>
            </div>

            <div class="section" style="margin-top: 10px;">
              <button id="btn-generate-graph" class="secondary">${t.generateGraph}</button>
            </div>
          </div>
        </details>
        
        <textarea id="prompt-input" rows="5" placeholder="${t.promptPlaceholder}" style="margin-top: 10px;"></textarea>
        
        <button id="btn-run" style="margin-top: 10px; background: var(--vscode-button-background); font-weight: 600;">${t.runAiTask}</button>
      </div>

      <div id="tab-history" class="tab-content active container">
        <div class="history-header">
          <div class="history-headline">
            <h3 style="margin:0;">${t.historyTitle}</h3>
            <p style="font-size: 10px; opacity: 0.7; margin: 4px 0 0;">${t.historyDesc}</p>
          </div>
          <div style="display:flex; gap:6px;">
             <button id="history-create" class="secondary" style="width:auto;" title="Create Manual Checkpoint">${t.historyCreate}</button>
             <button id="history-refresh" class="secondary" style="width:auto;">${t.refresh}</button>
          </div>
        </div>

        <div class="history-meta">
          <span class="history-label">${t.historyHead}:</span>
          <span id="history-head">—</span>
        </div>

        <div class="history-controls">
          <div class="history-select">
            <label>${t.historyBase}</label>
            <select id="history-base"></select>
          </div>
          <div class="history-select">
            <label>${t.historyCompare}</label>
            <select id="history-compare"></select>
          </div>
          <div class="history-actions-row">
            <button id="history-diff-btn">${t.historyDiff}</button>
            <button id="history-proposal-btn" class="secondary hidden">${t.historyProposal}</button>
          </div>
        </div>

        <div id="history-tree" class="history-tree">${t.historyNoData}</div>
        <div id="history-diff" class="history-diff"></div>
      </div>

      <div id="tab-jira" class="tab-content container">
        <div class="section">
          <h3>${t.jiraTaskStatus || 'Jira Task Status'}</h3>
          <div class="token-box" style="margin-bottom: 15px; padding: 12px; border-left: 3px solid var(--vscode-editorInfo-foreground);">
             <div class="token-title" style="margin-bottom: 8px;">${t.taskId || 'Task'}</div>
             <div id="jira-task-info" class="token-estimate" style="font-size: 14px; font-weight: bold; background: var(--vscode-editor-background); border: none;">Not connected</div>
          </div>

          <div id="jira-progress-container" class="hidden" style="margin-bottom: 15px; padding: 10px; background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px;">
             <h4 style="margin-top:0;">Current AI Readiness: <span id="jira-progress-pct" style="color: var(--vscode-terminal-ansiGreen);"></span></h4>
             
             <h5 style="margin-bottom:4px; margin-top:10px;">What's ready</h5>
             <ul id="jira-progress-ready" style="font-size: 11px; opacity: 0.8; padding-left: 15px; margin-top: 0;"></ul>
             
             <h5 style="margin-bottom:4px; margin-top:10px;">What's left</h5>
             <ul id="jira-progress-left" style="font-size: 11px; opacity: 0.8; padding-left: 15px; margin-top: 0;"></ul>
             
             <h5 style="margin-bottom:4px; margin-top:10px;">Risks</h5>
             <ul id="jira-progress-risks" style="font-size: 11px; opacity: 0.8; padding-left: 15px; margin-top: 0;"></ul>
          </div>

          <div id="jira-logs-container" class="hidden" style="margin-bottom: 15px; padding: 10px; background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px;">
             <h4 style="margin-top:0; margin-bottom:8px;">Recent Activity Logs</h4>
             <ul id="jira-local-logs" style="font-size: 10px; font-family: monospace; opacity: 0.7; padding-left: 15px; margin: 0; max-height: 150px; overflow-y: auto;"></ul>
          </div>

          <button id="btn-trigger-review" style="padding: 10px; font-weight: bold; background-color: var(--vscode-button-background); color: var(--vscode-button-foreground); border-radius: 4px; border: none; cursor: pointer;">
            <span style="display: flex; align-items: center; justify-content: center; gap: 8px;">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
              ${t.generateStatusReport || 'Generate & Submit Task Status Report'}
            </span>
          </button>
        </div>
      </div>

      <div id="tab-logs" class="tab-content">
        <div id="logs-container"></div>
      </div>
    </div>
  </div>

  ${scriptTags}
</body>
</html>`;
}
