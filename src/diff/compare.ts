import * as crypto from 'crypto';
import { DiffHunk, DiffModel, DiffFile } from './types';

type DiffOp =
  | { kind: 'equal'; line: string }
  | { kind: 'insert'; line: string }
  | { kind: 'delete'; line: string };

export function splitTextToLines(text: string): { lines: string[]; hasTrailingNewline: boolean } {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (normalized.length === 0) return { lines: [], hasTrailingNewline: false };

  const hasTrailingNewline = normalized.endsWith('\n');
  const raw = normalized.split('\n');
  if (hasTrailingNewline) raw.pop();
  return { lines: raw, hasTrailingNewline };
}

function canonicalizeForHash(text: string): string {
  const { lines } = splitTextToLines(text);
  return lines.join('\n');
}

export function md5Text(text: string): string {
  return crypto.createHash('md5').update(canonicalizeForHash(text), 'utf8').digest('hex');
}

function myersDiff(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;

  if (n === 0) return b.map((line) => ({ kind: 'insert', line }));
  if (m === 0) return a.map((line) => ({ kind: 'delete', line }));

  const max = n + m;

  let v = new Map<number, number>();
  v.set(1, 0);

  const trace: Array<Map<number, number>> = [];

  for (let d = 0; d <= max; d++) {
    const vNew = new Map<number, number>();

    for (let k = -d; k <= d; k += 2) {
      const xDown = v.get(k + 1);
      const xRight = v.get(k - 1);

      let x: number;
      if (k === -d || (k !== d && (xRight ?? -1) < (xDown ?? -1))) {
        // down: insertion
        x = xDown ?? 0;
      } else {
        // right: deletion
        x = (xRight ?? 0) + 1;
      }

      let y = x - k;

      // follow snake
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }

      vNew.set(k, x);

      if (x >= n && y >= m) {
        trace.push(vNew);
        return backtrackMyers(trace, a, b);
      }
    }

    trace.push(vNew);
    v = vNew;
  }

  return backtrackMyers(trace, a, b);
}

function backtrackMyers(trace: Array<Map<number, number>>, a: string[], b: string[]): DiffOp[] {
  let x = a.length;
  let y = b.length;

  const ops: DiffOp[] = [];

  for (let d = trace.length - 1; d > 0; d--) {
    const vPrev = trace[d - 1];
    const k = x - y;

    const xDown = vPrev.get(k + 1);
    const xRight = vPrev.get(k - 1);

    let prevK: number;
    if (k === -d || (k !== d && (xRight ?? -1) < (xDown ?? -1))) {
      prevK = k + 1; // insertion
    } else {
      prevK = k - 1; // deletion
    }

    const prevX = vPrev.get(prevK) ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      ops.push({ kind: 'equal', line: a[x - 1] });
      x--;
      y--;
    }

    if (x === prevX) {
      ops.push({ kind: 'insert', line: b[prevY] ?? '' });
      y--;
    } else {
      ops.push({ kind: 'delete', line: a[prevX] ?? '' });
      x--;
    }

    x = prevX;
    y = prevY;
  }

  while (x > 0 && y > 0) {
    ops.push({ kind: 'equal', line: a[x - 1] });
    x--;
    y--;
  }
  while (x > 0) {
    ops.push({ kind: 'delete', line: a[x - 1] });
    x--;
  }
  while (y > 0) {
    ops.push({ kind: 'insert', line: b[y - 1] });
    y--;
  }

  ops.reverse();
  return ops;
}

function opsToUnifiedLines(ops: DiffOp[]): string[] {
  const out: string[] = [];
  for (const op of ops) {
    if (op.kind === 'equal') out.push(` ${op.line}`);
    else if (op.kind === 'delete') out.push(`-${op.line}`);
    else out.push(`+${op.line}`);
  }
  return out;
}

function isSingleEmptyContextLine(diffLine: string): boolean {
  return diffLine === ' ';
}

function advanceCountersForDiffLine(
  diffLine: string,
  counters: { oldLine: number; newLine: number }
): void {
  if (!diffLine) return;
  const p = diffLine[0];
  if (p === ' ') {
    counters.oldLine++;
    counters.newLine++;
  } else if (p === '-') {
    counters.oldLine++;
  } else if (p === '+') {
    counters.newLine++;
  }
}

function countOldNewFromUnifiedLines(lines: string[]): { oldLines: number; newLines: number; hasEdit: boolean } {
  let oldLines = 0;
  let newLines = 0;
  let hasEdit = false;

  for (const l of lines) {
    if (!l) continue;
    const p = l[0];
    if (p === ' ' || p === '-') oldLines++;
    if (p === ' ' || p === '+') newLines++;
    if (p === '+' || p === '-') hasEdit = true;
  }

  return { oldLines, newLines, hasEdit };
}

type Segment = { startOld: number; startNew: number; lines: string[]; hasEdit: boolean };

function splitIntoHunks(
  diffLines: string[],
  fromLen: number,
  toLen: number,
  opts: { chunkLines: number; splitOnSingleEmptyLine: boolean }
): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  if (!diffLines.length) return hunks;

  const chunk = Math.max(50, Number(opts.chunkLines || 200));
  const splitOnSingleEmptyLine = !!opts.splitOnSingleEmptyLine;

  const counters = {
    oldLine: fromLen === 0 ? 0 : 1,
    newLine: toLen === 0 ? 0 : 1,
  };

  const segments: Segment[] = [];
  let seg: Segment | null = null;

  for (let i = 0; i < diffLines.length; i++) {
    const line = diffLines[i];

    if (splitOnSingleEmptyLine && isSingleEmptyContextLine(line) && seg) {
        if (seg.lines.length > 0) {
            if (seg.lines.length && seg.hasEdit) segments.push(seg);
            seg = null;
        }
    }

    if (!seg) {
        seg = { startOld: counters.oldLine, startNew: counters.newLine, lines: [], hasEdit: false };
    }

    seg.lines.push(line);
    if (line && (line[0] === '+' || line[0] === '-')) seg.hasEdit = true;

    advanceCountersForDiffLine(line, counters);
  }

  if (seg) {
    if (seg.lines.length && seg.hasEdit) segments.push(seg);
    seg = null;
  }

  for (const s of segments) {
    let o = s.startOld;
    let n = s.startNew;

    let idx = 0;
    while (idx < s.lines.length) {
      const lines = s.lines.slice(idx, idx + chunk);
      const { oldLines, newLines, hasEdit } = countOldNewFromUnifiedLines(lines);

      if (lines.length && hasEdit) {
        const header = `@@ -${o},${oldLines} +${n},${newLines} @@`;
        hunks.push({
          header,
          oldStart: o,
          oldLines,
          newStart: n,
          newLines,
          lines,
        });
      }

      for (const l of lines) advanceCountersForDiffLine(l, { oldLine: o, newLine: n } as any);
      for (const l of lines) {
        if (!l) continue;
        const p = l[0];
        if (p === ' ') {
          o++;
          n++;
        } else if (p === '-') {
          o++;
        } else if (p === '+') {
          n++;
        }
      }

      idx += chunk;
    }
  }

  return hunks;
}

export function makeFullFileUnifiedHunks(
  fromText: string,
  toText: string,
  opts?: { chunkLines?: number }
): DiffHunk[] {
  const a = splitTextToLines(fromText).lines;
  const b = splitTextToLines(toText).lines;

  if (a.length === b.length && a.every((x, i) => x === b[i])) {
    return [];
  }

  const ops = myersDiff(a, b);
  const diffLines = opsToUnifiedLines(ops);

  return splitIntoHunks(diffLines, a.length, b.length, {
    chunkLines: opts?.chunkLines ?? 200,
    splitOnSingleEmptyLine: true,
  });
}

function getHeaderForFile(f: DiffFile): string[] {
    // If raw headers exist, they might contain index lines which are invalid if content changes.
    // It is safer to regenerate standard git diff headers.
    const a = f.oldPath || f.path;
    const b = f.newPath || f.path;

    const lines = [];
    lines.push(`diff --git a/${a} b/${b}`);
    
    if (f.status === 'renamed' && f.oldPath && f.newPath) {
        lines.push(`rename from ${f.oldPath}`);
        lines.push(`rename to ${f.newPath}`);
    }
    
    if (f.status === 'added') {
        lines.push('new file mode 100644');
    }
    if (f.status === 'deleted') {
        lines.push('deleted file mode 100644');
    }

    const aPath = f.status === 'added' ? '/dev/null' : `a/${a}`;
    const bPath = f.status === 'deleted' ? '/dev/null' : `b/${b}`;

    lines.push(`--- ${aPath}`);
    lines.push(`+++ ${bPath}`);
    
    return lines;
}

export function renderUnifiedDiff(model: DiffModel): string {
    const parts: string[] = [];

    for (const f of model.files) {
        // Skip files that are modified but have no hunks (clean state)
        if (f.status === 'modified' && (!f.hunks || f.hunks.length === 0)) {
            continue;
        }
        // Also skip 'renamed' if no hunks and no rename? (Renamed might have 0 hunks if content same)
        // If 'renamed', we should print it even if hunks empty (file move).
        // If 'added' and hunks empty -> empty file creation. Keep.
        // If 'deleted', hunks might be empty? Usually deletions have hunks removing content. 
        // But if we declined deletion, we revert to modified? No, status changes.
        
        // Use existing headers if available? No, regenerate for safety.
        parts.push(...getHeaderForFile(f));
        
        if (f.isBinary || f.status === 'binary') {
            parts.push(`Binary files a/${f.path} and b/${f.path} differ`);
        } else {
            for (const h of f.hunks) {
                parts.push(h.header);
                parts.push(...(h.lines || []));
            }
        }
    }

    return parts.join('\n') + (parts.length > 0 ? '\n' : '');
}

