import * as vscode from 'vscode';
import * as path from 'path';
import { DiffSelection, ApplyDiffOptions, DiffHunk } from './types';
import { parseUnifiedDiff } from './parser';

function logWith(logger: ApplyDiffOptions['logger'], msg: string) {
  if (logger) logger(msg);
}

function splitTextToLines(text: string): { lines: string[]; hasTrailingNewline: boolean } {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (normalized.length === 0) return { lines: [], hasTrailingNewline: false };

  const hasTrailingNewline = normalized.endsWith('\n');
  const raw = normalized.split('\n');
  if (hasTrailingNewline) raw.pop(); // drop final empty segment
  return { lines: raw, hasTrailingNewline };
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

function extractPreimageLines(hunk: DiffHunk): string[] {
  return extractPreimageLinesFromRawLines(hunk.lines || []);
}

function extractPostimageLines(hunk: DiffHunk): string[] {
  return extractPostimageLinesFromRawLines(hunk.lines || []);
}

function findBestContiguousMatch(hay: string[], needle: string[], expectedIdx: number): number {
  if (needle.length === 0) {
    return Math.max(0, Math.min(expectedIdx, hay.length));
  }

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

function countOldNewFromRawLines(rawLines: string[]): { oldLines: number; newLines: number } {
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

function hunkHeaderSuffix(h: DiffHunk): string {
  const m = /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@(.*)$/.exec(String(h.header || ''));
  return m?.[1] || '';
}

function makeTrimmedHunk(hunk: DiffHunk, leadDrop: number, trailDrop: number): DiffHunk {
  const trimmedLines = trimHunkEdgeContext(hunk.lines || [], leadDrop, trailDrop);
  const counts = countOldNewFromRawLines(trimmedLines);
  const suffix = hunkHeaderSuffix(hunk);

  const header = `@@ -${hunk.oldStart},${counts.oldLines} +${hunk.newStart},${counts.newLines} @@${suffix}`;

  return {
    ...hunk,
    header,
    oldLines: counts.oldLines,
    newLines: counts.newLines,
    lines: trimmedLines,
  };
}

type HunkLocateResult =
  | { kind: 'apply'; startIdx: number; hunkToApply?: DiffHunk; note?: string }
  | { kind: 'already_applied'; note?: string }
  | { kind: 'conflict'; note: string }
  | { kind: 'unanchored'; note: string };

function locateHunk(
  lines: string[],
  hunk: DiffHunk,
  expectedIdx: number,
  allowUnanchored: boolean,
  maxFuzz: number
): HunkLocateResult {
  const rawLines = hunk.lines || [];
  const pre = extractPreimageLinesFromRawLines(rawLines);
  const post = extractPostimageLinesFromRawLines(rawLines);

  if (post.length > 0 && matchesAt(lines, expectedIdx, post)) {
    return { kind: 'already_applied', note: 'Postimage already present at expected location; skipping hunk.' };
  }

  if (pre.length === 0) {
    if (post.length > 0) {
      const postFound = findBestContiguousMatch(lines, post, expectedIdx);
      if (postFound >= 0) {
        return { kind: 'already_applied', note: 'Postimage already present; skipping hunk.' };
      }
    }

    if (allowUnanchored) {
      const idx = Math.max(0, Math.min(expectedIdx, lines.length));
      return { kind: 'apply', startIdx: idx, note: 'Unanchored hunk applied at expected position (allowUnanchored=true).' };
    }

    if (lines.length === 0 && expectedIdx === 0) {
      return { kind: 'apply', startIdx: 0, note: 'Unanchored hunk applied at start of empty file.' };
    }

    return {
      kind: 'unanchored',
      note: 'Hunk has no preimage (" " / "-" lines). Skipping by default to avoid unsafe insertion.',
    };
  }

  if (matchesAt(lines, expectedIdx, pre)) {
    if (post.length > 0 && matchesAt(lines, expectedIdx, post)) {
      return { kind: 'already_applied', note: 'Postimage already present at expected location; skipping hunk.' };
    }
    return { kind: 'apply', startIdx: expectedIdx };
  }

  const found = findBestContiguousMatch(lines, pre, expectedIdx);
  if (found >= 0) {
    if (post.length > 0 && matchesAt(lines, found, post)) {
      return { kind: 'already_applied', note: 'Postimage already present at located position; skipping hunk.' };
    }
    return { kind: 'apply', startIdx: found, note: `Preimage found at offset (expectedIdx=${expectedIdx}, foundIdx=${found}).` };
  }

  if (maxFuzz > 0) {
    const { leading, trailing } = edgeContextCounts(rawLines);

    for (let fuzz = 1; fuzz <= maxFuzz; fuzz++) {
      const maxLead = Math.min(fuzz, leading);
      for (let leadDrop = 0; leadDrop <= maxLead; leadDrop++) {
        const trailDrop = fuzz - leadDrop;
        if (trailDrop < 0) continue;
        if (trailDrop > trailing) continue;

        const h2 = makeTrimmedHunk(hunk, leadDrop, trailDrop);
        const pre2 = extractPreimageLines(h2);
        if (pre2.length === 0) continue;

        const found2 = findBestContiguousMatch(lines, pre2, expectedIdx);
        if (found2 >= 0) {
          const post2 = extractPostimageLines(h2);
          if (post2.length > 0 && matchesAt(lines, found2, post2)) {
            return { kind: 'already_applied', note: 'Postimage already present at located position (after fuzz); skipping hunk.' };
          }

          return {
            kind: 'apply',
            startIdx: found2,
            hunkToApply: h2,
            note: `Fuzzy match by trimming edge context (leadDrop=${leadDrop}, trailDrop=${trailDrop}).`,
          };
        }
      }
    }
  }

  if (post.length > 0) {
    const postFound = findBestContiguousMatch(lines, post, expectedIdx);
    if (postFound >= 0) {
      return { kind: 'already_applied', note: 'Postimage already present; skipping hunk.' };
    }
  }

  return { kind: 'conflict', note: 'Cannot locate hunk preimage or postimage in current file.' };
}

function applyHunkAt(lines: string[], startIdx: number, hunk: DiffHunk): { added: number; removed: number; delta: number } {
  let idx = startIdx;
  let added = 0;
  let removed = 0;

  for (const raw of hunk.lines) {
    if (!raw || raw[0] === '\\') continue;

    const prefix = raw[0];
    const content = raw.slice(1);

    if (prefix === ' ') {
      if (lines[idx] !== content) {
        throw new Error(`Context mismatch while applying hunk. expected="${content}" got="${lines[idx] ?? '(EOF)'}"`);
      }
      idx++;
      continue;
    }

    if (prefix === '-') {
      if (lines[idx] !== content) {
        throw new Error(`Removal mismatch while applying hunk. expected="${content}" got="${lines[idx] ?? '(EOF)'}"`);
      }
      lines.splice(idx, 1);
      removed++;
      continue;
    }

    if (prefix === '+') {
      lines.splice(idx, 0, content);
      idx++;
      added++;
      continue;
    }
  }

  return { added, removed, delta: added - removed };
}

function applySelectedHunksToText(
  originalText: string,
  hunks: DiffHunk[],
  hunkMask: boolean[],
  opts: Required<Pick<ApplyDiffOptions, 'bestEffort' | 'validate' | 'allowUnanchored'>> & Pick<ApplyDiffOptions, 'logger'>
): {
  text: string;
  appliedHunks: number;
  skippedConflicts: number;
  skippedAlreadyApplied: number;
  skippedUnanchored: number;
  added: number;
  removed: number;
} {
  const { lines, hasTrailingNewline } = splitTextToLines(originalText);

  let deltaFromApplied = 0;

  let appliedHunks = 0;
  let skippedConflicts = 0;
  let skippedAlreadyApplied = 0;
  let skippedUnanchored = 0;

  let totalAdded = 0;
  let totalRemoved = 0;

  const maxFuzz = opts.bestEffort ? 2 : 0;

  for (let h = 0; h < hunks.length; h++) {
    if (!hunkMask[h]) continue;

    const hunk = hunks[h];
    const expectedIdx = Math.max(0, (hunk.oldStart || 1) - 1 + deltaFromApplied);

    let startIdx = expectedIdx;
    let hunkToApply: DiffHunk = hunk;

    if (opts.validate) {
      const loc = locateHunk(lines, hunk, expectedIdx, opts.allowUnanchored, maxFuzz);

      if (loc.kind === 'already_applied') {
        skippedAlreadyApplied++;
        logWith(opts.logger, `[diff] Hunk ${h + 1}/${hunks.length}: already applied (skipped). ${loc.note ?? ''}`.trim());
        continue;
      }

      if (loc.kind === 'conflict') {
        skippedConflicts++;
        logWith(opts.logger, `[diff] Hunk ${h + 1}/${hunks.length}: CONFLICT (skipped). ${loc.note}`);
        continue;
      }

      if (loc.kind === 'unanchored') {
        skippedUnanchored++;
        logWith(opts.logger, `[diff] Hunk ${h + 1}/${hunks.length}: UNANCHORED (skipped). ${loc.note}`);
        continue;
      }

      startIdx = loc.startIdx;
      if (loc.hunkToApply) hunkToApply = loc.hunkToApply;

      if (loc.note) logWith(opts.logger, `[diff] Hunk ${h + 1}/${hunks.length}: ${loc.note}`);
    } else {
      if (opts.bestEffort) {
        const pre = extractPreimageLines(hunk);
        const found = findBestContiguousMatch(lines, pre, expectedIdx);
        if (found >= 0) startIdx = found;
      }
    }

    const res = applyHunkAt(lines, startIdx, hunkToApply);

    deltaFromApplied += res.delta;
    totalAdded += res.added;
    totalRemoved += res.removed;
    appliedHunks++;
  }

  const endWithNewline = hasTrailingNewline;

  return {
    text: lines.join('\n') + (endWithNewline ? '\n' : ''),
    appliedHunks,
    skippedConflicts,
    skippedAlreadyApplied,
    skippedUnanchored,
    added: totalAdded,
    removed: totalRemoved,
  };
}

function normalizeWorkspaceRelPath(p: string): string {
  const raw = String(p ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const normalized = path.posix.normalize(raw);

  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized)) {
    throw new Error(`Unsafe/invalid target path from diff: "${p}" -> "${normalized}"`);
  }

  return normalized;
}

async function ensureParentDir(ws: vscode.Uri, relPath: string): Promise<void> {
  const dir = path.posix.dirname(relPath);
  if (!dir || dir === '.' || dir === '/') return;
  const dirUri = vscode.Uri.joinPath(ws, dir);
  await vscode.workspace.fs.createDirectory(dirUri);
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

export async function applyDiffToWorkspace(
  diffText: string,
  selection?: DiffSelection,
  options?: ApplyDiffOptions
) {
  const logger = options?.logger;
  const bestEffort = options?.bestEffort ?? true;
  const dryRun = options?.dryRun ?? false;

  const validate = options?.validate ?? true;
  const allowUnanchored = options?.allowUnanchored ?? false;
  const throwOnConflict = options?.throwOnConflict ?? false;

  const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!ws) throw new Error('No workspace folder is open.');

  const model = parseUnifiedDiff(diffText);
  logWith(
    logger,
    `[diff] Parsed diff: ${model.files.length} file(s). dryRun=${dryRun} validate=${validate} bestEffort=${bestEffort} allowUnanchored=${allowUnanchored}`
  );
  logWith(logger, `[diff] Workspace root: ${ws.fsPath}`);

  const stats = {
    appliedFiles: 0,
    appliedHunks: 0,
    skippedFiles: 0,
    skippedHunks: 0,
    conflictedHunks: 0,
    alreadyAppliedHunks: 0,
    unanchoredHunks: 0,
    warnings: [] as string[],
  };

  const errors: string[] = [];

  for (const file of model.files) {
    try {
      const selByKey: any = selection?.files?.[file.key as any];
      const selByPath: any = selection?.files?.[file.path as any];
      const sel: any = selByKey ?? selByPath;

      const applyFile = (sel?.apply ?? sel?.applyFile ?? !file.isBinary) && !file.isBinary;

      logWith(
        logger,
        `[diff] File: status=${file.status} binary=${file.isBinary} key="${file.key}" path="${file.path}" hunks=${file.hunks.length} applyFile=${applyFile}`
      );

      if (!applyFile) {
        stats.skippedFiles++;
        stats.skippedHunks += file.hunks.length;
        continue;
      }

      const hunksMask =
        Array.isArray(sel?.hunks) && sel.hunks.length === file.hunks.length ? (sel.hunks as boolean[]) : file.hunks.map(() => true);

      const selectedHunks = hunksMask.filter(Boolean).length;
      
      const isHunklessChange = file.hunks.length === 0 && (file.status === 'added' || file.status === 'deleted' || file.status === 'renamed');
      
      if (selectedHunks === 0 && !isHunklessChange) {
        logWith(logger, `[diff] Skipping file (0 hunks selected): ${file.path}`);
        stats.skippedFiles++;
        stats.skippedHunks += file.hunks.length;
        continue;
      }

      // Handle rename
      if (file.status === 'renamed' && file.oldPath && file.newPath) {
        const oldRel = normalizeWorkspaceRelPath(file.oldPath);
        const newRel = normalizeWorkspaceRelPath(file.newPath);
        const oldUri = vscode.Uri.joinPath(ws, oldRel);
        const newUri = vscode.Uri.joinPath(ws, newRel);
        const oldExists = await exists(oldUri);
        const newExists = await exists(newUri);

        if (!dryRun && oldExists && !newExists) {
          try {
            await ensureParentDir(ws, newRel);
            await vscode.workspace.fs.rename(oldUri, newUri, { overwrite: false });
            logWith(logger, `[diff] Renamed ${oldRel} -> ${newRel}`);
          } catch (e: any) {
            stats.warnings.push(`Rename failed (continuing): ${oldRel} -> ${newRel}. ${e?.message ?? String(e)}`);
            logWith(logger, `[diff] WARN: Rename failed: ${e?.message ?? String(e)}`);
          }
        }
      }

      const relPath = normalizeWorkspaceRelPath(file.path);
      const targetUri = vscode.Uri.joinPath(ws, relPath);

      // Handle deletion
      if (file.status === 'deleted') {
        const targetExists = await exists(targetUri);
        if (!targetExists) {
          logWith(logger, `[diff] Delete: file already missing (skipped): ${relPath}`);
          stats.skippedFiles++;
          stats.alreadyAppliedHunks += selectedHunks;
          stats.skippedHunks += file.hunks.length;
          continue;
        }

        if (validate && file.hunks.length) {
          let originalText = '';
          try {
            const bytes = await vscode.workspace.fs.readFile(targetUri);
            originalText = Buffer.from(bytes).toString('utf8');
          } catch {
            originalText = '';
          }
          const { lines } = splitTextToLines(originalText);
          let conflicts = 0;
          let unanchored = 0;
          for (let h = 0; h < file.hunks.length; h++) {
            if (!hunksMask[h]) continue;
            const hunk = file.hunks[h];
            const expectedIdx = Math.max(0, (hunk.oldStart || 1) - 1);
            const loc = locateHunk(lines, hunk, expectedIdx, allowUnanchored, 0);
            if (loc.kind === 'conflict') conflicts++;
            if (loc.kind === 'unanchored') unanchored++;
          }
          if (conflicts > 0 || unanchored > 0) {
            stats.conflictedHunks += conflicts;
            stats.unanchoredHunks += unanchored;
            stats.skippedFiles++;
            stats.skippedHunks += file.hunks.length;
            logWith(logger, `[diff] Delete: SKIPPED ${relPath} due to validation failure.`);
            continue;
          }
        }

        if (!dryRun) {
          try {
            await vscode.workspace.fs.delete(targetUri, { recursive: false, useTrash: false });
            logWith(logger, `[diff] Deleted ${relPath}`);
          } catch (e: any) {
            stats.warnings.push(`Delete failed: ${relPath}. ${e?.message}`);
            logWith(logger, `[diff] WARN: Delete failed: ${e?.message}`);
          }
        }
        stats.appliedFiles++;
        stats.appliedHunks += selectedHunks;
        stats.skippedHunks += (file.hunks.length - selectedHunks);
        continue;
      }

      // Handle additions/modifications
      let originalText = '';
      let targetExisted = true;
      try {
        const bytes = await vscode.workspace.fs.readFile(targetUri);
        originalText = Buffer.from(bytes).toString('utf8');
      } catch {
        originalText = '';
        targetExisted = false;
        logWith(logger, `[diff] Target not found/readable; treating as empty: ${relPath}`);
      }

      const res = applySelectedHunksToText(originalText, file.hunks, hunksMask, {
        bestEffort,
        validate,
        allowUnanchored,
        logger,
      });

      stats.conflictedHunks += res.skippedConflicts;
      stats.alreadyAppliedHunks += res.skippedAlreadyApplied;
      stats.unanchoredHunks += res.skippedUnanchored;

      const actuallyApplied = res.appliedHunks;

      logWith(
        logger,
        `[diff] Applied ${actuallyApplied}/${file.hunks.length} hunk(s) to ${relPath}. +${res.added} -${res.removed}`
      );

      if (!dryRun) {
        const shouldWrite = 
            actuallyApplied > 0 || 
            (file.status === 'added' && !targetExisted && selectedHunks === 0) ||
            (file.status === 'renamed' && !targetExisted && selectedHunks === 0);

        if (shouldWrite) {
          await ensureParentDir(ws, relPath);
          await vscode.workspace.fs.writeFile(targetUri, Buffer.from(res.text, 'utf8'));
          logWith(logger, `[diff] Wrote ${relPath} (size=${res.text.length})`);
        } else {
          logWith(logger, `[diff] No content change for ${relPath}; skipping write.`);
        }
      }

      stats.appliedFiles++;
      stats.appliedHunks += actuallyApplied;
      stats.skippedHunks += (file.hunks.length - actuallyApplied);

    } catch (e: any) {
      const msg = `Failed applying file "${file.path}": ${e?.message ?? String(e)}`;
      errors.push(msg);
      stats.skippedFiles++;
      stats.skippedHunks += file.hunks.length;
      logWith(logger, `[diff] ERROR: ${msg}`);
    }
  }

  logWith(
    logger,
    `[diff] Done. appliedFiles=${stats.appliedFiles} appliedHunks=${stats.appliedHunks} skippedFiles=${stats.skippedFiles}`
  );

  if (throwOnConflict && (stats.conflictedHunks > 0 || stats.unanchoredHunks > 0)) {
    errors.push(`Conflicts encountered: conflictedHunks=${stats.conflictedHunks} unanchoredHunks=${stats.unanchoredHunks}`);
  }

  if (errors.length) {
    throw new Error(`Diff apply completed with ${errors.length} error(s). First: ${errors[0]}`);
  }

  return stats;
}

export function applyHunksToText(
  originalText: string,
  hunks: DiffHunk[],
  hunkMask?: boolean[],
  options?: Pick<ApplyDiffOptions, 'bestEffort' | 'validate' | 'allowUnanchored' | 'logger'>
): {
  text: string;
  appliedHunks: number;
  skippedConflicts: number;
  skippedAlreadyApplied: number;
  skippedUnanchored: number;
  added: number;
  removed: number;
} {
  const mask =
    Array.isArray(hunkMask) && hunkMask.length === hunks.length ? (hunkMask as boolean[]) : hunks.map(() => true);

  const bestEffort = options?.bestEffort ?? true;
  const validate = options?.validate ?? true;
  const allowUnanchored = options?.allowUnanchored ?? false;

  return applySelectedHunksToText(originalText, hunks, mask, {
    bestEffort,
    validate,
    allowUnanchored,
    logger: options?.logger,
  });
}

/**
 * Creates an inverted version of a hunk (swapping addition/removal lines and counts).
 * Used for "Declining" a hunk (removing it from the Expected state).
 */
export function invertHunk(hunk: DiffHunk): DiffHunk {
  // Avoid variable shadowing: 'lines' instead of 'newLines' for the mapped array
  const invertedLines = (hunk.lines || []).map(line => {
    if (line.startsWith('+')) return '-' + line.slice(1);
    if (line.startsWith('-')) return '+' + line.slice(1);
    return line;
  });

  // Swap counts
  const oldStart = hunk.newStart;
  const oldLines = hunk.newLines;
  const newStart = hunk.oldStart;
  const newLines = hunk.oldLines;

  // Rebuild header: @@ -oldStart,oldLines +newStart,newLines @@ suffix
  const suffix = hunkHeaderSuffix(hunk);
  const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@${suffix}`;

  return {
    header,
    oldStart,
    oldLines,
    newStart,
    newLines,
    lines: invertedLines
  };
}

