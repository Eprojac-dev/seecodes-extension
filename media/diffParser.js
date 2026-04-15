(function (window) {
    function normalizePath(p) {
        if (!p) return p;
        if (p.startsWith('a/')) return p.slice(2);
        if (p.startsWith('b/')) return p.slice(2);
        return p;
    }

    function parseHunkHeader(line) {
        const m = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/.exec(line);
        if (!m) return { header: line, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0 };
        return {
            header: `@@ -${m[1]},${m[2] || 1} +${m[3]},${m[4] || 1} @@${m[5] || ''}`,
            oldStart: Number(m[1]),
            oldLines: Number(m[2] || 1),
            newStart: Number(m[3]),
            newLines: Number(m[4] || 1)
        };
    }

    function finalizeStatus(cur) {
        if (cur.isBinary) return 'binary';
        if (cur.status && cur.status !== 'unknown') return cur.status;

        const oldPath = cur.oldPath;
        const newPath = cur.newPath;

        if (oldPath === '/dev/null' && newPath && newPath !== '/dev/null') return 'added';
        if (newPath === '/dev/null' && oldPath && oldPath !== '/dev/null') return 'deleted';

        if (cur.status === 'renamed') return 'renamed';

        const nOld = normalizePath(oldPath);
        const nNew = normalizePath(newPath);

        if (nOld && nNew && nOld !== nNew) return 'renamed';
        if (nOld || nNew) return 'modified';

        return 'unknown';
    }

    function finalizePath(cur) {
        const status = finalizeStatus(cur);
        const oldPath = normalizePath(cur.oldPath);
        const newPath = normalizePath(cur.newPath);

        const raw =
            status === 'deleted'
                ? (oldPath || cur.path)
                : (newPath || oldPath || cur.path);

        return normalizePath(raw) || cur.path || 'UNKNOWN';
    }

    function extractTripleDashPath(line, prefix) {
        const p = String(line || '').replace(prefix, '').trim();
        if (p === '/dev/null') return '/dev/null';
        return normalizePath(p);
    }

    function parseUnifiedDiff(text) {
        const t = String(text || '').replace(/\r\n/g, '\n');
        const lines = t.split('\n');

        // IMPORTANT:
        // - Git diffs: boundaries are "diff --git ..." lines
        // - Git-less diffs: boundaries are repeating pairs of:
        //     --- a/path
        //     +++ b/path
        //
        // The original implementation only handled the FIRST "---/+++" pair as a file start,
        // and then treated subsequent "---" lines as metadata for the same file, collapsing
        // multi-file diffs into a single file (often the last one).
        const hasGitHeader = /(^|\n)diff --git\s+/m.test(t);

        const files = [];
        let cur = null;
        let curHunk = null;

        function flushHunk() {
            if (cur && curHunk) {
                cur.hunks.push(curHunk);
                curHunk = null;
            }
        }

        function flushFile() {
            if (!cur) return;
            flushHunk();

            cur.status = finalizeStatus(cur);
            cur.path = finalizePath(cur);

            cur.oldPath = normalizePath(cur.oldPath);
            cur.newPath = normalizePath(cur.newPath);

            // Stable-enough key for selection (prefer resulting path)
            cur.key = cur.path;

            files.push(cur);
            cur = null;
        }

        function startFileFromTripleDash(oldLine, newLine) {
            const oldPath = extractTripleDashPath(oldLine, /^---\s+/);
            const newPath = extractTripleDashPath(newLine, /^\+\+\+\s+/);
            cur = {
                oldPath,
                newPath,
                status: 'unknown',
                isBinary: false,
                hunks: []
            };
        }

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            if (line.startsWith('diff --git ')) {
                flushFile();
                const m = /^diff --git\s+(\S+)\s+(\S+)\s*$/.exec(line);
                cur = {
                    oldPath: m?.[1],
                    newPath: m?.[2],
                    status: 'unknown',
                    isBinary: false,
                    hunks: []
                };
                continue;
            }

            // Git-less diffs (multi-file):
            // Every occurrence of:
            //   --- ...
            //   +++ ...
            // starts a NEW file section.
            if (!hasGitHeader && line.startsWith('--- ') && i + 1 < lines.length && lines[i + 1].startsWith('+++ ')) {
                // Finish the previous file (and its last open hunk) before starting the next one.
                flushFile();
                startFileFromTripleDash(line, lines[i + 1]);
                i++; // consume the "+++ ..." line
                continue;
            }

            if (!cur) continue;

            if (line.startsWith('new file mode ')) { cur.status = 'added'; continue; }
            if (line.startsWith('deleted file mode ')) { cur.status = 'deleted'; continue; }
            if (line.startsWith('rename from ')) { cur.status = 'renamed'; cur.oldPath = normalizePath(line.slice(12).trim()); continue; }
            if (line.startsWith('rename to ')) { cur.status = 'renamed'; cur.newPath = normalizePath(line.slice(10).trim()); continue; }

            // Git-style headers inside a git diff (not file boundaries here)
            if (line.startsWith('--- ')) {
                const p = line.replace(/^---\s+/, '').trim();
                cur.oldPath = p === '/dev/null' ? '/dev/null' : normalizePath(p.replace(/^a\//, '')) || p;
                continue;
            }
            if (line.startsWith('+++ ')) {
                const p = line.replace(/^\+\+\+\s+/, '').trim();
                cur.newPath = p === '/dev/null' ? '/dev/null' : normalizePath(p.replace(/^b\//, '')) || p;
                continue;
            }

            if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
                cur.isBinary = true;
                cur.status = 'binary';
                continue;
            }

            if (line.startsWith('@@')) {
                flushHunk();
                curHunk = { ...parseHunkHeader(line), lines: [] };
                continue;
            }

            if (curHunk) curHunk.lines.push(line);
        }

        flushFile();

        // IMPORTANT: Return object model (matches src/diff/parser.ts)
        return { files };
    }

    window.parseUnifiedDiff = parseUnifiedDiff;
})(window);

