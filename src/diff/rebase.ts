import * as vscode from 'vscode';
import * as path from 'path';
import { parseUnifiedDiff } from './parser';
import { DiffFile, DiffHunk } from './types';

export type RebaseSummary = {
  originalBytes: number;
  rebasedBytes: number;

  files: number;
  hunks: number;

  rebasedHunks: number; // hunks whose header/position or fuzz-trim was adjusted
  offsetHunks: number; // full-preimage match found, but at different location than expected
  fuzzHunks: number; // needed context-edge trimming to find a match
  alreadyAppliedHunks: number;
  conflictHunks: number;
  unanchoredHunks: number;

  binaryFiles: number;
};

function splitTextToLines(text: string): string[] {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (!normalized) return [];
  const hasTrailingNewline = normalized.endsWith('\n');
  const raw = normalized.split('\n');
  if (hasTrailingNewline) raw.pop();
  return raw;
}

function normalizeWorkspaceRelPath(p: string): string {
  const raw = String(p ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Unsafe/invalid target path from diff: "${p}" -> "${normalized}"`);
  }
  return normalized;
}

async function readWorkspaceTextFile(ws: vscode.Uri, relPath: string): Promise<{ exists: boolean; text: string }> {
  const uri = vscode.Uri.joinPath(ws, relPath);
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return { exists: true, text: Buffer.from(bytes).toString('utf8') };
  } catch {
    return { exists: false, text: '' };
  }
}

async function resolveEffectivePathForRead(
  ws: vscode.Uri,
  desiredRelPath: string,
  oldRelPath?: string,
  status?: string
): Promise<{ effectiveRelPath: string; exists: boolean }> {
  const desired = normalizeWorkspaceRelPath(desiredRelPath);
  const desiredRead = await readWorkspaceTextFile(ws, desired);
  if (desiredRead.exists) return { effectiveRelPath: desired, exists: true };

  // rename fallback: validate/apply against oldPath if newPath doesn't exist yet
  if (status === 'renamed' && oldRelPath) {
    const oldp = normalizeWorkspaceRelPath(oldRelPath);
    const oldRead = await readWorkspaceTextFile(ws, oldp);
    if (oldRead.exists) return { effectiveRelPath: oldp, exists: true };
  }

  return { effectiveRelPath: desired, exists: false };
}

function hunkHeaderSuffix(h: DiffHunk): string {
  const m = /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(.*)$/.exec(String(h.header || ''));
  return m?.[1] || '';
}

function extractPreimageFromRawLines(rawLines: string[]): string[] {
  const out: string[] = [];
  for (const raw of rawLines || []) {
    if (!raw || raw[0] === '\\') continue;
    const p = raw[0];
    if (p === ' ' || p === '-') out.push(raw.slice(1));
  }
  return out;
}

function extractPostimageFromRawLines(rawLines: string[]): string[] {
  const out: string[] = [];
  for (const raw of rawLines || []) {
    if (!raw || raw[0] === '\\') continue;
    const p = raw[0];
    if (p === ' ' || p === '+') out.push(raw.slice(1));
  }
  return out;
}

function matchesAt(hay: string[], start: number, needle: string[]): boolean {
  if (needle.length === 0) return true;
  if (start < 0) return false;
  if (start + needle.length > hay.length) return false;
  for (let i = 0; i < needle.length; i++) {
    if (hay[start + i] !== needle[i]) return false;
  }
  return true;
}

function findBestContiguousMatch(hay: string[], needle: string[], expectedIdx: number): number {
  if (needle.length === 0) return Math.max(0, Math.min(expectedIdx, hay.length));

  let best = -1;
  let bestDist = Number.POSITIVE_INFINITY;

  const window = 600;
  const wStart = Math.max(0, expectedIdx - window);
  const wEnd = Math.min(hay.length - needle.length, expectedIdx + window);

  for (let i = wStart; i <= wEnd; i++) {
    if (hay[i] !== needle[0]) continue;
    if (!matchesAt(hay, i, needle)) continue;
    const d = Math.abs(i - expectedIdx);
    if (d < bestDist) {
      best = i;
      bestDist = d;
      if (bestDist === 0) return best;
    }
  }

  for (let i = 0; i <= hay.length - needle.length; i++) {
    if (hay[i] !== needle[0]) continue;
    if (!matchesAt(hay, i, needle)) continue;
    const d = Math.abs(i - expectedIdx);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  }

  return best;
}

function edgeContextCounts(rawLines: string[]): { leading: number; trailing: number } {
  const lines = rawLines || [];
  let leading = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l) break;
    if (l[0] === '\\') continue;
    if (l[0] === ' ') leading++;
    else break;
  }

  let trailing = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l) break;
    if (l[0] === '\\') continue;
    if (l[0] === ' ') trailing++;
    else break;
  }

  return { leading, trailing };
}

function trimHunkEdgeContext(rawLines: string[], leadDrop: number, trailDrop: number): string[] {
  const lines = rawLines || [];
  if (leadDrop <= 0 && trailDrop <= 0) return [...lines];

  // Drop only actual leading/trailing context lines (' ') — do not drop meta "\" lines.
  let start = 0;
  let droppedLead = 0;
  while (start < lines.length && droppedLead < leadDrop) {
    const l = lines[start];
    if (l && l[0] === ' ') {
      start++;
      droppedLead++;
      continue;
    }
    if (l && l[0] === '\\') {
      start++;
      continue;
    }
    break;
  }

  let end = lines.length;
  let droppedTrail = 0;
  while (end > start && droppedTrail < trailDrop) {
    const l = lines[end - 1];
    if (l && l[0] === ' ') {
      end--;
      droppedTrail++;
      continue;
    }
    if (l && l[0] === '\\') {
      end--;
      continue;
    }
    break;
  }

  return lines.slice(start, end);
}

function countOldNew(rawLines: string[]): { oldLines: number; newLines: number } {
  let oldLines = 0;
  let newLines = 0;
  for (const raw of rawLines || []) {
    if (!raw || raw[0] === '\\') continue;
    const p = raw[0];
    if (p === ' ' || p === '-') oldLines++;
    if (p === ' ' || p === '+') newLines++;
  }
  return { oldLines, newLines };
}

type Locate =
  | { kind: 'apply'; foundIdx: number; fuzz?: { lead: number; trail: number }; trimmedLines?: string[] }
  | { kind: 'already_applied'; foundIdx?: number }
  | { kind: 'unanchored' }
  | { kind: 'conflict' };

function locateForRebase(lines: string[], hunk: DiffHunk, expectedIdx: number, maxFuzz: number): Locate {
  const rawLines = hunk.lines || [];
  const pre = extractPreimageFromRawLines(rawLines);
  const post = extractPostimageFromRawLines(rawLines);

  // Strong "already applied" signal at expected location (important for insertion-only hunks)
  if (post.length > 0 && matchesAt(lines, expectedIdx, post)) {
    return { kind: 'already_applied', foundIdx: expectedIdx };
  }

  if (pre.length === 0) {
    // anchorless ("only + lines") — safe only on empty file, otherwise check if postimage exists somewhere
    if (post.length > 0) {
      const postFound = findBestContiguousMatch(lines, post, expectedIdx);
      if (postFound >= 0) return { kind: 'already_applied', foundIdx: postFound };
    }
    if (lines.length === 0 && expectedIdx === 0) return { kind: 'apply', foundIdx: 0 };
    return { kind: 'unanchored' };
  }

  // Exact expected match
  if (matchesAt(lines, expectedIdx, pre)) {
    // If postimage matches too, treat as already applied to avoid duplicating insertion-only hunks.
    if (post.length > 0 && matchesAt(lines, expectedIdx, post)) {
      return { kind: 'already_applied', foundIdx: expectedIdx };
    }
    return { kind: 'apply', foundIdx: expectedIdx };
  }

  // Full-preimage offset match
  const found = findBestContiguousMatch(lines, pre, expectedIdx);
  if (found >= 0) {
    if (post.length > 0 && matchesAt(lines, found, post)) {
      return { kind: 'already_applied', foundIdx: found };
    }
    return { kind: 'apply', foundIdx: found };
  }

  // Fuzz: drop up to maxFuzz context lines from hunk edges (patch-like behavior)
  const { leading, trailing } = edgeContextCounts(rawLines);
  for (let fuzz = 1; fuzz <= maxFuzz; fuzz++) {
    const maxLead = Math.min(fuzz, leading);
    for (let leadDrop = 0; leadDrop <= maxLead; leadDrop++) {
      const trailDrop = fuzz - leadDrop;
      if (trailDrop < 0) continue;
      if (trailDrop > trailing) continue;

      const trimmed = trimHunkEdgeContext(rawLines, leadDrop, trailDrop);
      const pre2 = extractPreimageFromRawLines(trimmed);
      if (pre2.length === 0) continue;

      const found2 = findBestContiguousMatch(lines, pre2, expectedIdx);
      if (found2 >= 0) {
        const post2 = extractPostimageFromRawLines(trimmed);
        if (post2.length > 0 && matchesAt(lines, found2, post2)) {
          return { kind: 'already_applied', foundIdx: found2 };
        }
        return { kind: 'apply', foundIdx: found2, fuzz: { lead: leadDrop, trail: trailDrop }, trimmedLines: trimmed };
      }
    }
  }

  // If we can't find preimage, see if postimage exists anywhere (already applied)
  if (post.length > 0) {
    const postFound = findBestContiguousMatch(lines, post, expectedIdx);
    if (postFound >= 0) return { kind: 'already_applied', foundIdx: postFound };
  }

  return { kind: 'conflict' };
}

function gitHeaderPaths(f: DiffFile): { a: string; b: string; oldHdr: string; newHdr: string } {
  const oldP = f.oldPath || f.path;
  const newP = f.newPath || f.path;

  if (f.status === 'added') {
    return {
      a: f.path,
      b: f.path,
      oldHdr: '/dev/null',
      newHdr: `b/${f.path}`,
    };
  }

  if (f.status === 'deleted') {
    return {
      a: f.path,
      b: f.path,
      oldHdr: `a/${f.path}`,
      newHdr: '/dev/null',
    };
  }

  if (f.status === 'renamed' && f.oldPath && f.newPath) {
    return {
      a: f.oldPath,
      b: f.newPath,
      oldHdr: `a/${f.oldPath}`,
      newHdr: `b/${f.newPath}`,
    };
  }

  return {
    a: oldP,
    b: newP,
    oldHdr: `a/${oldP}`,
    newHdr: `b/${newP}`,
  };
}

export async function rebaseDiffAgainstWorkspace(
  diffText: string,
  opts?: { maxFuzz?: number }
): Promise<{ diffText: string; summary: RebaseSummary }> {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!ws) throw new Error('No workspace folder is open.');

  const maxFuzz = Math.max(0, Number(opts?.maxFuzz ?? 2));

  const model = parseUnifiedDiff(diffText);

  const summary: RebaseSummary = {
    originalBytes: Buffer.byteLength(diffText || '', 'utf8'),
    rebasedBytes: 0,

    files: model.files.length,
    hunks: model.files.reduce((a, f) => a + (f.hunks?.length || 0), 0),

    rebasedHunks: 0,
    offsetHunks: 0,
    fuzzHunks: 0,
    alreadyAppliedHunks: 0,
    conflictHunks: 0,
    unanchoredHunks: 0,

    binaryFiles: model.files.filter((f) => f.isBinary || f.status === 'binary').length,
  };

  const out: string[] = [];

  for (const f of model.files) {
    const { a, b, oldHdr, newHdr } = gitHeaderPaths(f);

    out.push(`diff --git a/${a} b/${b}`);

    if (f.status === 'renamed' && f.oldPath && f.newPath) {
      out.push(`rename from ${f.oldPath}`);
      out.push(`rename to ${f.newPath}`);
    }

    out.push(`--- ${oldHdr}`);
    out.push(`+++ ${newHdr}`);

    // For binary diffs: keep headers; no hunks to rebase
    if (f.isBinary || f.status === 'binary') continue;

    // Read current file lines for locating (rename fallback if needed)
    let lines: string[] = [];
    try {
      const desiredRel = normalizeWorkspaceRelPath(f.path);
      const oldRel = f.oldPath ? normalizeWorkspaceRelPath(f.oldPath) : undefined;
      const resolved = await resolveEffectivePathForRead(ws, desiredRel, oldRel, f.status);

      const read = await readWorkspaceTextFile(ws, resolved.effectiveRelPath);
      lines = splitTextToLines(read.text);
    } catch {
      lines = [];
    }

    for (const h of f.hunks || []) {
      const expectedIdx = Math.max(0, Number(h.oldStart || 1) - 1);
      const loc = locateForRebase(lines, h, expectedIdx, maxFuzz);

      let rawLines = h.lines || [];
      let oldStart = h.oldStart || 1;
      let newStart = h.newStart || 1;

      if (loc.kind === 'apply') {
        oldStart = loc.foundIdx + 1;
        newStart = oldStart;

        if (loc.foundIdx !== expectedIdx) summary.offsetHunks++;
        if (loc.fuzz) summary.fuzzHunks++;

        if (loc.foundIdx !== expectedIdx || loc.fuzz) summary.rebasedHunks++;

        if (loc.trimmedLines) rawLines = loc.trimmedLines;
      } else if (loc.kind === 'already_applied') {
        summary.alreadyAppliedHunks++;
        // Keep a stable, informative header location for UI even when already applied.
        if (typeof loc.foundIdx === 'number') {
          oldStart = loc.foundIdx + 1;
          newStart = oldStart;
          summary.rebasedHunks++;
        }
      } else if (loc.kind === 'unanchored') {
        summary.unanchoredHunks++;
      } else if (loc.kind === 'conflict') {
        summary.conflictHunks++;
      }

      const { oldLines, newLines } = countOldNew(rawLines);
      const suffix = hunkHeaderSuffix(h);
      const headerLine = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@${suffix}`;

      out.push(headerLine);
      out.push(...rawLines);
    }
  }

  const rebasedText = out.join('\n') + '\n';
  summary.rebasedBytes = Buffer.byteLength(rebasedText, 'utf8');

  return { diffText: rebasedText, summary };
}

