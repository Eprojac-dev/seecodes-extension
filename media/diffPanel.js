(function () {
    const vscode = acquireVsCodeApi();
    const parse = window.parseUnifiedDiff;

    let currentDiffText = '';
    let diffModel = { files: [] };

    let validationModel = { files: {} };
    let rebaseInfo = null;
    let workspaceComparison = { files: {}, generatedAt: 0, baselineCapturedAt: 0 };

    let selectedFileKey = null;

    let currentTaskId = null;
    let currentPrompt = null;

    window.addEventListener('message', (e) => {
        const msg = e.data;

        if (msg.type === 'diffWizardState') {
            const state = msg.value || { files: {} };
            workspaceComparison = state;
            currentTaskId = msg.taskId;
            currentPrompt = msg.taskPrompt;

            // Reconstruct diffModel from the comparison files for the UI
            const fileKeys = Object.keys(state.files || {});
            const newFiles = fileKeys.map(k => {
                const f = state.files[k];
                return {
                    key: f.key,
                    path: f.path,
                    status: f.status,
                    isBinary: f.status === 'binary',
                    // Use the synthetic hunks (Current -> Expected) as the 'hunks' for the UI
                    hunks: f.currentToExpectedHunks || []
                };
            });
            
            // Sort files by path for consistent tree view
            newFiles.sort((a, b) => (a.path || '').localeCompare(b.path || ''));
            
            diffModel = { files: newFiles };
            
            ensureSelectedFileKey();
            render();
            return;
        }

        if (msg.type === 'setDiff') {
            currentDiffText = String(msg.diffText || '');
            // Capture metadata
            currentTaskId = msg.taskId;
            currentPrompt = msg.prompt;

            let parsed = null;
            try {
                parsed = parse(currentDiffText);
            } catch (err) {
                parsed = { files: [] };
                console.error('Failed to parse diff:', err);
            }

            if (Array.isArray(parsed)) {
                diffModel = { files: parsed };
            } else if (parsed && Array.isArray(parsed.files)) {
                diffModel = parsed;
            } else {
                diffModel = { files: [] };
            }

            ensureSelectedFileKey();
            render();
            return;
        }

        if (msg.type === 'setValidation') {
            validationModel = msg.validation || { files: {} };
            render();
            return;
        }

        if (msg.type === 'setRebaseInfo') {
            rebaseInfo = msg.info || null;
            render();
            return;
        }

        if (msg.type === 'setWorkspaceComparison') {
            workspaceComparison = msg.comparison || { files: {}, generatedAt: 0, baselineCapturedAt: 0 };
            render();
            return;
        }
    });

    function requestRefresh() {
        vscode.postMessage({ type: 'diffWizardRefreshRequest' });
    }
    window.addEventListener('focus', () => requestRefresh());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') requestRefresh();
    });

    function getValidationForFile(fileKey) {
        return validationModel?.files?.[fileKey] || null;
    }

    function getValidationForHunk(fileKey, hunkIndex) {
        const fv = getValidationForFile(fileKey);
        if (!fv || !Array.isArray(fv.hunks)) return null;
        return fv.hunks[hunkIndex] || null;
    }

    function isHunkSelectable(fileKey, hunkIndex) {
        const hv = getValidationForHunk(fileKey, hunkIndex);
        if (!hv) return true; 
        const st = String(hv.status || '');
        if (st === 'conflict' || st === 'unanchored' || st === 'binary') return false;
        if (st === 'already_applied') return false; 
        return true;
    }

    function getSelectedFile() {
        if (!diffModel.files.length) return null;
        const found = diffModel.files.find((f) => f.key === selectedFileKey);
        return found || diffModel.files[0];
    }

    function ensureSelectedFileKey() {
        if (!diffModel.files.length) {
            selectedFileKey = null;
            return;
        }
        if (!selectedFileKey || !diffModel.files.some((f) => f.key === selectedFileKey)) {
            selectedFileKey = diffModel.files[0].key;
        }
    }

    // --- Action Handlers (Instant Apply/Decline) ---

    function acceptHunk(fileKey, hunkIndex) {
        if (!isHunkSelectable(fileKey, hunkIndex)) return;
        vscode.postMessage({
            type: 'acceptHunk',
            fileKey,
            hunkIndex
        });
    }

    function declineHunk(fileKey, hunkIndex) {
        vscode.postMessage({
            type: 'declineHunk',
            fileKey,
            hunkIndex
        });
    }

    function acceptFile(fileKey) {
        vscode.postMessage({
            type: 'acceptFile',
            fileKey
        });
    }

    function declineFile(fileKey) {
        vscode.postMessage({
            type: 'declineFile',
            fileKey
        });
    }

    function acceptAll() {
        vscode.postMessage({ type: 'acceptAll' });
    }
    
    function cancel() {
        vscode.postMessage({ type: 'diffWizardCancel' });
    }

    function getTotals() {
        let totalFiles = diffModel.files.length;
        let totalHunks = 0;

        for (const f of diffModel.files) {
            const hunks = f.hunks || [];
            totalHunks += hunks.length;
        }
        return { totalFiles, totalHunks };
    }

    function buildTreeModel(files) {
        const root = { name: '', isFile: false, children: new Map(), fileKey: null };
        for (const f of files) {
            const parts = String(f.path || 'UNKNOWN').split('/').filter(Boolean);
            let cur = root;
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                const isLeaf = i === parts.length - 1;
                if (!cur.children.has(part)) {
                    cur.children.set(part, {
                        name: part,
                        isFile: isLeaf,
                        children: new Map(),
                        fileKey: isLeaf ? f.key : null
                    });
                }
                const next = cur.children.get(part);
                if (!isLeaf) {
                    next.isFile = false;
                    next.fileKey = null;
                } else {
                    next.isFile = true;
                    next.fileKey = f.key;
                }
                cur = next;
            }
        }
        return root;
    }

    function nodeFileCounts(node) {
        if (node.isFile) return 1;
        let count = 0;
        for (const child of node.children.values()) count += nodeFileCounts(child);
        return count;
    }

    function isDriftState(state) {
        return state === 'workspace_modified_since_open' || state === 'expected_build_had_skips';
    }

    function renderTreeNode(node, depth) {
        const li = document.createElement('li');
        if (node.isFile) {
            li.className = 'file-node';
            const file = diffModel.files.find((f) => f.key === node.fileKey);
            const entry = document.createElement('div');
            entry.className = 'diff-tree-file';
            entry.setAttribute('role', 'button');
            const isSelected = node.fileKey === selectedFileKey;
            if (isSelected) entry.classList.add('selected');
            
            if (file?.isBinary || file?.status === 'binary') {
                entry.classList.add('is-binary');
            }
            
            const cmp = workspaceComparison?.files?.[node.fileKey];
            if (cmp && isDriftState(cmp.state)) {
                entry.classList.add('has-drift');
                entry.title = cmp.note || 'Workspace differs from baseline / expected build had skips';
            }
            entry.onclick = () => {
                selectedFileKey = node.fileKey;
                render();
            };
            const left = document.createElement('div');
            left.className = 'diff-tree-file-left';
            const statusBadge = document.createElement('span');
            statusBadge.className = `diff-file-status status-${file?.status || 'unknown'}`;
            statusBadge.textContent =
                file?.status === 'added' ? 'A' :
                file?.status === 'deleted' ? 'D' :
                file?.status === 'renamed' ? 'R' :
                file?.status === 'binary' ? 'B' : 'M';
            const name = document.createElement('span');
            name.className = 'diff-tree-file-name';
            name.textContent = node.name;
            name.title = file?.path || node.name;
            left.append(statusBadge, name);
            const right = document.createElement('div');
            right.className = 'diff-tree-file-right';
            const meta = document.createElement('span');
            meta.className = 'diff-tree-file-meta';
            if (file?.isBinary || file?.status === 'binary') {
                meta.textContent = 'binary';
            } else {
                const total = (file?.hunks || []).length;
                const drift = cmp && isDriftState(cmp.state) ? ' • drift' : '';
                meta.textContent = `${total} hunks${drift}`;
            }
            right.appendChild(meta);
            entry.append(left, right);
            li.appendChild(entry);
            return li;
        }
        li.className = 'folder-node';
        const details = document.createElement('details');
        details.open = depth <= 1;
        const summary = document.createElement('summary');
        summary.className = 'folder-summary';
        const icon = document.createElement('span');
        icon.className = 'folder-icon';
        const name = document.createElement('span');
        name.className = 'folder-name';
        name.textContent = node.name || '(root)';
        const count = document.createElement('span');
        count.className = 'diff-folder-count';
        count.textContent = `${nodeFileCounts(node)}`;
        summary.append(icon, name, count);
        const ul = document.createElement('ul');
        ul.className = 'file-sublist';
        const keys = Array.from(node.children.keys()).sort((a, b) => {
            const na = node.children.get(a);
            const nb = node.children.get(b);
            if (na.isFile !== nb.isFile) return na.isFile ? 1 : -1;
            return a.localeCompare(b);
        });
        for (const k of keys) {
            ul.appendChild(renderTreeNode(node.children.get(k), depth + 1));
        }
        details.append(summary, ul);
        li.appendChild(details);
        return li;
    }

    function parseUnifiedHeader(header) {
        const h = String(header || '');
        const m = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(h);
        if (!m) return null;
        return {
            oldStart: Number(m[1]),
            oldLines: Number(m[2] || 1),
            newStart: Number(m[3]),
            newLines: Number(m[4] || 1),
        };
    }

    function countHunkChanges(lines) {
        let added = 0;
        let removed = 0;
        for (const raw of lines || []) {
            if (!raw || raw[0] === '\\') continue;
            if (raw[0] === '+') added++;
            if (raw[0] === '-') removed++;
        }
        return { added, removed };
    }

    function renderDiffLine(rawLine) {
        const raw = String(rawLine ?? '');
        const row = document.createElement('div');
        row.className = 'diff-line';
        if (raw.startsWith('\\')) {
            row.classList.add('diff-meta');
            row.textContent = raw;
            return row;
        }
        const prefix = raw.length ? raw[0] : '';
        let text = raw;
        let label = '';
        if (prefix === '+') {
            row.classList.add('diff-add');
            text = raw.slice(1);
            label = 'ADD';
        } else if (prefix === '-') {
            row.classList.add('diff-del');
            text = raw.slice(1);
            label = 'REMOVE';
        } else if (prefix === ' ') {
            row.classList.add('diff-ctx');
            text = raw.slice(1);
            label = '';
        } else {
            row.classList.add('diff-ctx');
            text = raw;
            label = '';
        }
        const lab = document.createElement('span');
        lab.className = 'diff-prefix';
        lab.textContent = label ? `${label}: ` : '';
        const content = document.createElement('span');
        content.className = 'diff-text';
        content.textContent = text;
        row.append(lab, content);
        return row;
    }

    function statusBadgeForHunk(fileKey, hIdx) {
        const hv = getValidationForHunk(fileKey, hIdx);
        if (!hv) return null;
        const st = String(hv.status || '');
        const badge = document.createElement('span');
        badge.className = `diff-hunk-badge badge-${st}`;
        if (st === 'clean') badge.textContent = 'clean';
        else if (st === 'offset') badge.textContent = 'offset';
        else if (st === 'fuzz') badge.textContent = 'fuzz';
        else if (st === 'already_applied') badge.textContent = 'already';
        else if (st === 'unanchored') badge.textContent = 'unanchored';
        else if (st === 'conflict') badge.textContent = 'conflict';
        else badge.textContent = st || 'unknown';
        const parts = [];
        if (hv.details) parts.push(hv.details);
        if (hv.fuzz) parts.push(`trim: -${hv.fuzz.leading} lead ctx, -${hv.fuzz.trailing} trail ctx`);
        if (hv.foundStart && (st === 'offset' || st === 'already_applied' || st === 'fuzz')) {
            parts.push(`found at line ${hv.foundStart}`);
        }
        if (hv.expectedStart) parts.push(`expected line ${hv.expectedStart}`);
        if (parts.length) badge.title = parts.join(' • ');
        return badge;
    }

    function renderRebaseNote() {
        if (!rebaseInfo) return '';
        const parts = [];
        if (rebaseInfo.rebasedHunks) parts.push(`${rebaseInfo.rebasedHunks} rebased`);
        if (rebaseInfo.offsetHunks) parts.push(`${rebaseInfo.offsetHunks} offset`);
        if (rebaseInfo.fuzzHunks) parts.push(`${rebaseInfo.fuzzHunks} fuzz`);
        if (rebaseInfo.alreadyAppliedHunks) parts.push(`${rebaseInfo.alreadyAppliedHunks} already`);
        if (rebaseInfo.conflictHunks) parts.push(`${rebaseInfo.conflictHunks} conflict`);
        if (rebaseInfo.unanchoredHunks) parts.push(`${rebaseInfo.unanchoredHunks} unanchored`);
        if (!parts.length) return '';
        const total = Number(rebaseInfo.hunks || 0);
        const bytes = (typeof rebaseInfo.originalBytes === 'number' && typeof rebaseInfo.rebasedBytes === 'number')
            ? ` • ${rebaseInfo.originalBytes}B→${rebaseInfo.rebasedBytes}B`
            : '';
        return `<div class="diff-sidebar-note" title="This diff was re-anchored against your current workspace files.">
            Updated diff: ${parts.join(', ')} / ${total} hunks${bytes}
        </div>`;
    }

    function comparisonStateLabel(st) {
        if (st === 'current_matches_expected') return 'current == expected';
        if (st === 'current_matches_baseline') return 'current == baseline';
        if (st === 'expected_build_had_skips') return 'expected build had skips';
        if (st === 'workspace_modified_since_open') return 'workspace drift';
        return st || 'unknown';
    }

    function buildHunkTitleNode(h, idx) {
        const wrap = document.createElement('div');
        wrap.className = 'diff-hunk-title';
        const prefix = document.createElement('span');
        prefix.textContent = `Hunk ${idx + 1} • `;
        wrap.appendChild(prefix);
        const hdr = parseUnifiedHeader(h.header);
        if (hdr) {
            const coords = document.createElement('span');
            coords.className = 'diff-hunk-coords';
            const oldSpan = document.createElement('span');
            oldSpan.className = 'diff-hunk-coord-old';
            oldSpan.textContent = `-${hdr.oldStart},${hdr.oldLines}`;
            const newSpan = document.createElement('span');
            newSpan.className = 'diff-hunk-coord-new';
            newSpan.textContent = `+${hdr.newStart},${hdr.newLines}`;
            coords.append(oldSpan, document.createTextNode(' '), newSpan);
            wrap.appendChild(coords);
        } else if (h.header) {
            const raw = document.createElement('span');
            raw.className = 'diff-hunk-coords';
            raw.textContent = String(h.header || '').replaceAll('@@', '').trim();
            wrap.appendChild(raw);
        }
        const { added, removed } = countHunkChanges(h.lines || []);
        const stats = document.createElement('span');
        stats.className = 'diff-hunk-stats';
        const addSpan = document.createElement('span');
        addSpan.className = 'diff-hunk-stat-add';
        addSpan.textContent = `+${added}`;
        const delSpan = document.createElement('span');
        delSpan.className = 'diff-hunk-stat-del';
        delSpan.textContent = `-${removed}`;
        stats.append(addSpan, document.createTextNode(' '), delSpan);
        wrap.appendChild(document.createTextNode(' • '));
        wrap.appendChild(stats);
        return wrap;
    }

    function renderDiffHunksBlock(fileKey, hunksArr, emptyText) {
        const wrap = document.createElement('div');
        wrap.className = 'diff-hunks';
        if (!hunksArr || hunksArr.length === 0) {
            const msg = document.createElement('div');
            msg.className = 'diff-empty';
            msg.textContent = emptyText || 'No differences.';
            wrap.appendChild(msg);
            return wrap;
        }
        
        // Check if we are rendering the main diff model or the comparison preview
        // For comparison view, hunksArr comes from comparison model.
        // We match indices.
        
        hunksArr.forEach((h, idx) => {
            const card = document.createElement('div');
            card.className = 'diff-hunk';
            
            const hv = getValidationForHunk(fileKey, idx);
            const st = String(hv?.status || '');
            if (st === 'conflict') card.classList.add('hunk-conflict');
            if (st === 'unanchored') card.classList.add('hunk-unanchored');
            if (st === 'already_applied') card.classList.add('hunk-already');
            
            const hHeader = document.createElement('div');
            hHeader.className = 'diff-hunk-header';
            const leftWrap = document.createElement('div');
            leftWrap.className = 'diff-hunk-left';
            leftWrap.appendChild(buildHunkTitleNode(h, idx));
            const meta = document.createElement('div');
            meta.className = 'diff-hunk-subtitle';
            const hdr = parseUnifiedHeader(h.header);
            if (hdr) {
                meta.textContent = `Current @${hdr.oldStart} (${hdr.oldLines} line(s)) → Expected @${hdr.newStart} (${hdr.newLines} line(s))`;
            } else {
                meta.textContent = 'Preview hunk';
            }
            leftWrap.appendChild(meta);
            const rightWrap = document.createElement('div');
            rightWrap.className = 'diff-hunk-right';
            const badge = statusBadgeForHunk(fileKey, idx);
            if (badge) rightWrap.appendChild(badge);
            
            // ACTION BUTTONS (Instant Apply/Decline)
            const actions = document.createElement('div');
            actions.className = 'diff-hunk-actions';
            
            const canAccept = isHunkSelectable(fileKey, idx);
            
            const btnAccept = document.createElement('button');
            btnAccept.textContent = 'Accept';
            btnAccept.className = 'hunk-toggle';
            btnAccept.disabled = !canAccept;
            btnAccept.title = canAccept ? 'Apply this hunk to file instantly' : 'This hunk cannot be accepted.';
            btnAccept.onclick = () => acceptHunk(fileKey, idx);
            
            const btnDecline = document.createElement('button');
            btnDecline.textContent = 'Decline';
            btnDecline.className = 'hunk-toggle secondary';
            btnDecline.title = 'Remove this hunk from pending changes';
            btnDecline.onclick = () => declineHunk(fileKey, idx);
            
            actions.append(btnAccept, btnDecline);
            rightWrap.appendChild(actions);

            hHeader.append(leftWrap, rightWrap);
            const content = document.createElement('pre');
            content.className = 'diff-hunk-content';
            const lines = (h.lines || []);
            for (const line of lines) {
                content.appendChild(renderDiffLine(line));
            }
            card.append(hHeader, content);
            wrap.appendChild(card);
        });
        return wrap;
    }

    function renderComparisonSection(fileKey) {
        const cmp = workspaceComparison?.files?.[fileKey];
        const section = document.createElement('div');
        section.className = 'diff-compare-wrap';
        if (!cmp) {
            const msg = document.createElement('div');
            msg.className = 'diff-empty';
            msg.textContent = 'Preview is not available yet (refreshing...).';
            section.appendChild(msg);
            return section;
        }
        const meta = document.createElement('div');
        meta.className = 'diff-compare-meta';
        meta.innerHTML = `
            <div class="diff-compare-state">
                <span class="diff-compare-badge">${comparisonStateLabel(cmp.state)}</span>
                <span class="diff-compare-note">${cmp.note ? String(cmp.note) : ''}</span>
            </div>
            <div class="diff-compare-stats">
                task apply simulation: ${cmp.applyStats?.applied ?? 0}/${cmp.applyStats?.hunks ?? 0} hunks applied onto current •
                conflicts ${cmp.applyStats?.conflicts ?? 0} •
                unanchored ${cmp.applyStats?.unanchored ?? 0} •
                already ${cmp.applyStats?.alreadyApplied ?? 0}
            </div>
            <div class="diff-legend">
                <span class="legend-item legend-add">ADD</span>
                <span class="legend-item legend-del">REMOVE</span>
                <span class="legend-item legend-ctx">UNCHANGED</span>
            </div>
        `;
        const details = document.createElement('details');
        details.open = true;
        const sum = document.createElement('summary');
        sum.className = 'diff-section-summary';
        sum.textContent = 'Preview: Current → Expected';
        
        let emptyMsg = 'Current workspace already matches expected.';
        if (cmp.status === 'added' && (!cmp.currentToExpectedHunks || cmp.currentToExpectedHunks.length === 0)) {
            emptyMsg = 'File will be created (empty).';
        } else if (cmp.status === 'deleted' && (!cmp.currentToExpectedHunks || cmp.currentToExpectedHunks.length === 0)) {
            emptyMsg = 'File will be deleted.';
        }

        // Render Hunks from Comparison Model
        details.append(sum, renderDiffHunksBlock(fileKey, cmp.currentToExpectedHunks, emptyMsg));
        section.append(meta, details);
        return section;
    }

    function render() {
        const root = document.getElementById('root');
        if (!root) return;
        ensureSelectedFileKey();
        root.innerHTML = '';
        root.className = 'diff-root';
        if (!diffModel.files.length) {
            root.innerHTML = '<div class="diff-empty">No changes detected.</div>';
            return;
        }
        const totals = getTotals();

        const sidebar = document.createElement('div');
        sidebar.className = 'diff-sidebar';
        const sidebarHeader = document.createElement('div');
        sidebarHeader.className = 'diff-sidebar-header';
        
        const utils = window.appUtils || { escapeHtml: (s) => String(s) };
        const tidHtml = currentTaskId ? `<span class="diff-task-id" title="Task ID: ${currentTaskId}">#${currentTaskId.slice(0,6)}</span>` : '';
        const infoHtml = currentPrompt ? `<span class="diff-info-icon" title="${utils.escapeHtml(currentPrompt)}">ℹ️</span>` : '';

        // "Accept All" now tries to apply all remaining hunks in all files
        const canAcceptAll = totals.totalHunks > 0 || totals.totalFiles > 0;

        sidebarHeader.innerHTML = `
            <div class="diff-sidebar-title">
                Task Changes ${tidHtml} ${infoHtml}
            </div>
            <div class="diff-sidebar-subtitle">
                ${totals.totalFiles} files • ${totals.totalHunks} hunks remaining
            </div>
            ${renderRebaseNote()}
        `;

        const treeWrap = document.createElement('div');
        treeWrap.className = 'diff-sidebar-tree';
        const treeRoot = buildTreeModel(diffModel.files);
        const tree = document.createElement('ul');
        tree.className = 'file-list diff-file-tree';
        const rootKeys = Array.from(treeRoot.children.keys()).sort((a, b) => {
            const na = treeRoot.children.get(a);
            const nb = treeRoot.children.get(b);
            if (na.isFile !== nb.isFile) return na.isFile ? 1 : -1;
            return a.localeCompare(b);
        });
        for (const k of rootKeys) {
            tree.appendChild(renderTreeNode(treeRoot.children.get(k), 0));
        }
        treeWrap.appendChild(tree);
        const sidebarActions = document.createElement('div');
        sidebarActions.className = 'diff-sidebar-actions';
        const acceptBtn = document.createElement('button');
        acceptBtn.textContent = 'Accept All Remaining';
        acceptBtn.disabled = !canAcceptAll;
        acceptBtn.onclick = acceptAll;
        const refreshBtn = document.createElement('button');
        refreshBtn.textContent = 'Refresh';
        refreshBtn.className = 'secondary';
        refreshBtn.onclick = requestRefresh;
        const cancelBtn = document.createElement('button');
        cancelBtn.textContent = 'Cancel';
        cancelBtn.className = 'secondary';
        cancelBtn.onclick = cancel;
        sidebarActions.append(acceptBtn, refreshBtn, cancelBtn);
        sidebar.append(sidebarHeader, treeWrap, sidebarActions);

        const main = document.createElement('div');
        main.className = 'diff-main';
        const file = getSelectedFile();
        if (!file) {
            main.innerHTML = '<div class="diff-empty">No file selected.</div>';
            root.append(sidebar, main);
            return;
        }

        const totalInFile = (file.hunks || []).length;
        const header = document.createElement('div');
        header.className = 'diff-main-header';
        const titleWrap = document.createElement('div');
        titleWrap.className = 'diff-main-title';
        const title = document.createElement('div');
        title.className = 'diff-main-path';
        title.textContent = file.path;
        const subtitle = document.createElement('div');
        subtitle.className = 'diff-main-meta';
        subtitle.textContent = `${file.status || 'modified'} • ${totalInFile} hunks`;
        titleWrap.append(title, subtitle);
        const actions = document.createElement('div');
        actions.className = 'diff-main-actions';
        const btnApplyAll = document.createElement('button');
        btnApplyAll.textContent = 'Accept File';
        btnApplyAll.disabled = file.isBinary || file.status === 'binary';
        btnApplyAll.onclick = () => acceptFile(file.key);
        const btnDeclineAll = document.createElement('button');
        btnDeclineAll.textContent = 'Decline File';
        btnDeclineAll.className = 'secondary';
        btnDeclineAll.disabled = file.isBinary || file.status === 'binary';
        btnDeclineAll.onclick = () => declineFile(file.key);
        actions.append(btnApplyAll, btnDeclineAll);
        header.append(titleWrap, actions);
        const contentWrap = document.createElement('div');
        contentWrap.className = 'diff-content-wrap';
        
        // We render the Comparison Section which now includes the Hunk Action Buttons
        contentWrap.appendChild(renderComparisonSection(file.key));
        
        main.append(header, contentWrap);
        root.append(sidebar, main);
    }

    vscode.postMessage({ type: 'diffWizardReady' });
})();

