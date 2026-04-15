(function() {
    const vscode = acquireVsCodeApi();
    const utils = window.appUtils;
    const ft = window.appFileTree;
    const tk = window.appToken;
    const t = window.l10n || {};

    const els = {
        connectScreen: utils.byId('connect-screen'),
        mainScreen: utils.byId('main-screen'),
        connectLink: utils.byId('connect-link'),
        btnConnect: utils.byId('btn-connect'),
        btnDisconnect: utils.byId('btn-disconnect'),
        btnRefresh: utils.byId('btn-refresh'),
        btnGenerateGraph: utils.byId('btn-generate-graph'),
        btnTriggerReview: utils.byId('btn-trigger-review'),
        jiraTaskInfo: utils.byId('jira-task-info'),
        jiraProgressContainer: utils.byId('jira-progress-container'),
        jiraProgressPct: utils.byId('jira-progress-pct'),
        jiraProgressReady: utils.byId('jira-progress-ready'),
        jiraProgressLeft: utils.byId('jira-progress-left'),
        jiraProgressRisks: utils.byId('jira-progress-risks'),
        jiraLogsContainer: utils.byId('jira-logs-container'),
        jiraLocalLogs: utils.byId('jira-local-logs'),
        ctxProject: utils.byId('ctx-project'),
        ctxTask: utils.byId('ctx-task'),
        ctxExp: utils.byId('ctx-exp'),
        logs: utils.byId('logs-container'),
        tree: utils.byId('file-tree'),
        exts: utils.byId('extensions-list'),
        special: utils.byId('special-files-list'),
        token: utils.byId('token-estimate'),
        tokenFiles: utils.byId('token-estimate-files'),
        runBtn: utils.byId('btn-run'),
        promptSelect: utils.byId('prompt-select'),
        modelSelect: utils.byId('model-select'),
        promptInput: utils.byId('prompt-input'),
        btnAddContextFolder: utils.byId('btn-add-context-folder'),
        contextFoldersList: utils.byId('context-folders-list'),
        radioModes: document.querySelectorAll('input[name="fileMode"]'),
        filesTreeWrapper: utils.byId('files-tree-wrapper'),
        autoModeMessage: utils.byId('auto-mode-message'),
        manualModeContent: utils.byId('manual-mode-content'),
        historyTree: utils.byId('history-tree'),
        historyHead: utils.byId('history-head'),
        historyBase: utils.byId('history-base'),
        historyCompare: utils.byId('history-compare'),
        historyDiffBtn: utils.byId('history-diff-btn'),
        historyDiff: utils.byId('history-diff'),
        historyRefresh: utils.byId('history-refresh'),
        historyCreate: utils.byId('history-create'),
        historyProposalBtn: utils.byId('history-proposal-btn'),
        tabs: document.querySelectorAll('.tab'),
        contents: document.querySelectorAll('.tab-content')
    };

    const state = {
        connected: false,
        session: null,
        fileCheckboxes: new Map(),
        fileElements: new Map(),
        fileExtByPath: new Map(),
        extFilters: new Map(),
        gitIgnoredSet: new Set(),
        allFiles: [],
        contextFolders: [],
        loadedSettings: null,
        fileMode: 'semi',
        preSelectedFiles: null,
        vcs: null,
        historySelection: { base: null, compare: null }
    };

    function setConnected(v) {
        state.connected = !!v;
        if (els.connectScreen) els.connectScreen.classList.toggle('hidden', state.connected);
        if (els.mainScreen) els.mainScreen.classList.toggle('hidden', !state.connected);
        if (els.runBtn) els.runBtn.disabled = !state.connected;
        if (els.promptInput) els.promptInput.disabled = !state.connected;
        if (els.promptSelect) els.promptSelect.disabled = !state.connected;
        if (els.modelSelect) els.modelSelect.disabled = !state.connected;
        if (els.btnAddContextFolder) els.btnAddContextFolder.disabled = !state.connected;
        if (els.btnGenerateGraph) els.btnGenerateGraph.disabled = !state.connected;
        if (els.btnTriggerReview) els.btnTriggerReview.disabled = !state.connected;
        
        if (!state.connected) {
            if (els.ctxProject) els.ctxProject.textContent = '';
            if (els.ctxTask) els.ctxTask.textContent = '';
            if (els.ctxExp) els.ctxExp.textContent = '';
        }
    }

    function updateFileModeUI() {
        const mode = state.fileMode;
        els.radioModes.forEach(r => { if (r.value === mode) r.checked = true; });
        if (mode === 'automatic') {
            els.autoModeMessage.classList.remove('hidden');
            els.manualModeContent.classList.add('hidden');
        } else {
            els.autoModeMessage.classList.add('hidden');
            els.manualModeContent.classList.remove('hidden');
            if (mode === 'manual') {
                els.filesTreeWrapper.classList.remove('disabled');
            } else if (mode === 'semi') {
                els.filesTreeWrapper.classList.add('disabled');
            }
        }
        scheduleEstimate();
    }

    els.radioModes.forEach(r => {
        r.onchange = () => {
            if (r.checked) {
                state.fileMode = r.value;
                updateFileModeUI();
            }
        };
    });

    function renderContext() {
        const s = state.session || {};
        if (els.ctxProject) els.ctxProject.textContent = `${t.projectId || 'Project'}: ${s.projectId || '—'}`;
        if (els.ctxTask) els.ctxTask.textContent = `${t.taskId || 'Task'}: ${s.taskId || '—'}`;
        if (els.ctxExp) {
            if (s.expiresAtIso) els.ctxExp.textContent = `${t.expiresAt || 'Permit expires'}: ${s.expiresAtIso}`;
            else els.ctxExp.textContent = '';
        }
    }

    function renderModels(models) {
        if (!els.modelSelect) return;
        els.modelSelect.innerHTML = '';
        if (!models || !models.length) {
            const opt = document.createElement('option');
            opt.textContent = t.loading || 'Loading...';
            els.modelSelect.appendChild(opt);
            return;
        }
        const savedModel = state.loadedSettings?.model;
        let selectedSet = false;
        models.forEach((m) => {
            const opt = document.createElement('option');
            opt.value = m.id;
            opt.textContent = `${m.name} (${utils.formatNum(m.maxContext)})`;
            opt.title = m.description || '';
            els.modelSelect.appendChild(opt);
            if (!selectedSet) {
                if (savedModel && m.id === savedModel) { opt.selected = true; selectedSet = true; }
                else if (!savedModel) {
                    if (m.id === 'strict') { opt.selected = true; selectedSet = true; }
                    else if (m.id === 'strict light' && !selectedSet) { opt.selected = true; }
                }
            }
        });
        if (!selectedSet && !savedModel && models.length > 0) {
             const hasStrict = models.some(m => m.id === 'strict');
             const hasStrictLight = models.some(m => m.id === 'strict light');
             if (hasStrict) els.modelSelect.value = 'strict';
             else if (hasStrictLight) els.modelSelect.value = 'strict light';
             else els.modelSelect.selectedIndex = 0;
        } else if (savedModel && !selectedSet) {
             els.modelSelect.selectedIndex = 0;
        }
    }
    
    function renderContextFolders() {
        if (!els.contextFoldersList) return;
        els.contextFoldersList.innerHTML = '';
        state.contextFolders.forEach((f, idx) => {
            const div = document.createElement('div');
            div.className = 'context-folder-item';
            const info = document.createElement('div');
            info.className = 'context-folder-info';
            const name = document.createElement('div');
            name.className = 'context-folder-name';
            name.textContent = f.path.split(/[/\\]/).pop() || f.path;
            name.title = f.path;
            const desc = document.createElement('div');
            desc.className = 'context-folder-desc';
            desc.textContent = f.description || '(no description)';
            desc.title = f.description || '';
            info.append(name, desc);
            const btn = document.createElement('div');
            btn.className = 'context-folder-remove';
            btn.textContent = '✕';
            btn.title = 'Remove';
            btn.onclick = () => { vscode.postMessage({ type: 'remove-context-folder', index: idx }); };
            div.append(info, btn);
            els.contextFoldersList.appendChild(div);
        });
    }

    function includedFilesList() {
        return state.allFiles.filter((f) => {
            const cb = state.fileCheckboxes.get(f);
            return cb && cb.checked && !cb.disabled;
        });
    }

    let estimateTimeout;
    function scheduleEstimate() {
        if (estimateTimeout) clearTimeout(estimateTimeout);
        estimateTimeout = setTimeout(() => {
            let included = includedFilesList();
            if (state.fileMode === 'automatic') included = [];
            else if (state.fileMode === 'semi' && !state.preSelectedFiles) included = [];
            
            const model = els.modelSelect ? els.modelSelect.value : 'strict light';
            const prompt = els.promptInput ? els.promptInput.value : '';
            const template = els.promptSelect ? els.promptSelect.value : 'diff';
            
            if (els.token) els.token.textContent = t.estimating || 'Estimating...';
            if (els.tokenFiles) els.tokenFiles.textContent = t.estimating || 'Estimating...';
            
            vscode.postMessage({
                type: 'estimate-tokens',
                prompt, model, template, includedFiles: included,
                contextFolders: state.contextFolders, mode: state.fileMode
            });
            vscode.postMessage({ type: 'save-settings', settings: { model, template } });
        }, 300); // 300ms debounce
    }

    function applyFilters() {
        state.allFiles.forEach((f) => {
            const cb = state.fileCheckboxes.get(f);
            const el = state.fileElements.get(f);
            const ext = state.fileExtByPath.get(f);
            if (!cb || !el) return;
            const visible = state.extFilters.get(ext) !== false;
            if (!visible) {
                el.classList.add('hidden-by-filter');
                cb.disabled = true;
                if (cb.checked) { cb.dataset.wasChecked = "true"; cb.checked = false; }
            } else {
                el.classList.remove('hidden-by-filter');
                cb.disabled = false;
                if (cb.dataset.wasChecked === "true") { cb.checked = true; delete cb.dataset.wasChecked; }
            }
        });
        if (ft.renderSpecialFiles) {
            ft.renderSpecialFiles(els.special, state.allFiles, state.fileCheckboxes, state.extFilters, state.gitIgnoredSet, { onFilterChange: applyFilters });
        }
        scheduleEstimate();
    }

    // --- GRAPH LAYOUT LOGIC ---
    const LANE_WIDTH = 14;
    const ROW_HEIGHT = 28;
    const DOT_R = 3.5;
    const COLORS = ['#00B3A4','#FF9800','#2196F3','#E91E63','#9C27B0','#8BC34A','#FF5722','#673AB7'];

    function getLaneColor(idx) { return COLORS[idx % COLORS.length]; }

    function calculateGraphLayout(commits) {
        const rows = [];
        let activePaths = []; // Array of { hash: string, colorIdx: number } | null
        let nextColor = 0;

        for (let i = 0; i < commits.length; i++) {
            const c = commits[i];
            
            // 1. Identify commit lane
            let laneIdx = activePaths.findIndex(p => p && p.hash === c.hash);
            let isNewTip = false;
            
            if (laneIdx === -1) {
                isNewTip = true;
                laneIdx = activePaths.indexOf(null);
                if (laneIdx === -1) { laneIdx = activePaths.length; activePaths.push(null); }
                activePaths[laneIdx] = { hash: c.hash, colorIdx: nextColor++ };
            }
            const myPath = activePaths[laneIdx];
            
            // 2. Identify merges
            const merges = [];
            activePaths.forEach((p, idx) => {
                if (p && p.hash === c.hash && idx !== laneIdx) {
                    merges.push({ from: idx, colorIdx: p.colorIdx });
                    activePaths[idx] = null;
                }
            });

            // 3. Render pass-throughs (for this row)
            const passThroughs = activePaths.map((p, idx) => {
                if (p && idx !== laneIdx) return { lane: idx, colorIdx: p.colorIdx };
                return null;
            }).filter(x => x);

            // 4. Update for parents (next row)
            const parents = c.parents || [];
            const edges = [];
            if (parents.length > 0) {
                const p0 = parents[0];
                activePaths[laneIdx] = { hash: p0, colorIdx: myPath.colorIdx };
                for (let j = 1; j < parents.length; j++) {
                    const pj = parents[j];
                    let existing = activePaths.findIndex(p => p && p.hash === pj);
                    if (existing !== -1) {
                        edges.push({ to: existing, colorIdx: activePaths[existing].colorIdx });
                    } else {
                        let newLane = activePaths.indexOf(null);
                        if (newLane === -1) { newLane = activePaths.length; activePaths.push(null); }
                        activePaths[newLane] = { hash: pj, colorIdx: nextColor++ };
                        edges.push({ to: newLane, colorIdx: activePaths[newLane].colorIdx });
                    }
                }
            } else {
                activePaths[laneIdx] = null;
            }

            // Trim nulls
            while (activePaths.length > 0 && activePaths[activePaths.length - 1] === null) activePaths.pop();

            rows.push({
                commit: c,
                node: { lane: laneIdx, colorIdx: myPath.colorIdx, isNewTip, merges },
                edges,
                passThroughs,
                maxLane: activePaths.length // approx
            });
        }
        return rows;
    }

    function renderGraphRowSvg(layout) {
        const h = ROW_HEIGHT;
        const w = Math.max((layout.maxLane + 1) * LANE_WIDTH, (layout.node.lane + 2) * LANE_WIDTH);
        const center = (layout.node.lane * LANE_WIDTH) + (LANE_WIDTH / 2);
        const nodeColor = getLaneColor(layout.node.colorIdx);
        let paths = [];

        // Pass-throughs
        layout.passThroughs.forEach(pt => {
            const x = (pt.lane * LANE_WIDTH) + (LANE_WIDTH / 2);
            paths.push(`<path d="M ${x} 0 L ${x} ${h}" stroke="${getLaneColor(pt.colorIdx)}" stroke-width="1.5" fill="none" />`);
        });

        // Incoming Merges
        layout.node.merges.forEach(m => {
            const mx = (m.from * LANE_WIDTH) + (LANE_WIDTH / 2);
            paths.push(`<path d="M ${mx} 0 C ${mx} ${h/2}, ${center} 0, ${center} ${h/2}" stroke="${getLaneColor(m.colorIdx)}" stroke-width="1.5" fill="none" />`);
        });

        // Incoming Main (if not tip)
        if (!layout.node.isNewTip) {
            paths.push(`<path d="M ${center} 0 L ${center} ${h/2}" stroke="${nodeColor}" stroke-width="1.5" fill="none" />`);
        }

        // Outgoing Main
        if (layout.commit.parents && layout.commit.parents.length > 0) {
             paths.push(`<path d="M ${center} ${h/2} L ${center} ${h}" stroke="${nodeColor}" stroke-width="1.5" fill="none" />`);
        }

        // Outgoing Forks
        layout.edges.forEach(e => {
            const ex = (e.to * LANE_WIDTH) + (LANE_WIDTH / 2);
            paths.push(`<path d="M ${center} ${h/2} C ${center} ${h}, ${ex} ${h/2}, ${ex} ${h}" stroke="${getLaneColor(e.colorIdx)}" stroke-width="1.5" fill="none" />`);
        });

        // Node
        paths.push(`<circle cx="${center}" cy="${h/2}" r="${DOT_R}" fill="${nodeColor}" stroke="#1e1e1e" stroke-width="1" />`);

        return `<svg class="history-graph-svg" style="width: ${w}px; height: ${h}px;">${paths.join('')}</svg>`;
    }

    function renderHistoryState() {
        if (!els.historyTree) return;
        const vcs = state.vcs;
        if (!vcs || !Array.isArray(vcs.commits) || vcs.commits.length === 0) {
            els.historyTree.textContent = t.historyNoData || 'No checkpoints yet.';
            return;
        }

        const commits = vcs.commits; // already sorted
        const headCommit = vcs.head?.commit || null;

        if (els.historyHead) {
            if (vcs.head) {
                const shortHash = headCommit ? headCommit.slice(0, 7) : '—';
                els.historyHead.textContent = `${vcs.head.value} @ ${shortHash}`;
            } else els.historyHead.textContent = '—';
        }

        if (els.historyProposalBtn) {
            els.historyProposalBtn.classList.toggle('hidden', !vcs.proposal);
        }

        const baseSel = state.historySelection.base || headCommit || commits[0].hash;
        const compareSel = state.historySelection.compare || headCommit || commits[0].hash;
        populateHistorySelect(els.historyBase, commits, baseSel);
        populateHistorySelect(els.historyCompare, commits, compareSel);
        state.historySelection.base = els.historyBase ? els.historyBase.value : baseSel;
        state.historySelection.compare = els.historyCompare ? els.historyCompare.value : compareSel;

        const layoutRows = calculateGraphLayout(commits);
        
        els.historyTree.innerHTML = '';
        const container = document.createElement('div');
        container.className = 'history-list';

        layoutRows.forEach(row => {
            const commit = row.commit;
            const div = document.createElement('div');
            div.className = 'history-row';
            
            const graphCell = document.createElement('div');
            graphCell.className = 'history-graph-cell';
            graphCell.style.width = `${(row.maxLane + 1) * LANE_WIDTH}px`;
            graphCell.innerHTML = renderGraphRowSvg(row);
            
            const contentCell = document.createElement('div');
            contentCell.className = 'history-content-cell';
            contentCell.onclick = () => div.classList.toggle('expanded');

            // Header
            const header = document.createElement('div');
            header.className = 'history-item-header';
            
            const hashSpan = document.createElement('span');
            hashSpan.className = 'history-mini-hash';
            hashSpan.textContent = commit.hash.slice(0, 7);
            
            const msgSpan = document.createElement('span');
            msgSpan.className = 'history-item-msg';
            msgSpan.textContent = commit.message || '(no message)';
            
            header.append(hashSpan, msgSpan);
            
            if (commit.stats) {
                const statsSpan = document.createElement('span');
                statsSpan.className = 'history-stats';
                const added = commit.stats.added || 0;
                const deleted = commit.stats.deleted || 0;
                const parts = [];
                if (added > 0) parts.push(`+${added}`);
                if (deleted > 0) parts.push(`-${deleted}`);
                if (parts.length > 0) {
                    statsSpan.textContent = `(${parts.join(', ')})`;
                    if (added > 0) statsSpan.style.color = 'var(--vscode-gitDecoration-addedResourceForeground)';
                    else if (deleted > 0) statsSpan.style.color = 'var(--vscode-gitDecoration-deletedResourceForeground)';
                } else if (commit.stats.files > 0) {
                    statsSpan.textContent = `(${commit.stats.files} files)`;
                }
                header.append(statsSpan);
            }

            const checkoutBtn = document.createElement('button');
            checkoutBtn.className = 'history-checkout-btn';
            checkoutBtn.innerHTML = '&#8617;'; 
            checkoutBtn.title = t.historyCheckout || 'Checkout';
            checkoutBtn.onclick = (e) => {
                e.stopPropagation();
                vscode.postMessage({ type: 'vcs:checkout', target: commit.hash });
            };
            header.appendChild(checkoutBtn);

            // Details
            const details = document.createElement('div');
            details.className = 'history-item-details';
            
            const metaDiv = document.createElement('div');
            metaDiv.className = 'history-item-meta';
            metaDiv.textContent = `${commit.actor || 'user'} • ${new Date(commit.timestamp).toLocaleString()}`;
            details.appendChild(metaDiv);

            const actionsBar = document.createElement('div');
            actionsBar.className = 'history-actions-bar';
            const baseBtn = document.createElement('button');
            baseBtn.textContent = 'Base';
            baseBtn.onclick = (e) => {
                e.stopPropagation();
                state.historySelection.base = commit.hash;
                if (els.historyBase) els.historyBase.value = commit.hash;
            };
            const compareBtn = document.createElement('button');
            compareBtn.textContent = 'Compare';
            compareBtn.onclick = (e) => {
                e.stopPropagation();
                state.historySelection.compare = commit.hash;
                if (els.historyCompare) els.historyCompare.value = commit.hash;
            };
            actionsBar.append(baseBtn, compareBtn);
            details.appendChild(actionsBar);

            contentCell.append(header, details);
            div.append(graphCell, contentCell);
            container.appendChild(div);
        });

        els.historyTree.appendChild(container);
    }

    function requestHistory() { vscode.postMessage({ type: 'vcs:getHistory' }); }
    function populateHistorySelect(selectEl, commits, selectedHash) {
        if (!selectEl) return;
        selectEl.innerHTML = '';
        if (!commits || commits.length === 0) {
            const opt = document.createElement('option');
            opt.textContent = t.historyNoData || 'No checkpoints yet.';
            opt.value = '';
            selectEl.appendChild(opt);
            return;
        }
        commits.forEach((c) => {
            const opt = document.createElement('option');
            opt.value = c.hash;
            opt.textContent = `${c.hash.slice(0, 7)} • ${c.message || ''}`;
            selectEl.appendChild(opt);
        });
        if (selectedHash && commits.some(c => c.hash === selectedHash)) selectEl.value = selectedHash;
        else if (commits.length > 0) selectEl.value = commits[0].hash;
    }
    
    function renderHistoryDiff(diffText) {
        if(!els.historyDiff) return;
        els.historyDiff.textContent = diffText || t.historyNoData || 'No difference.';
    }

    function switchToTab(tabName) {
        els.tabs.forEach(x => x.classList.remove('active'));
        els.contents.forEach(x => x.classList.remove('active'));
        document.querySelector(`[data-tab="${tabName}"]`)?.classList.add('active');
        utils.byId(`tab-${tabName}`)?.classList.add('active');
        if (tabName === 'history') requestHistory();
    }

    function runTask(modeOverride) {
        const prompt = (els.promptInput ? els.promptInput.value : '').trim();
        if (!prompt) { utils.log(els.logs, t.errorNoPrompt || 'Please enter a prompt.', 'error'); return; }
        const model = els.modelSelect ? els.modelSelect.value : 'strict light';
        const template = els.promptSelect ? els.promptSelect.value : 'diff';
        const mode = modeOverride || state.fileMode;
        const included = includedFilesList();
        switchToTab('logs');
        utils.log(els.logs, t.startingTask || 'Starting task...');
        vscode.postMessage({ type: 'run-task', prompt, model, template, includedFiles: included, contextFolders: state.contextFolders, mode: mode });
    }

    els.tabs.forEach(tab => { tab.onclick = () => switchToTab(tab.dataset.tab); });
    if (els.btnConnect) els.btnConnect.onclick = () => { vscode.postMessage({ type: 'connect', link: els.connectLink ? String(els.connectLink.value).trim() : '' }); };
    if (els.btnDisconnect) els.btnDisconnect.onclick = () => vscode.postMessage({ type: 'disconnect' });
    if (els.btnRefresh) els.btnRefresh.onclick = () => vscode.postMessage({ type: 'refresh' });
    
    if (els.btnAddContextFolder) els.btnAddContextFolder.onclick = () => {
        vscode.postMessage({ type: 'add-context-folder' });
    };

    if (els.btnGenerateGraph) els.btnGenerateGraph.onclick = () => {
        switchToTab('logs');
        utils.log(els.logs, 'Generating code graph...', 'info');
        vscode.postMessage({ type: 'generate-codegraph' });
    };

    if (els.btnTriggerReview) {
        els.btnTriggerReview.onclick = () => {
            switchToTab('logs');
            utils.log(els.logs, 'Triggering manual task review...', 'info');
            vscode.postMessage({ type: 'trigger-review' });
        };
    }

    if (els.historyRefresh) els.historyRefresh.onclick = () => requestHistory();
    if (els.historyCreate) els.historyCreate.onclick = () => { const m = window.prompt('Message:', 'Manual Checkpoint'); if(m) vscode.postMessage({ type: 'vcs:checkpoint', message: m }); };
    if (els.historyBase) els.historyBase.onchange = () => { state.historySelection.base = els.historyBase.value; };
    if (els.historyCompare) els.historyCompare.onchange = () => { state.historySelection.compare = els.historyCompare.value; };
    if (els.historyDiffBtn) els.historyDiffBtn.onclick = () => {
        const b = els.historyBase ? els.historyBase.value : '';
        const c = els.historyCompare ? els.historyCompare.value : '';
        if(!b || !c) { renderHistoryDiff(t.historyNoData); return; }
        vscode.postMessage({ type: 'vcs:diff', base: b, compare: c });
    };
    if (els.historyProposalBtn) els.historyProposalBtn.onclick = () => {
        if (!state.vcs || !state.vcs.proposal || !state.vcs.head?.commit) return;
        const b = state.vcs.head.commit; const c = state.vcs.proposal;
        state.historySelection.base = b; state.historySelection.compare = c;
        renderHistoryState();
        vscode.postMessage({ type: 'vcs:diff', base: b, compare: c });
    };
    if (els.promptInput) els.promptInput.oninput = scheduleEstimate;
    if (els.modelSelect) els.modelSelect.onchange = scheduleEstimate;
    if (els.promptSelect) els.promptSelect.onchange = scheduleEstimate;
    if (els.runBtn) els.runBtn.onclick = () => runTask(null);

    // Initial state
    setConnected(false);
    updateFileModeUI();
    
    // Signal readiness
    vscode.postMessage({ type: 'webview-ready' });
    requestHistory();

    window.addEventListener('message', (event) => {
        const msg = event.data || {};
        switch (msg.type) {
            case 'session-status':
                const v = msg.value || {};
                state.session = v.connected ? v : null;
                setConnected(!!v.connected);
                if (v.connected) { 
                    renderContext(); 
                    vscode.postMessage({ type: 'get-files' }); 
                    if (els.jiraTaskInfo) els.jiraTaskInfo.textContent = `${v.projectId} / ${v.taskId}`;
                } else {
                    if (els.jiraTaskInfo) els.jiraTaskInfo.textContent = 'Not connected';
                }
                break;
            case 'settings':
                state.loadedSettings = msg.value || {};
                if (state.loadedSettings.template && els.promptSelect) els.promptSelect.value = state.loadedSettings.template;
                if (Array.isArray(state.loadedSettings.contextFolders)) { state.contextFolders = state.loadedSettings.contextFolders; renderContextFolders(); }
                break;
            case 'models-list': renderModels(msg.value || []); break;
            case 'files':
                state.allFiles = (msg.value && msg.value.files) ? msg.value.files : [];
                state.gitIgnoredSet = new Set((msg.value && msg.value.meta && msg.value.meta.gitIgnored) ? msg.value.meta.gitIgnored : []);
                ft.renderFileTree(els.tree, state.allFiles, state, { onFileChange: scheduleEstimate, onFolderChange: scheduleEstimate });
                ft.renderExtensionFilters(els.exts, state.allFiles, state, { onFilterChange: applyFilters });
                applyFilters();
                break;
            case 'context-folders': state.contextFolders = msg.value || []; renderContextFolders(); scheduleEstimate(); break;
            case 'token-estimate': 
                if (msg.error) {
                    if (els.token) els.token.textContent = 'Error calculating tokens';
                    utils.log(els.logs, `Token estimate error: ${msg.error}`, 'error');
                } else {
                    tk.renderEstimate(els.token, msg.value); 
                    tk.renderEstimate(els.tokenFiles, msg.value); 
                }
                break;
            case 'analyzed-files':
                state.preSelectedFiles = new Set(msg.files || []);
                if(!state.expandedPaths) state.expandedPaths = new Set();
                state.expandedPaths.clear();
                (msg.files||[]).forEach(f => {
                   const p = f.split('/'); for(let i=0;i<p.length-1;i++) state.expandedPaths.add(p.slice(0,i+1).join('/'));
                });
                ft.renderFileTree(els.tree, state.allFiles, state, { onFileChange: scheduleEstimate, onFolderChange: scheduleEstimate });
                applyFilters();
                state.preSelectedFiles = null;
                switchToTab('files');
                els.filesTreeWrapper.classList.remove('disabled');
                utils.log(els.logs, `AI selected ${msg.files.length} files.`);
                scheduleEstimate();
                break;
            case 'progress-data':
                const pd = msg.value || {};
                const prog = pd.progress;
                const logs = pd.localLogs || [];
                
                if (prog && els.jiraProgressContainer) {
                    els.jiraProgressContainer.classList.remove('hidden');
                    if (els.jiraProgressPct) els.jiraProgressPct.textContent = `${prog.progress || '0%'} (${prog.confidence || 'Medium'} Confidence)`;
                    
                    const renderList = (el, items) => {
                        if (!el) return;
                        el.innerHTML = '';
                        (items || []).forEach(item => {
                            const li = document.createElement('li');
                            li.textContent = item;
                            el.appendChild(li);
                        });
                        if (!items || items.length === 0) {
                            const li = document.createElement('li');
                            li.textContent = 'None';
                            el.appendChild(li);
                        }
                    };
                    
                    renderList(els.jiraProgressReady, prog.ready);
                    renderList(els.jiraProgressLeft, prog.left);
                    renderList(els.jiraProgressRisks, prog.risks);
                } else if (els.jiraProgressContainer) {
                    els.jiraProgressContainer.classList.add('hidden');
                }
                
                if (logs.length > 0 && els.jiraLogsContainer) {
                    els.jiraLogsContainer.classList.remove('hidden');
                    if (els.jiraLocalLogs) {
                        els.jiraLocalLogs.innerHTML = '';
                        [...logs].reverse().forEach(l => {
                            const li = document.createElement('li');
                            li.textContent = l;
                            li.style.marginBottom = '4px';
                            els.jiraLocalLogs.appendChild(li);
                        });
                    }
                } else if (els.jiraLogsContainer) {
                    els.jiraLogsContainer.classList.add('hidden');
                }
                break;
            case 'log': utils.log(els.logs, msg.value, msg.level); break;
            case 'diff-result': vscode.postMessage({ type: 'openDiffView', diffText: msg.value.diffText, title: t.taskChanges || 'Task Changes', taskId: msg.value.taskId, prompt: msg.value.prompt }); break;
            case 'vcs:state': state.vcs = msg.value || null; renderHistoryState(); break;
            case 'vcs:diffResult': renderHistoryDiff(msg.diffText || ''); break;
            case 'vcs:error': renderHistoryDiff(`Error: ${msg.error}`); break;
            case 'error': utils.log(els.logs, msg.value, 'error'); break;
        }
    });
})();
