import { DiffFile, DiffHunk, DiffModel, DiffFileStatus } from './types';

function normalizeDiffPath(p: string | undefined): string | undefined {
  if (!p) return undefined;
  if (p.startsWith('a/')) return p.slice(2);
  if (p.startsWith('b/')) return p.slice(2);
  return p;
}

function parseHunkHeader(line: string): Pick<DiffHunk, 'header' | 'oldStart' | 'oldLines' | 'newStart' | 'newLines'> {
  const m = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/.exec(line);
  if (!m) {
    return { header: line, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0 };
  }
  const oldStart = Number(m[1] || 0);
  const oldLines = Number(m[2] || 1);
  const newStart = Number(m[3] || 0);
  const newLines = Number(m[4] || 1);
  const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@${m[5] || ''}`;
  return { header, oldStart, oldLines, newStart, newLines };
}

function makeFileKey(path: string, oldPath?: string, newPath?: string): string {
  return normalizeDiffPath(newPath) || normalizeDiffPath(oldPath) || path;
}

function finalizeStatus(oldPath?: string, newPath?: string, explicit?: DiffFileStatus): DiffFileStatus {
  if (explicit && explicit !== 'unknown') return explicit;
  if (oldPath === '/dev/null' && newPath && newPath !== '/dev/null') return 'added';
  if (newPath === '/dev/null' && oldPath && oldPath !== '/dev/null') return 'deleted';
  if (oldPath && newPath && oldPath !== newPath) return 'renamed';
  if (oldPath || newPath) return 'modified';
  return 'unknown';
}

function newDiffFile(init: Partial<DiffFile>): DiffFile {
  const oldPath = init.oldPath;
  const newPath = init.newPath;
  const path = normalizeDiffPath(
    init.status === 'deleted' ? oldPath : newPath || oldPath || init.path || 'UNKNOWN'
  ) || 'UNKNOWN';
  const status = finalizeStatus(oldPath, newPath, init.status);

  return {
    key: makeFileKey(path, oldPath, newPath),
    path,
    oldPath: normalizeDiffPath(oldPath),
    newPath: normalizeDiffPath(newPath),
    status,
    isBinary: Boolean(init.isBinary),
    hunks: init.hunks ?? [],
    meta: init.meta ?? { rawHeaderLines: [] },
  };
}

function parseTripleDashPath(line: string, kind: 'old' | 'new'): string {
  const trimmed = line.replace(kind === 'old' ? /^---\s+/ : /^\+\+\+\s+/, '').trim();
  if (trimmed === '/dev/null') return '/dev/null';
  // Some diffs already include a/ or b/ prefixes; normalizeDiffPath strips them.
  return normalizeDiffPath(trimmed) || trimmed;
}

export function parseUnifiedDiff(text: string): DiffModel {
  const t = String(text ?? '').replace(/\r\n/g, '\n');
  const hasGitHeader = /(^|\n)diff --git\s+/m.test(t);
  const hasTripleDash = /(^|\n)---\s+/m.test(t) && /(^|\n)\+\+\+\s+/m.test(t);

  if (!hasGitHeader && !hasTripleDash) {
    // Fallback
    const lines = t.split('\n');
    return {
      files: [
        newDiffFile({
          status: 'unknown',
          hunks: [{ header: 'Section 1', oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, lines }],
          path: 'UNKNOWN',
        }),
      ],
    };
  }

  const lines = t.split('\n');
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let curHunk: DiffHunk | null = null;

  const flushHunk = () => {
    if (cur && curHunk) {
      cur.hunks.push(curHunk);
      curHunk = null;
    }
  };

  const flush = () => {
    if (!cur) return;
    flushHunk();
    cur.status = finalizeStatus(cur.oldPath, cur.newPath, cur.status);
    cur.path =
      normalizeDiffPath(cur.status === 'deleted' ? cur.oldPath : cur.newPath || cur.oldPath || cur.path) || cur.path;
    cur.key = makeFileKey(cur.path, cur.oldPath, cur.newPath);
    files.push(cur);
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (hasGitHeader && line.startsWith('diff --git ')) {
      flush();
      const m = /^diff --git\s+(\S+)\s+(\S+)\s*$/.exec(line);
      cur = newDiffFile({ oldPath: m?.[1], newPath: m?.[2], status: 'unknown', meta: { rawHeaderLines: [line] } });
      continue;
    }

    // Git-less unified diffs:
    // Every occurrence of:
    //   --- ...
    //   +++ ...
    // begins a NEW file section. We must flush the previous file (and open hunk) first.
    if (!hasGitHeader && hasTripleDash && line.startsWith('--- ') && i + 1 < lines.length && lines[i + 1].startsWith('+++ ')) {
      flush();

      const oldPath = parseTripleDashPath(line, 'old');
      const newPath = parseTripleDashPath(lines[i + 1], 'new');

      cur = newDiffFile({
        oldPath,
        newPath,
        status: 'unknown',
        meta: { rawHeaderLines: [line, lines[i + 1]] },
      });

      i++; // consume the "+++ ..." line
      continue;
    }

    if (!cur) continue;

    if (!curHunk && !line.startsWith('@@')) cur.meta.rawHeaderLines.push(line);

    if (line.startsWith('new file mode ')) {
      cur.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      cur.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      cur.status = 'renamed';
      cur.oldPath = normalizeDiffPath(line.slice(12).trim());
      continue;
    }
    if (line.startsWith('rename to ')) {
      cur.status = 'renamed';
      cur.newPath = normalizeDiffPath(line.slice(10).trim());
      continue;
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      cur.status = 'binary';
      cur.isBinary = true;
      continue;
    }

    // Git-style headers inside git diffs (not boundaries here)
    if (line.startsWith('--- ')) {
      cur.oldPath = normalizeDiffPath(line.replace(/^---\s+/, '').replace(/^a\//, '').trim());
      continue;
    }
    if (line.startsWith('+++ ')) {
      cur.newPath = normalizeDiffPath(line.replace(/^\+\+\+\s+/, '').replace(/^b\//, '').trim());
      continue;
    }

    if (line.startsWith('@@')) {
      flushHunk();
      const hdr = parseHunkHeader(line);
      curHunk = { ...hdr, lines: [] };
      continue;
    }

    if (curHunk) curHunk.lines.push(line);
  }

  flush();
  return { files };
}

