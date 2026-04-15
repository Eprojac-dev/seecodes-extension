import * as vscode from 'vscode';
import * as path from 'path';
import { parseUnifiedDiff } from './parser';
import { DiffHunk, DiffModel } from './types';

export type HunkValidationStatus =
  | 'clean' // matches at expected oldStart (after earlier hunks aren't considered here)
  | 'offset' // full preimage matches elsewhere in current file
  | 'fuzz' // match found after trimming edge context (patch-like fuzz)
  | 'already_applied' // postimage matches current file (avoid duplicate apply)
  | 'conflict' // cannot locate preimage nor postimage
  | 'unanchored' // no preimage lines to match (risky)
  | 'binary';

export interface HunkValidation {
  status: HunkValidationStatus;
  expectedStart: number; // 1-based line number from diff header (oldStart)
  foundStart?: number; // 1-based line number where match was found
  details?: string;

  // Only present when status === 'fuzz'
  fuzz?: { leading: number; trailing: number };
}

export interface FileValidation {
  key: string; // should align with webview key (usually path)
  path: string;
  effectivePath: string; // actual path we validated against (rename fallbacks)
  status: string;
  isBinary: boolean;
  existsOnDisk: boolean;
  hunks: HunkValidation[];
}

export interface DiffValidation {
  generatedAt: number;
  modelFiles: number;
  files: Record<string, FileValidation>; // keyed by file.path (UI key)
}

function splitTextToLines(text: string): { lines: string[]; hasTrailingNewline: boolean } {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (normalized.length === 0) return { lines: [], hasTrailingNewline: false };

  const hasTrailingNewline = normalized.endsWith('\n');
  const raw = normalized.split('\n');
  if (hasTrailingNewline) raw.pop();
  return { lines: raw, hasTrailingNewline };
}

function normalizeWorkspaceRelPath(p: string): string {
  const raw = String(p ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Unsafe/invalid target path from diff: "${p}" -> "${normalized}"`);
  }
  return normalized;
}

function extractPreimageLinesFromRawLines(rawLines: string[]): string[] {
  const out: string[] = [];
  for (const raw of rawLines || []) {
    if (!raw || raw[0] === '\\') continue;
    const p = raw[0];
    if (p === ' ' || p === '-') out.push(raw.slice(1));
  }
  return out;
}

function extractPostimageLinesFromRawLines(rawLines: string[]): string[] {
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
  if (needle.length === 0) {
    // "empty needle" matches at expected position (clamped) by convention
    return Math.max(0, Math.min(expectedIdx, hay.length));
  }

  // Prefer closest match to expectedIdx
  let best = -1;
  let bestDist = Number.POSITIVE_INFINITY;

  // Quick window search first (fast path)
  const window = 400;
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

  // Full scan fallback (still chooses closest)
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

async function readWorkspaceTextFile(ws: vscode.Uri, relPath: string): Promise<{ exists: boolean; text: string }> {
  const uri = vscode.Uri.joinPath(ws, relPath);
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return { exists: true, text: Buffer.from(bytes).toString('utf8') };
  } catch {
    return { exists: false, text: '' };
  }
}

async function resolveEffectivePathForValidation(
  ws: vscode.Uri,
  desiredRelPath: string,
  oldRelPath?: string,
  status?: string
): Promise<{ effectiveRelPath: string; exists: boolean; note?: string }> {
  const desired = normalizeWorkspaceRelPath(desiredRelPath);

  const desiredRead = await readWorkspaceTextFile(ws, desired);
  if (desiredRead.exists) return { effectiveRelPath: desired, exists: true };

  // Rename fallback: if the diff says "renamed" and the new path doesn't exist, validate against old path if it exists.
  if (status === 'renamed' && oldRelPath) {
    const oldp = normalizeWorkspaceRelPath(oldRelPath);
    const oldRead = await readWorkspaceTextFile(ws, oldp);
    if (oldRead.exists) {
      return {
        effectiveRelPath: oldp,
        exists: true,
        note: `Validated against oldPath because newPath does not exist on disk.`,
      };
    }
  }

  return { effectiveRelPath: desired, exists: false };
}

function validateHunkAgainstLines(lines: string[], hunk: DiffHunk): HunkValidation {
  const expectedStart = Number(hunk.oldStart || 1);
  const expectedIdx = Math.max(0, expectedStart - 1);

  const rawLines = hunk.lines || [];
  const pre = extractPreimageLinesFromRawLines(rawLines);
  const post = extractPostimageLinesFromRawLines(rawLines);

  // IMPORTANT (duplicate-apply prevention):
  // For insertion-only hunks, the preimage (context) often still matches AFTER the hunk was applied,
  // so "preimage match" alone is not enough to decide a hunk is applicable.
  // If postimage matches at the same location, treat as already applied.
  if (post.length > 0 && matchesAt(lines, expectedIdx, post)) {
    return {
      status: 'already_applied',
      expectedStart,
      foundStart: expectedIdx + 1,
      details: 'Postimage already present at expected location.',
    };
  }

  // If we cannot anchor on any preimage lines, this hunk is risky unless file is empty.
  if (pre.length === 0) {
    if (post.length > 0) {
      const postFound = findBestContiguousMatch(lines, post, expectedIdx);
      if (postFound >= 0) {
        return {
          status: 'already_applied',
          expectedStart,
          foundStart: postFound + 1,
          details: 'Postimage already present in current file.',
        };
      }
    }

    if (lines.length === 0 && expectedIdx === 0) {
      return {
        status: 'clean',
        expectedStart,
        foundStart: 1,
        details: 'Unanchored hunk, but file is empty; safe to apply at start.',
      };
    }

    return {
      status: 'unanchored',
      expectedStart,
      details: 'Hunk has no preimage (" " / "-" lines). Skipping by default to avoid unsafe insertion.',
    };
  }

  // Check exact expected location first
  if (matchesAt(lines, expectedIdx, pre)) {
    // If postimage also matches here, it is already applied (avoid duplicates).
    if (post.length > 0 && matchesAt(lines, expectedIdx, post)) {
      return {
        status: 'already_applied',
        expectedStart,
        foundStart: expectedIdx + 1,
        details: 'Postimage already present at expected location.',
      };
    }

    return { status: 'clean', expectedStart, foundStart: expectedIdx + 1 };
  }

  // Search best match elsewhere (full preimage)
  const found = findBestContiguousMatch(lines, pre, expectedIdx);
  if (found >= 0) {
    if (post.length > 0 && matchesAt(lines, found, post)) {
      return {
        status: 'already_applied',
        expectedStart,
        foundStart: found + 1,
        details: 'Postimage already present at located position (hunk appears already applied).',
      };
    }

    return {
      status: 'offset',
      expectedStart,
      foundStart: found + 1,
      details: `Preimage found at different location than @@ header (file likely changed since diff was produced).`,
    };
  }

  // Fuzz: drop up to N edge context lines and try again (patch-like behavior)
  const MAX_FUZZ = 2;
  const { leading, trailing } = edgeContextCounts(rawLines);

  for (let fuzz = 1; fuzz <= MAX_FUZZ; fuzz++) {
    const maxLead = Math.min(fuzz, leading);
    for (let leadDrop = 0; leadDrop <= maxLead; leadDrop++) {
      const trailDrop = fuzz - leadDrop;
      if (trailDrop < 0) continue;
      if (trailDrop > trailing) continue;

      const trimmed = trimHunkEdgeContext(rawLines, leadDrop, trailDrop);
      const pre2 = extractPreimageLinesFromRawLines(trimmed);
      if (pre2.length === 0) continue;

      const found2 = findBestContiguousMatch(lines, pre2, expectedIdx);
      if (found2 >= 0) {
        const post2 = extractPostimageLinesFromRawLines(trimmed);
        if (post2.length > 0 && matchesAt(lines, found2, post2)) {
          return {
            status: 'already_applied',
            expectedStart,
            foundStart: found2 + 1,
            details: 'Postimage already present at located position (after fuzz).',
          };
        }

        return {
          status: 'fuzz',
          expectedStart,
          foundStart: found2 + 1,
          fuzz: { leading: leadDrop, trailing: trailDrop },
          details: `Matched after trimming edge context (dropped ${leadDrop} leading and ${trailDrop} trailing context line(s)).`,
        };
      }
    }
  }

  // If preimage isn't found, check if postimage is already present (already applied)
  if (post.length > 0) {
    const postFound = findBestContiguousMatch(lines, post, expectedIdx);
    if (postFound >= 0) {
      return {
        status: 'already_applied',
        expectedStart,
        foundStart: postFound + 1,
        details: 'Postimage already present in current file.',
      };
    }
  }

  return {
    status: 'conflict',
    expectedStart,
    details: 'Cannot locate preimage or postimage in current file.',
  };
}

export async function validateDiffAgainstWorkspace(diffText: string): Promise<DiffValidation> {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!ws) throw new Error('No workspace folder is open.');

  const model: DiffModel = parseUnifiedDiff(diffText);

  const out: DiffValidation = {
    generatedAt: Date.now(),
    modelFiles: model.files.length,
    files: {},
  };

  for (const f of model.files) {
    const key = f.path; // IMPORTANT: align with webview (media parser uses key=path)
    const fileVal = {
      key,
      path: f.path,
      effectivePath: f.path,
      status: f.status,
      isBinary: !!f.isBinary,
      existsOnDisk: false,
      hunks: [] as HunkValidation[],
    };

    if (f.isBinary || f.status === 'binary') {
      fileVal.existsOnDisk = false;
      fileVal.hunks = (f.hunks || []).map((h) => ({
        status: 'binary',
        expectedStart: Number(h.oldStart || 1),
        details: 'Binary diffs cannot be validated/applied as text hunks.',
      }));
      out.files[key] = fileVal;
      continue;
    }

    const desiredRel = normalizeWorkspaceRelPath(f.path);
    const oldRel = f.oldPath ? normalizeWorkspaceRelPath(f.oldPath) : undefined;

    const resolved = await resolveEffectivePathForValidation(ws, desiredRel, oldRel, f.status);
    fileVal.effectivePath = resolved.effectiveRelPath;
    fileVal.existsOnDisk = resolved.exists;

    const { text } = await readWorkspaceTextFile(ws, resolved.effectiveRelPath);
    const { lines } = splitTextToLines(text);

    for (const h of f.hunks || []) {
      const hv = validateHunkAgainstLines(lines, h);
      if (resolved.note && (hv.status === 'offset' || hv.status === 'conflict' || hv.status === 'fuzz')) {
        hv.details = `${hv.details || ''} ${resolved.note}`.trim();
      }
      fileVal.hunks.push(hv);
    }

    out.files[key] = fileVal;
  }

  return out;
}

