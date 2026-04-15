import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs/promises';

export type FileSnapshotEntry = {
  path: string; // workspace-relative posix
  exists: boolean;
  isBinary: boolean;
  text: string; // normalized to LF (only for non-binary, non-truncated)
  md5: string; // md5 over canonicalized text (LF, ignore trailing newline)
  note?: string;
};

export interface FilesSnapshot {
  capturedAt: number;
  files: Record<string, FileSnapshotEntry>; // keyed by entry.path
  includedFiles: string[];
}

export interface TaskFilesSnapshot extends FilesSnapshot {
  taskId: string;
  projectId?: string;
}

const BINARY_EXTS = new Set([
  // Images
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.cur',
  '.bmp', '.tif', '.tiff',
  '.svg',
  '.heic', '.heif', '.avif', '.jp2',

  // Docs
  '.pdf',

  // Python bytecode / binary-ish artifacts
  '.pyc', '.pyo', '.pyd',

  // Archives
  '.zip', '.gz', '.bz2', '.xz', '.7z', '.rar', '.tar', '.tgz',

  // Audio/Video
  '.mp3', '.mp4', '.mov', '.mkv', '.wav', '.flac', '.m4a', '.ogg', '.webm',

  // Fonts
  '.ttf', '.otf', '.woff', '.woff2', '.eot',

  // Executables / libs
  '.jar', '.exe', '.dll', '.so', '.dylib',

  // Data / binary blobs
  '.bin', '.dat', '.db', '.sqlite', '.sqlite3', '.wasm',

  // VS Code extension packages
  '.vsix',

  // Design binaries
  '.psd', '.ai', '.eps', '.sketch'
]);

function splitTextToLines(text: string): { lines: string[]; hasTrailingNewline: boolean } {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (normalized.length === 0) return { lines: [], hasTrailingNewline: false };

  const hasTrailingNewline = normalized.endsWith('\n');
  const raw = normalized.split('\n');
  if (hasTrailingNewline) raw.pop();
  return { lines: raw, hasTrailingNewline };
}

function canonicalizeForMd5(text: string): string {
  const { lines } = splitTextToLines(text);
  return lines.join('\n');
}

function md5TextCanonical(text: string): string {
  return crypto.createHash('md5').update(canonicalizeForMd5(text), 'utf8').digest('hex');
}

function looksBinaryByExt(relPath: string): boolean {
  const ext = path.extname(relPath || '').toLowerCase();
  if (!ext) return false;
  return BINARY_EXTS.has(ext);
}

function sniffBinaryBuffer(buf: Uint8Array): boolean {
  const b = Buffer.from(buf);
  const chunk = b.subarray(0, Math.min(b.length, 1024));
  return chunk.includes(0);
}

function normalizeWorkspaceRelPath(p: string): string | null {
  const raw = String(p ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const norm = path.posix.normalize(raw);
  if (!norm || norm === '.' || norm.startsWith('..') || path.posix.isAbsolute(norm)) return null;
  return norm;
}

/**
 * Capture a snapshot of selected files as they exist on disk (best-effort).
 * - Text files are normalized to LF.
 * - Binary files are recorded with empty text.
 * - Supports virtual context paths via opts.contextFolders.
 */
export async function captureFilesSnapshot(
  includedFiles: string[],
  opts?: { maxBytes?: number; contextFolders?: { path: string; description: string }[] }
): Promise<FilesSnapshot> {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!ws) throw new Error('No workspace folder is open.');

  const capturedAt = Date.now();
  const files: Record<string, FileSnapshotEntry> = {};
  const allPaths: string[] = [];

  const maxBytes = Math.max(32 * 1024, Number(opts?.maxBytes ?? 1_200_000));

  for (const pRaw of includedFiles || []) {
    const rel = normalizeWorkspaceRelPath(pRaw);
    if (!rel) continue;

    let uri: vscode.Uri | null = null;

    // Check for virtual context path: context/<folderName>/<relPath>
    if (rel.startsWith('context/') && opts?.contextFolders) {
        const parts = rel.split('/');
        if (parts.length >= 3) {
            const folderName = parts[1];
            const rest = parts.slice(2).join('/');
            const folder = opts.contextFolders.find(f => path.basename(f.path) === folderName);
            if (folder) {
                uri = vscode.Uri.file(path.join(folder.path, rest));
            }
        }
    }

    // Default to workspace path
    if (!uri) {
        uri = vscode.Uri.joinPath(ws, rel);
    }

    await processFile(uri, rel, files, maxBytes);
    if (files[rel]) allPaths.push(rel);
  }

  return {
    capturedAt,
    files,
    includedFiles: allPaths,
  };
}

async function processFile(
    uri: vscode.Uri, 
    relKey: string, 
    files: Record<string, FileSnapshotEntry>, 
    maxBytes: number
) {
    try {
      // Use fs.stat for local files (handles context folders which are outside workspace)
      // or vscode.workspace.fs.stat for virtual filesystems.
      // Since context folders are typically local, we try to use vscode API first which abstracts both.
      
      const st = await vscode.workspace.fs.stat(uri);

      let isBinary = looksBinaryByExt(relKey);

      if (st.size > maxBytes) {
        files[relKey] = {
          path: relKey,
          exists: true,
          isBinary: true,
          text: '',
          md5: md5TextCanonical(''),
          note: `snapshot skipped: file too large (${st.size} bytes > ${maxBytes} bytes)`
        };
        return;
      }

      const bytes = await vscode.workspace.fs.readFile(uri);

      if (!isBinary) {
        isBinary = sniffBinaryBuffer(bytes);
      }

      if (isBinary) {
        files[relKey] = {
          path: relKey,
          exists: true,
          isBinary: true,
          text: '',
          md5: md5TextCanonical(''),
        };
        return;
      }

      const text = Buffer.from(bytes).toString('utf8').replace(/\r\n/g, '\n');
      files[relKey] = {
        path: relKey,
        exists: true,
        isBinary: false,
        text,
        md5: md5TextCanonical(text),
      };
    } catch {
      files[relKey] = {
        path: relKey,
        exists: false,
        isBinary: false,
        text: '',
        md5: md5TextCanonical(''),
        note: 'snapshot missing: file not found or unreadable'
      };
    }
}

export class TaskSnapshotStore {
  private static readonly byTaskId = new Map<string, TaskFilesSnapshot>();

  static set(snapshot: TaskFilesSnapshot): void {
    this.byTaskId.set(snapshot.taskId, snapshot);
  }

  static get(taskId: string | undefined | null): TaskFilesSnapshot | undefined {
    if (!taskId) return undefined;
    return this.byTaskId.get(taskId);
  }

  static delete(taskId: string | undefined | null): void {
    if (!taskId) return;
    this.byTaskId.delete(taskId);
  }

  static clear(): void {
    this.byTaskId.clear();
  }
}

