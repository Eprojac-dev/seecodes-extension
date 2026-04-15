import * as vscode from "vscode";
import * as path from "path";
import { parseUnifiedDiff } from "../diff/parser";
import type { DiffFile, DiffHunk, DiffModel } from "../diff/types";
import type { TaiDiffHunk, TaiDiffLine, TaiFileDiff } from "./document";

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".icns",
  ".cur",
  ".bmp",
  ".tif",
  ".tiff",
  ".svg",
  ".heic",
  ".heif",
  ".avif",
  ".jp2",
  ".pdf",
  ".zip",
  ".gz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".tar",
  ".tgz",
  ".mp3",
  ".mp4",
  ".mov",
  ".mkv",
  ".wav",
  ".flac",
  ".m4a",
  ".ogg",
  ".webm",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".eot",
  ".jar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".dat",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".wasm",
  ".vsix",
  ".psd",
  ".ai",
  ".eps",
  ".sketch",
]);

const EXCLUDED_DIRS = [
  ".git",
  ".idea",
  ".vscode",
  "node_modules",
  "dist",
  "out",
  "target",
  "bin",
];

const DOTFILE_RE = /(^|\/)\.[^/]+/;

function normalizeRelPath(rawPath: string): string | null {
  const raw = String(rawPath ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  const norm = path.posix.normalize(raw);
  if (!norm || norm === "." || norm.startsWith("..") || path.posix.isAbsolute(norm)) {
    return null;
  }
  return norm;
}

function isBinaryPath(relPath: string): boolean {
  const ext = path.posix.extname(relPath || "").toLowerCase();
  return ext ? BINARY_EXTS.has(ext) : false;
}

function isExcludedDir(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return EXCLUDED_DIRS.some((dir) => lower === dir || lower.startsWith(`${dir}/`));
}

function shouldTrackPath(relPath: string): boolean {
  if (!relPath) return false;
  if (isBinaryPath(relPath)) return false;
  if (isExcludedDir(relPath)) return false;
  if (DOTFILE_RE.test(relPath)) return false;
  return true;
}

export function buildWorkspaceFileLists(
  rootPath: string,
  uris: vscode.Uri[]
): { files: string[]; excludedFiles: string[] } {
  const files: string[] = [];
  const excludedFiles: string[] = [];

  for (const uri of uris) {
    const rel = normalizeRelPath(path.relative(rootPath, uri.fsPath));
    if (!rel) continue;
    if (shouldTrackPath(rel)) {
      files.push(rel);
    } else {
      excludedFiles.push(rel);
    }
  }

  return {
    files: files.sort(),
    excludedFiles: excludedFiles.sort(),
  };
}

export function convertUnifiedDiffToTai(diffText: string): TaiFileDiff[] {
  const model = parseUnifiedDiff(diffText || "");
  return convertDiffModelToTai(model);
}

export function convertDiffModelToTai(model: DiffModel): TaiFileDiff[] {
  const diffs: TaiFileDiff[] = [];
  for (const file of model.files || []) {
    const taiFile = convertDiffFile(file);
    if (taiFile) diffs.push(taiFile);
  }
  return diffs;
}

function convertDiffFile(file: DiffFile): TaiFileDiff | null {
  const filePath = file.newPath || file.path || file.oldPath || "";
  if (!filePath) return null;
  const status =
    file.status === "renamed"
      ? "modified"
      : (file.status as "added" | "modified" | "deleted");
  const hunks = (file.hunks || []).map(convertDiffHunk);
  const additions = hunks.reduce(
    (acc, h) => acc + h.lines.filter((l) => l.type === "addition").length,
    0
  );
  const deletions = hunks.reduce(
    (acc, h) => acc + h.lines.filter((l) => l.type === "deletion").length,
    0
  );

  return {
    id: `${filePath}-${Math.random().toString(36).slice(2, 8)}`,
    filePath,
    status: status || "modified",
    additions,
    deletions,
    hunks,
    applied: false,
  };
}

function convertDiffHunk(hunk: DiffHunk): TaiDiffHunk {
  let oldLine = hunk.oldStart || 0;
  let newLine = hunk.newStart || 0;
  const lines: TaiDiffLine[] = [];

  for (const raw of hunk.lines || []) {
    if (!raw) continue;
    const prefix = raw[0];
    const content = raw.startsWith(" ") || raw.startsWith("+") || raw.startsWith("-")
      ? raw.slice(1)
      : raw;

    if (prefix === "+") {
      lines.push({
        type: "addition",
        content,
        newLineNumber: newLine || undefined,
      });
      newLine += 1;
      continue;
    }

    if (prefix === "-") {
      lines.push({
        type: "deletion",
        content,
        oldLineNumber: oldLine || undefined,
      });
      oldLine += 1;
      continue;
    }

    lines.push({
      type: "context",
      content,
      oldLineNumber: oldLine || undefined,
      newLineNumber: newLine || undefined,
    });
    oldLine += 1;
    newLine += 1;
  }

  return {
    id: `hunk-${Math.random().toString(36).slice(2, 8)}`,
    oldStart: hunk.oldStart || 0,
    newStart: hunk.newStart || 0,
    lines,
  };
}

export async function applyTaiDiffs(
  root: vscode.Uri,
  diffs: TaiFileDiff[]
): Promise<string[]> {
  const changedPaths: string[] = [];

  for (const diff of diffs) {
    const relPath = normalizeRelPath(diff.filePath);
    if (!relPath || isBinaryPath(relPath)) continue;

    const uri = vscode.Uri.joinPath(root, relPath);

    if (diff.status === "deleted") {
      try {
        await vscode.workspace.fs.delete(uri, { useTrash: false });
        changedPaths.push(relPath);
      } catch {
        // ignore delete failures
      }
      continue;
    }

    let current = "";
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      current = Buffer.from(bytes).toString("utf8");
    } catch {
      current = "";
    }

    const next = applyTaiHunksToText(current, diff.hunks || []);
    if (next !== current || diff.status === "added") {
      await ensureParentDir(root, relPath);
      await vscode.workspace.fs.writeFile(uri, Buffer.from(next, "utf8"));
      changedPaths.push(relPath);
    }
  }

  return changedPaths;
}

function applyTaiHunksToText(baseText: string, hunks: TaiDiffHunk[]): string {
  if (!hunks.length) return baseText;

  const lines = baseText.length ? baseText.split("\n") : [];
  let offset = 0;

  for (const hunk of hunks) {
    if (hunk.rejected) continue;

    const start = Math.max(0, (hunk.oldStart || 1) - 1 + offset);
    let idx = Math.min(start, lines.length);

    for (const line of hunk.lines || []) {
      if (line.type === "context") {
        idx += 1;
        continue;
      }

      if (line.type === "deletion") {
        if (idx < lines.length) {
          lines.splice(idx, 1);
          offset -= 1;
        }
        continue;
      }

      if (line.type === "addition") {
        lines.splice(idx, 0, line.content);
        idx += 1;
        offset += 1;
      }
    }
  }

  return lines.join("\n");
}

async function ensureParentDir(root: vscode.Uri, relPath: string) {
  const dir = path.posix.dirname(relPath);
  if (!dir || dir === ".") return;
  const target = vscode.Uri.joinPath(root, dir);
  await vscode.workspace.fs.createDirectory(target);
}

