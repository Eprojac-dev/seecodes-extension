import * as vscode from 'vscode';
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as nodePath from 'path';
import { exchangeLaunchCode } from './api';
import { detectIssueFromBranchName } from './jira/issueDetection';
import { logError, logInfo } from './log';

export type TaskSession = {
  apiBaseUrl: string;

  projectId: string;

  /**
   * Jira issue key / task identifier currently bound to this VS Code window.
   * This is the canonical task id used across the extension and backend APIs.
   */
  taskId: string;

  /**
   * Task-scoped bearer permit.
   * One-time Jira launch links are exchanged for this value before the session is stored.
   */
  permitKey: string;

  /**
   * Unix seconds, if extracted from permit payload. Optional but helpful for UI.
   */
  expiresAt?: number;

  /**
   * Stored at (ms since epoch).
   */
  storedAt: number;

  lastUsedAt?: number;

  statusLanguage?: string;
};

type StoredTaskSession = TaskSession & {
  lastUsedAt?: number;
};

type TaskSessionStore = {
  version: 1;
  lastTaskId: string | null;
  sessions: Record<string, StoredTaskSession>;
};

type BranchHints = {
  branchName: string | null;
  issueKey: string | null;
  updatedAt: number;
};

const LEGACY_SESSION_SECRET_KEY = 'seecodes.b2b.taskSession.v1';
const SESSION_SECRET_KEY_PREFIX = 'seecodes.b2b.taskSession.v2';
const BRANCH_HINT_TTL_MS = 15_000;
const SUPPORTED_TASK_API_ORIGIN = 'https://dev.seecodes.com';
const SUPPORTED_TASK_API_PATHS = new Set<string>(['', '/eu', '/uk']);

function normalizeBaseUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.endsWith('/') ? s.slice(0, -1) : s;
}

type ParsedTaskLink = {
  apiBaseUrl: string;
  projectId: string;
  taskId: string;
  permitKey: string;
  expiresAt?: number;
  statusLanguage?: string;
};

function sanitizeTaskApiBaseUrl(raw: string, source: string): string {
  const normalized = normalizeBaseUrl(String(raw || ''));
  if (!normalized) {
    throw new Error(`Missing SeeCodes backend URL in ${source}.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`Invalid SeeCodes backend URL in ${source}.`);
  }

  if (parsed.protocol !== 'https:' || parsed.origin !== SUPPORTED_TASK_API_ORIGIN) {
    throw new Error(
      'Unsupported SeeCodes backend URL. Generate a fresh Jira link or reset seeCodes.apiBaseUrl to the default SeeCodes route.'
    );
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname === '/us') {
    pathname = '';
  }

  if (!SUPPORTED_TASK_API_PATHS.has(pathname)) {
    throw new Error(
      'Unsupported SeeCodes backend route. Only https://dev.seecodes.com, https://dev.seecodes.com/eu, and https://dev.seecodes.com/uk are allowed.'
    );
  }

  return `${parsed.origin}${pathname}`;
}

function launchCodePlaceholder(code: string): string {
  return `launch:${code}`;
}

function isLaunchCodePlaceholder(value: string): boolean {
  return String(value || '').startsWith('launch:');
}

function launchCodeFromPlaceholder(value: string): string | null {
  if (!isLaunchCodePlaceholder(value)) return null;
  const code = String(value || '').slice('launch:'.length).trim();
  return code || null;
}

function safeJsonParse<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function isSafeId(s: string, maxLen: number): boolean {
  if (!s) return false;
  if (s.length > maxLen) return false;
  // Keep it permissive but safe-ish for UI.
  return !/[\s]/.test(s);
}

function base64UrlDecodeToString(part: string): string {
  const s = String(part || '').trim();
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64').toString('utf8');
}

function tryExtractExpFromJwtLike(token: string): number | undefined {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payloadRaw = base64UrlDecodeToString(parts[1]);
    const payload: any = JSON.parse(payloadRaw);
    const exp = Number(payload?.exp);
    if (!Number.isFinite(exp) || exp <= 0) return undefined;
    return Math.trunc(exp);
  } catch {
    return undefined;
  }
}

function canonicalizeTaskId(rawTaskId: string): string {
  const trimmed = String(rawTaskId || '').trim();
  if (!trimmed) return '';
  return detectIssueFromBranchName(trimmed)?.issueKey || trimmed;
}

function normalizeWorkspacePathForKey(rawPath: string): string {
  const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return normalized.toLowerCase();
  }
  return normalized;
}

function buildWorkspaceIdentity(): string {
  if (vscode.workspace.workspaceFile) {
    return `workspace-file:${normalizeWorkspacePathForKey(
      vscode.workspace.workspaceFile.fsPath || vscode.workspace.workspaceFile.toString()
    )}`;
  }

  const folders = vscode.workspace.workspaceFolders;
  if (folders?.length) {
    const joined = folders
      .map((folder) => normalizeWorkspacePathForKey(folder.uri.fsPath || folder.uri.toString()))
      .sort()
      .join('|');
    return `workspace-folders:${joined}`;
  }

  const activeUri = vscode.window.activeTextEditor?.document?.uri;
  if (activeUri?.scheme === 'file') {
    return `loose-file:${normalizeWorkspacePathForKey(nodePath.dirname(activeUri.fsPath))}`;
  }

  return 'no-workspace';
}

function buildWorkspaceSessionKey(identity: string): string {
  const digest = createHash('sha256').update(identity, 'utf8').digest('hex');
  return `${SESSION_SECRET_KEY_PREFIX}.${digest.slice(0, 40)}`;
}

function createEmptyStore(): TaskSessionStore {
  return {
    version: 1,
    lastTaskId: null,
    sessions: {},
  };
}

function normalizeStoredSession(input: unknown): StoredTaskSession | null {
  if (!input || typeof input !== 'object') return null;

  const raw = input as Partial<StoredTaskSession>;
  const taskId = canonicalizeTaskId(String(raw.taskId || ''));
  const detectedFromTaskId = detectIssueFromBranchName(taskId);
  const projectId = String(detectedFromTaskId?.projectKey || raw.projectId || '').trim();
  const permitKey = String(raw.permitKey || '').trim();
  let apiBaseUrl = '';

  try {
    apiBaseUrl = sanitizeTaskApiBaseUrl(String(raw.apiBaseUrl || '').trim(), 'stored session');
  } catch {
    return null;
  }

  if (!isSafeId(projectId, 200)) return null;
  if (!isSafeId(taskId, 200)) return null;
  if (!permitKey || isLaunchCodePlaceholder(permitKey)) return null;

  const storedAt = Math.trunc(Number(raw.storedAt || Date.now()));
  const lastUsedAtRaw =
    raw.lastUsedAt !== undefined && raw.lastUsedAt !== null
      ? Math.trunc(Number(raw.lastUsedAt))
      : undefined;

  const expiresAt = raw.expiresAt
    ? Math.trunc(Number(raw.expiresAt))
    : tryExtractExpFromJwtLike(permitKey);

  const statusLanguage =
    typeof raw.statusLanguage === 'string' && raw.statusLanguage.trim()
      ? raw.statusLanguage.trim()
      : undefined;

  return {
    apiBaseUrl,
    projectId,
    taskId,
    permitKey,
    expiresAt,
    storedAt: Number.isFinite(storedAt) && storedAt > 0 ? storedAt : Date.now(),
    lastUsedAt:
      typeof lastUsedAtRaw === 'number' && Number.isFinite(lastUsedAtRaw) && lastUsedAtRaw > 0
        ? lastUsedAtRaw
        : undefined,
    statusLanguage,
  };
}

function coerceStore(input: unknown): TaskSessionStore {
  const empty = createEmptyStore();
  if (!input || typeof input !== 'object') return empty;

  const raw = input as Record<string, unknown>;

  if (raw.version === 1 && raw.sessions && typeof raw.sessions === 'object') {
    const out = createEmptyStore();
    const sessions = raw.sessions as Record<string, unknown>;

    for (const value of Object.values(sessions)) {
      const normalized = normalizeStoredSession(value);
      if (normalized) {
        out.sessions[normalized.taskId] = normalized;
      }
    }

    const requestedLastTaskId =
      typeof raw.lastTaskId === 'string' ? canonicalizeTaskId(raw.lastTaskId) : null;
    out.lastTaskId =
      requestedLastTaskId && out.sessions[requestedLastTaskId]
        ? requestedLastTaskId
        : Object.keys(out.sessions).sort()[0] || null;
    return out;
  }

  const single = normalizeStoredSession(input);
  if (single) {
    const out = createEmptyStore();
    out.sessions[single.taskId] = single;
    out.lastTaskId = single.taskId;
    return out;
  }

  return empty;
}

function computeEffectiveExpiry(session: StoredTaskSession, nowMs: number = Date.now()): number {
  const storedSec = Math.floor(Number(session.storedAt || nowMs) / 1000);
  const lastUsedSec = session.lastUsedAt
    ? Math.floor(Number(session.lastUsedAt) / 1000)
    : storedSec;

  const initialExpiry = storedSec + 7 * 24 * 60 * 60;
  const rollingExpiry = Math.max(initialExpiry, lastUsedSec + 56 * 60 * 60);
  const backendExpiry = session.expiresAt
    ? Math.trunc(Number(session.expiresAt))
    : Number.MAX_SAFE_INTEGER;

  return Math.min(rollingExpiry, backendExpiry);
}

function isExpired(session: StoredTaskSession, nowMs: number = Date.now()): boolean {
  return Math.floor(nowMs / 1000) >= computeEffectiveExpiry(session, nowMs);
}

function toPublicSession(session: StoredTaskSession): TaskSession {
  return {
    apiBaseUrl: normalizeBaseUrl(session.apiBaseUrl),
    projectId: session.projectId,
    taskId: session.taskId,
    permitKey: session.permitKey,
    expiresAt: computeEffectiveExpiry(session),
    storedAt: session.storedAt,
    lastUsedAt: session.lastUsedAt,
    statusLanguage: session.statusLanguage,
  };
}

function selectSessionForUi(store: TaskSessionStore, branchIssueKey: string | null): StoredTaskSession | null {
  if (branchIssueKey && store.sessions[branchIssueKey]) {
    return store.sessions[branchIssueKey];
  }

  if (store.lastTaskId && store.sessions[store.lastTaskId]) {
    return store.sessions[store.lastTaskId];
  }

  const firstTaskId = Object.keys(store.sessions).sort()[0];
  return firstTaskId ? store.sessions[firstTaskId] : null;
}

function selectActiveSession(store: TaskSessionStore, branchIssueKey: string | null): StoredTaskSession | null {
  if (branchIssueKey) {
    return store.sessions[branchIssueKey] || null;
  }

  return selectSessionForUi(store, null);
}

function pruneStore(store: TaskSessionStore, nowMs: number = Date.now()): { store: TaskSessionStore; changed: boolean } {
  const next = createEmptyStore();
  let changed = false;

  for (const [taskId, session] of Object.entries(store.sessions || {})) {
    const normalized = normalizeStoredSession(session);
    if (!normalized) {
      changed = true;
      continue;
    }

    if (isExpired(normalized, nowMs)) {
      changed = true;
      continue;
    }

    next.sessions[normalized.taskId] = normalized;
    if (normalized.taskId !== taskId) {
      changed = true;
    }
  }

  const desiredLastTaskId =
    store.lastTaskId && next.sessions[store.lastTaskId]
      ? store.lastTaskId
      : Object.keys(next.sessions).sort()[0] || null;

  next.lastTaskId = desiredLastTaskId;

  if ((store.lastTaskId || null) !== desiredLastTaskId) {
    changed = true;
  }

  return { store: next, changed };
}

function inferTaskApiBaseUrl(uri: vscode.Uri, fallbackBaseUrl: string, query: URLSearchParams): string {
  const explicit = String(query.get('baseUrl') || '').trim();
  if (explicit) {
    return sanitizeTaskApiBaseUrl(explicit, 'task link');
  }

  if (uri.scheme === 'https' || uri.scheme === 'http') {
    const linkPath = String(uri.path || '');
    const parts = linkPath.split('/');
    const launchIdx = parts.indexOf('v1');
    const routePrefix = launchIdx > 0 ? parts.slice(0, launchIdx).join('/') : '';
    return sanitizeTaskApiBaseUrl(`${uri.scheme}://${uri.authority}${routePrefix}`, 'task link');
  }

  return sanitizeTaskApiBaseUrl(fallbackBaseUrl, 'SeeCodes configuration');
}

function parseTaskLinkFields(uri: vscode.Uri, apiBaseUrl: string): ParsedTaskLink {
  const linkPath = String(uri?.path || '');
  const q = new URLSearchParams(String(uri?.query || ''));

  let projectId = '';
  let taskId = '';
  const launchCode = String(q.get('code') || q.get('c') || q.get('launchCode') || '').trim();
  const legacyPermit = String(
    q.get('key') || q.get('k') || q.get('permitKey') || q.get('token') || ''
  ).trim();
  if (!launchCode && legacyPermit) {
    throw new Error(
      'Legacy key-based task links are disabled. Generate a fresh Jira VS Code task link that uses a one-time "code" parameter.'
    );
  }
  let permitKey = launchCode ? launchCodePlaceholder(launchCode) : '';
  const statusLanguage = String(q.get('statusLanguage') || '').trim() || undefined;

  if (q.has('p') && q.has('t')) {
      projectId = String(q.get('p') || '').trim();
      taskId = canonicalizeTaskId(String(q.get('t') || '').trim());
  } else {
      const parts = linkPath.split('/').filter(Boolean);
      const idxProject = parts.indexOf('project');
      const idxTask = parts.indexOf('task');
      if (idxProject >= 0 && idxTask >= 0 && idxTask === idxProject + 2) {
          projectId = decodeURIComponent(parts[idxProject + 1] || '').trim();
          taskId = canonicalizeTaskId(decodeURIComponent(parts[idxTask + 1] || '').trim());
      }
  }

  if (!projectId && taskId) {
      projectId = detectIssueFromBranchName(taskId)?.projectKey || '';
  }

  if (!isLaunchCodePlaceholder(permitKey) && permitKey.includes(' ')) {
      permitKey = permitKey.replace(/ /g, '+');
  }

  if (!isSafeId(projectId, 200)) throw new Error('Invalid projectId in task link.');
  if (!isSafeId(taskId, 200)) throw new Error('Invalid taskId in task link.');
  if (!permitKey) throw new Error('Missing one-time launch code in task link.');

  const parsedBaseUrl = inferTaskApiBaseUrl(uri, apiBaseUrl, q);

  let expiresAt = !isLaunchCodePlaceholder(permitKey) ? tryExtractExpFromJwtLike(permitKey) : undefined;

  if (!expiresAt && !isLaunchCodePlaceholder(permitKey) && q.has('expiresInDays')) {
      const days = Number(q.get('expiresInDays') || '');
      if (Number.isFinite(days) && days > 0 && expiresAt === undefined) {
          const localExp = Math.floor(Date.now() / 1000) + days * 24 * 60 * 60;
          if (!expiresAt || localExp < expiresAt) {
              expiresAt = localExp;
          }
      }
  }

  return { apiBaseUrl: parsedBaseUrl, projectId, taskId, permitKey, expiresAt, statusLanguage };
}

async function resolveLaunchSession(session: TaskSession): Promise<TaskSession> {
  const launchCode = launchCodeFromPlaceholder(session.permitKey);
  if (!launchCode) {
    return session;
  }

  const exchanged = await exchangeLaunchCode(session.apiBaseUrl, launchCode, {
    projectId: session.projectId,
    taskId: session.taskId,
  });

  return {
    apiBaseUrl: sanitizeTaskApiBaseUrl(session.apiBaseUrl, 'launch exchange'),
    projectId: exchanged.projectId,
    taskId: exchanged.taskId,
    permitKey: exchanged.permit,
    expiresAt: exchanged.expiresAt,
    storedAt: Date.now(),
    statusLanguage: session.statusLanguage,
  };
}

export function parseTaskSessionFromUri(uri: vscode.Uri, apiBaseUrl: string): TaskSession {
  const parsed = parseTaskLinkFields(uri, apiBaseUrl);
  return {
    apiBaseUrl: parsed.apiBaseUrl,
    projectId: parsed.projectId,
    taskId: parsed.taskId,
    permitKey: parsed.permitKey,
    expiresAt: parsed.expiresAt,
    storedAt: Date.now(),
    statusLanguage: parsed.statusLanguage,
  };
}

export function parseTaskSessionFromText(linkOrKey: string, apiBaseUrl: string): TaskSession {
  const raw = String(linkOrKey || '').trim();
  if (!raw) throw new Error('Empty input.');

  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('Paste the full task link from Jira.');
  }

  if (u.protocol !== 'vscode:' && u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw new Error('Expected a vscode:// or https:// task link.');
  }
  return parseTaskSessionFromUri(vscode.Uri.parse(raw), apiBaseUrl);
}

export class TaskSessionManager {
  private static readonly onDidChangeEmitter = new vscode.EventEmitter<TaskSession | null>();
  private static readonly branchHintsByWorkspaceKey = new Map<string, BranchHints>();

  readonly onDidChange = TaskSessionManager.onDidChangeEmitter.event;

  private workspaceIdentityCache: string | null = null;
  private workspaceSessionKeyCache: string | null = null;

  constructor(private readonly context: vscode.ExtensionContext) {}

  private apiBaseUrlFromConfig(): string {
    const cfg = vscode.workspace.getConfiguration('seeCodes');
    const base = cfg.get<string>('apiBaseUrl') || 'https://dev.seecodes.com';
    try {
      return sanitizeTaskApiBaseUrl(base, 'SeeCodes configuration');
    } catch {
      return SUPPORTED_TASK_API_ORIGIN;
    }
  }

  private workspaceIdentity(): string {
    if (!this.workspaceIdentityCache) {
      this.workspaceIdentityCache = buildWorkspaceIdentity();
    }
    return this.workspaceIdentityCache;
  }

  private workspaceSessionKey(): string {
    if (!this.workspaceSessionKeyCache) {
      this.workspaceSessionKeyCache = buildWorkspaceSessionKey(this.workspaceIdentity());
    }
    return this.workspaceSessionKeyCache;
  }

  private workspaceRootPath(): string | null {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
  }

  private async writeStore(store: TaskSessionStore): Promise<void> {
    const key = this.workspaceSessionKey();
    if (Object.keys(store.sessions).length === 0) {
      await this.context.secrets.delete(key);
      return;
    }
    await this.context.secrets.store(key, JSON.stringify(store));
  }

  private async tryMigrateLegacySession(branchIssueKey: string | null): Promise<TaskSessionStore | null> {
    if (!branchIssueKey) {
      return null;
    }

    const raw = await this.context.secrets.get(LEGACY_SESSION_SECRET_KEY);
    const legacy = normalizeStoredSession(safeJsonParse(raw));
    if (!legacy || legacy.taskId !== branchIssueKey || isExpired(legacy)) {
      return null;
    }

    const migrated = createEmptyStore();
    migrated.sessions[legacy.taskId] = legacy;
    migrated.lastTaskId = legacy.taskId;
    await this.writeStore(migrated);
    return migrated;
  }

  private async readStore(): Promise<TaskSessionStore> {
    const raw = await this.context.secrets.get(this.workspaceSessionKey());
    let store = coerceStore(safeJsonParse(raw));

    if (Object.keys(store.sessions).length === 0) {
      const branchIssueKey = (await this.getBranchHints())?.issueKey || null;
      const migrated = await this.tryMigrateLegacySession(branchIssueKey);
      if (migrated) {
        store = migrated;
      }
    }

    const pruned = pruneStore(store);
    if (pruned.changed) {
      await this.writeStore(pruned.store);
    }

    return pruned.store;
  }

  private async resolveGitDir(rootPath: string): Promise<string | null> {
    const dotGitPath = nodePath.join(rootPath, '.git');

    try {
      const stat = await fs.stat(dotGitPath);
      if (stat.isDirectory()) {
        return dotGitPath;
      }

      if (stat.isFile()) {
        const pointer = await fs.readFile(dotGitPath, 'utf8');
        const match = pointer.match(/^gitdir:\s*(.+)\s*$/im);
        if (match?.[1]) {
          return nodePath.resolve(rootPath, match[1].trim());
        }
      }
    } catch {
      // no-op
    }

    return null;
  }

  private async readBranchNameFromGitDir(gitDir: string): Promise<string | null> {
    try {
      const head = (await fs.readFile(nodePath.join(gitDir, 'HEAD'), 'utf8')).trim();
      if (!head) {
        return null;
      }

      const refMatch = head.match(/^ref:\s*(.+)\s*$/i);
      if (!refMatch?.[1]) {
        return null;
      }

      const ref = refMatch[1].trim();
      return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    } catch {
      return null;
    }
  }

  private async detectBranchHintsFromWorkspace(): Promise<BranchHints | null> {
    const rootPath = this.workspaceRootPath();
    if (!rootPath) {
      return null;
    }

    const gitDir = await this.resolveGitDir(rootPath);
    if (!gitDir) {
      return null;
    }

    const branchName = await this.readBranchNameFromGitDir(gitDir);
    const issueKey = detectIssueFromBranchName(branchName)?.issueKey || null;

    return {
      branchName,
      issueKey,
      updatedAt: Date.now(),
    };
  }

  private async getBranchHints(): Promise<BranchHints | null> {
    const storageKey = this.workspaceSessionKey();
    const cached = TaskSessionManager.branchHintsByWorkspaceKey.get(storageKey);
    if (cached && Date.now() - cached.updatedAt <= BRANCH_HINT_TTL_MS) {
      return cached;
    }

    const detected = await this.detectBranchHintsFromWorkspace();
    if (detected) {
      TaskSessionManager.branchHintsByWorkspaceKey.set(storageKey, detected);
      return detected;
    }

    return cached || null;
  }

  async setBranchHints(branchName: string | null, issueKey: string | null): Promise<void> {
    TaskSessionManager.branchHintsByWorkspaceKey.set(this.workspaceSessionKey(), {
      branchName: branchName ? String(branchName).trim() : null,
      issueKey: issueKey ? canonicalizeTaskId(issueKey) : null,
      updatedAt: Date.now(),
    });
  }

  async getStoredSession(): Promise<TaskSession | null> {
    const store = await this.readStore();
    const branchIssueKey = (await this.getBranchHints())?.issueKey || null;
    const rawSession = selectSessionForUi(store, branchIssueKey);
    return rawSession ? toPublicSession(rawSession) : null;
  }

  async get(): Promise<TaskSession | null> {
    const store = await this.readStore();
    const branchIssueKey = (await this.getBranchHints())?.issueKey || null;
    const rawSession = selectActiveSession(store, branchIssueKey);
    if (!rawSession) {
      return null;
    }

    const nowMs = Date.now();
    const lastUsedAt = rawSession.lastUsedAt ? Math.trunc(Number(rawSession.lastUsedAt)) : 0;

    if (nowMs - lastUsedAt > 3_600_000 || store.lastTaskId !== rawSession.taskId) {
      rawSession.lastUsedAt = nowMs;
      store.sessions[rawSession.taskId] = rawSession;
      store.lastTaskId = rawSession.taskId;
      void this.writeStore(store);
    }

    return toPublicSession(rawSession);
  }

  async set(session: TaskSession): Promise<void> {
    const normalized = normalizeStoredSession({
      ...session,
      lastUsedAt: session.lastUsedAt || Date.now(),
    });

    if (!normalized) {
      throw new Error('Invalid task session.');
    }

    const store = await this.readStore();
    store.sessions[normalized.taskId] = normalized;
    store.lastTaskId = normalized.taskId;
    await this.writeStore(store);
    await this.context.secrets.delete(LEGACY_SESSION_SECRET_KEY);

    TaskSessionManager.onDidChangeEmitter.fire(await this.get());
  }

  async clear(): Promise<void> {
    await Promise.all([
      this.context.secrets.delete(this.workspaceSessionKey()),
      this.context.secrets.delete(LEGACY_SESSION_SECRET_KEY),
    ]);
    TaskSessionManager.onDidChangeEmitter.fire(null);
  }

  private async assertSessionMatchesBranch(session: TaskSession): Promise<void> {
    const branchIssueKey = (await this.getBranchHints())?.issueKey || null;
    if (!branchIssueKey) {
      return;
    }

    const normalizedTaskId = canonicalizeTaskId(session.taskId);
    if (normalizedTaskId === branchIssueKey) {
      return;
    }

    throw new Error(
      `This VS Code window is on ${branchIssueKey}, but the provided task link is for ${normalizedTaskId}. ` +
      `Paste the Jira-generated link for ${branchIssueKey} or switch branches first.`
    );
  }

  async setFromUri(uri: vscode.Uri): Promise<TaskSession> {
    logInfo(`[TaskSessionManager] setFromUri called`);
    try {
      const base = this.apiBaseUrlFromConfig();
      const parsed = parseTaskSessionFromUri(uri, base);
      const usedLaunchCode = isLaunchCodePlaceholder(parsed.permitKey);
      const session = await resolveLaunchSession(parsed);
      await this.assertSessionMatchesBranch(session);
      await this.set(session);
      if (usedLaunchCode) {
        logInfo(`[TaskSessionManager] Exchanged one-time launch code for taskId=${session.taskId}`);
      }
      logInfo(`[TaskSessionManager] Successfully set session for taskId=${session.taskId}`);
      return session;
    } catch (e: any) {
      logError(`[TaskSessionManager] setFromUri failed: ${e.message}`, e);
      throw e;
    }
  }

  async setFromText(link: string): Promise<TaskSession> {
    logInfo(`[TaskSessionManager] setFromText called`);
    try {
      const base = this.apiBaseUrlFromConfig();
      const parsed = parseTaskSessionFromText(link, base);
      const usedLaunchCode = isLaunchCodePlaceholder(parsed.permitKey);
      const session = await resolveLaunchSession(parsed);
      await this.assertSessionMatchesBranch(session);
      await this.set(session);
      if (usedLaunchCode) {
        logInfo(`[TaskSessionManager] Exchanged one-time launch code for taskId=${session.taskId}`);
      }
      logInfo(`[TaskSessionManager] Successfully set session for taskId=${session.taskId}`);
      return session;
    } catch (e: any) {
      logError(`[TaskSessionManager] setFromText failed: ${e.message}`, e);
      throw e;
    }
  }
}
