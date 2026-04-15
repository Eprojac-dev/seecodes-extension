import type { TaskSession } from './session';
import { logError, logInfo } from './log';

export type TaskProvider = 'openai' | 'gemini' | 'bedrock';

export type ModelInfo = {
  id: string;
  name: string;
  maxContext: number;
  description: string;
  pricing?: {
    base: number;
    per_token: number;
  };
};

export type TasksInitResponse = {
  ok: boolean;
  runId: string;
  uploads: Record<string, string>;
};

export type TasksStartResponse = {
  ok: boolean;
  runId: string;
  status: string;
  estimatedInputTokens?: number;
};

export type TasksGetResponse = {
  ok: boolean;
  status: Record<string, any>;
};

export type JiraTaskContext = {
  title: string;
  descriptionMd: string;
  attachments: Array<{ filename: string; url: string; contentType: string }>;
  images: Array<{ filename: string; contentType: string; base64: string }>;
  assignee?: string;
  status?: string;
  priority?: string;
  labels?: string[];
  dueDate?: string;
  issueType?: string;
  issueLink?: string;
};

export type InitialTaiDocument = any;

export type TaskContextResponse = {
    ok: boolean;
    context?: JiraTaskContext;
    initialTai?: InitialTaiDocument;
};

export type TaskProgressData = {
    updatedAt: string;
    ready: string[];
    left: string[];
    progress: string;
    confidence: string;
    risks: string[];
    logs: string[];
};

export type TaskActivitySnapshotPayload = {
    windowStartedAt: string;
    windowEndedAt: string;
    taskStartedAt: string;
    taskAgeMinutes: number;
    humanActiveMs: number;
    locAdded: number;
    locRemoved: number;
    locTotal: number;
    changedFiles: string[];
    changedFilesCount: number;
    architectureChange: boolean;
    logicChange: boolean;
    specificationUiChange: boolean;
    architectureFilesCount?: number;
    logicFilesCount?: number;
    specificationUiFilesCount?: number;
};

export type ProjectIndexExplainerEntry = {
  hash: string;
  updatedAt: number;
  short: string;
  detailed: string;
  important_symbols: string[];
  dependencies?: string[];
  exports?: string[];
};

export type ProjectIndexQueryMatch = {
  pathMatched: boolean;
  hashMatchedPath?: string | null;
  entry?: ProjectIndexExplainerEntry | null;
};

export type ProjectIndexQueryResponse = {
  ok: boolean;
  updatedAt?: number;
  matches: Record<string, ProjectIndexQueryMatch>;
};

export type ProjectIndexUpsertResponse = { ok: boolean; updatedAt?: number; upserted: number; deleted: number; totalFiles: number };

function normalizeBaseUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.endsWith('/') ? s.slice(0, -1) : s;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function providerForModel(model: string): TaskProvider {
  return 'bedrock';
}

export async function exchangeLaunchCode(
  baseUrl: string,
  code: string,
  expected?: { projectId?: string; taskId?: string }
): Promise<{ permit: string; expiresAt?: number; projectId: string; taskId: string; cloudId?: string }> {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) throw new Error('Missing backend base URL for launch-code exchange.');

  const launchCode = String(code || '').trim();
  if (!launchCode) throw new Error('Missing launch code.');

  logInfo(
    `Exchanging one-time launch code for project=${String(expected?.projectId || '')} task=${String(expected?.taskId || '')}`
  );

  const res = await fetch(`${normalizedBaseUrl}/v1/security/launch-exchange`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      code: launchCode,
      projectId: expected?.projectId,
      taskId: expected?.taskId,
    }),
  });

  if (!res.ok) {
    const txt = await safeReadText(res);
    throw new Error(`Launch exchange failed (${res.status}): ${txt || res.statusText}`);
  }

  const json = await res.json();
  const permit = String(json?.permit || '').trim();
  const projectId = String(json?.projectId || expected?.projectId || '').trim();
  const taskId = String(json?.taskId || expected?.taskId || '').trim();

  if (!permit) throw new Error('Launch exchange did not return a permit.');
  if (!projectId) throw new Error('Launch exchange did not return projectId.');
  if (!taskId) throw new Error('Launch exchange did not return taskId.');

  return {
    permit,
    expiresAt: typeof json?.expiresAt === 'number' ? json.expiresAt : undefined,
    projectId,
    taskId,
    cloudId: typeof json?.cloudId === 'string' ? json.cloudId : undefined,
  }
}

async function safeReadText(res: Response): Promise<string> {
  try {
    const t = await res.text();
    return String(t || '').slice(0, 5000);
  } catch {
    return '';
  }
}

export class ApiClient {
  constructor(private readonly session: TaskSession) {}

  private baseUrl(): string {
    const b = normalizeBaseUrl(this.session.apiBaseUrl);
    if (!b) throw new Error('seeCodes.apiBaseUrl is not configured.');
    return b;
  }

  private async jsonFetch(path: string, init: RequestInit): Promise<any> {
    const url = `${this.baseUrl()}${path}`;
    const headers = new Headers(init.headers || {});
    
    if (!headers.has('Authorization') && this.session.permitKey) {
      headers.set('Authorization', `Bearer ${this.session.permitKey}`);
    }

    const res = await fetch(url, { ...init, headers });
    
    if (!res.ok) {
      const txt = await safeReadText(res);
      if (res.status === 401 || res.status === 403) {
          const msg = `Backend ${res.status} Unauthorized for ${path}. The task permit may have expired or is invalid. Try re-connecting from Jira.`;
          logError(msg);
          throw new Error(`Backend error (${res.status}): ${txt || 'Invalid permit'}`);
      }
      if (res.status === 413) {
          const msg = `Backend error (413): Input too large. The task context exceeds the server limit. Try selecting fewer files.`;
          logError(msg);
          throw new Error(msg);
      }
      throw new Error(`Backend error (${res.status}): ${txt || res.statusText}`);
    }
    return await res.json();
  }

  private async textFetch(path: string, init: RequestInit): Promise<string> {
    const url = `${this.baseUrl()}${path}`;
    const headers = new Headers(init.headers || {});
    
    if (!headers.has('Authorization') && this.session.permitKey) {
      headers.set('Authorization', `Bearer ${this.session.permitKey}`);
    }

    const res = await fetch(url, { ...init, headers });
    
    if (!res.ok) {
      const txt = await safeReadText(res);
      if (res.status === 401 || res.status === 403) {
          logError(`Backend ${res.status} Unauthorized for ${path}.`);
          throw new Error(`Backend error (${res.status}): ${txt || 'Invalid permit'}`);
      }
      if (res.status === 413) {
          throw new Error(`Backend error (413): Response too large to fetch.`);
      }
      throw new Error(`Backend error (${res.status}): ${txt || res.statusText}`);
    }
    return await res.text();
  }

  async getModels(): Promise<ModelInfo[]> {
    try {
      const json = await this.jsonFetch('/v1/models', { method: 'GET' });
      if (!json?.ok || !Array.isArray(json?.models)) return [];
      return json.models as ModelInfo[];
    } catch {
      return [];
    }
  }

  async tasksInit(params: { model: string; provider?: TaskProvider; files?: string[] }): Promise<TasksInitResponse> {
    const model = String(params.model || 'strict light');
    const provider = params.provider || providerForModel(model);
    const files = Array.isArray(params.files) && params.files.length ? params.files : ['list.md'];

    logInfo(`Initializing task model=${model} provider=${provider} files=${files.length}`);

    const json = await this.jsonFetch('/v1/tasks/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, provider, files }),
    });

    return {
      ok: !!json?.ok,
      runId: String(json?.runId || ''),
      uploads: (json?.uploads || {}) as Record<string, string>,
    };
  }

  async uploadToPresignedPut(url: string, body: Uint8Array, contentType?: string): Promise<void> {
    const headers: Record<string, string> = {};
    if (contentType) headers['Content-Type'] = contentType;

    logInfo(`Uploading content to S3 (${body.length} bytes)`);

    const res = await fetch(url, {
      method: 'PUT',
      headers,
      body: body as any,
    });

    if (!res.ok) {
      const txt = await safeReadText(res);
      if (res.status === 413) {
          throw new Error(`Upload failed (413): File too large.`);
      }
      throw new Error(`Upload failed (${res.status}): ${txt || res.statusText}`);
    }
  }

  async tasksStart(params: { runId: string; model: string; userPrompt?: string; provider?: TaskProvider }): Promise<TasksStartResponse> {
    const runId = String(params.runId || '').trim();
    if (!runId) throw new Error('Missing runId');

    const model = String(params.model || 'strict light');
    const provider = params.provider || providerForModel(model);
    const userPrompt = params.userPrompt || '';

    logInfo(`Starting task runId=${runId}`);

    const json = await this.jsonFetch(`/v1/tasks/${encodeURIComponent(runId)}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, provider, userPrompt }),
    });

    return {
      ok: !!json?.ok,
      runId: String(json?.runId || runId),
      status: String(json?.status || ''),
      estimatedInputTokens: typeof json?.estimatedInputTokens === 'number' ? json.estimatedInputTokens : undefined,
    };
  }

  async tasksGet(runId: string): Promise<TasksGetResponse> {
    const rid = String(runId || '').trim();
    if (!rid) throw new Error('Missing runId');

    const json = await this.jsonFetch(`/v1/tasks/${encodeURIComponent(rid)}`, { method: 'GET' });
    return { ok: !!json?.ok, status: (json?.status || {}) as Record<string, any> };
  }

  async tasksGetOutput(runId: string): Promise<string> {
    const rid = String(runId || '').trim();
    if (!rid) throw new Error('Missing runId');

    return await this.textFetch(`/v1/tasks/${encodeURIComponent(rid)}/output`, { method: 'GET' });
  }

  async tasksGetLogs(runId: string): Promise<string> {
    const rid = String(runId || '').trim();
    if (!rid) throw new Error('Missing runId');

    return await this.textFetch(`/v1/tasks/${encodeURIComponent(rid)}/logs`, { method: 'GET' });
  }

  async pollUntilDone(params: {
    runId: string;
    timeoutMs: number;
    intervalMs?: number;
    onTick?: (statusDoc: Record<string, any>) => void;
    signal?: AbortSignal;
  }): Promise<Record<string, any>> {
    const rid = String(params.runId || '').trim();
    if (!rid) throw new Error('Missing runId');

    const intervalMs = Math.max(750, Math.trunc(params.intervalMs ?? 3000));
    const deadline = Date.now() + Math.max(5_000, Math.trunc(params.timeoutMs));

    logInfo(`Polling task ${rid} (timeout=${params.timeoutMs}ms)`);

    for (;;) {
      if (params.signal?.aborted) {
          logInfo(`Polling aborted for ${rid}`);
          throw new Error('Task cancelled by user.');
      }

      const { status } = await this.tasksGet(rid);
      params.onTick?.(status);

      const st = String(status?.status || '').toLowerCase();
      if (st === 'succeeded' || st === 'failed' || st === 'canceled' || st === 'cancelled') {
        logInfo(`Task ${rid} finished with status=${st}`);
        return status;
      }

      if (Date.now() >= deadline) {
        logError(`Timed out waiting for task ${rid}`);
        throw new Error('Timed out waiting for task to finish.');
      }

      await sleep(intervalMs);
    }
  }

  async getTaskContext(): Promise<TaskContextResponse | null> {
    const json = await this.jsonFetch('/v1/tasks/context', { method: 'GET' });
    if (json?.ok) {
      return {
          ok: true,
          context: json.context as JiraTaskContext | undefined,
          initialTai: json.initialTai as InitialTaiDocument | undefined
      };
    }
    return null;
  }

  async saveTaskProgress(data: Partial<TaskProgressData>): Promise<void> {
      try {
          const taskId = this.session.taskId;
          logInfo(`Saving progress for task ${taskId}`);
          await this.jsonFetch(`/v1/tasks/${encodeURIComponent(taskId)}/progress`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(data)
          });
      } catch (e) {
          logError('Failed to save task progress', e);
          throw e;
      }
  }

  async getTaskProgress(projectId: string): Promise<TaskProgressData | null> {
      try {
          const taskId = this.session.taskId;
          const json = await this.jsonFetch(`/v1/tasks/${encodeURIComponent(taskId)}/progress?projectId=${encodeURIComponent(projectId)}`, { method: 'GET' });
          if (json?.ok && json.progress) {
              return json.progress as TaskProgressData;
          }
          return null;
      } catch (e) {
          logError('Failed to get task progress', e);
          return null;
      }
  }

  async recordTaskActivitySnapshot(data: TaskActivitySnapshotPayload): Promise<void> {
      const taskId = this.session.taskId;
      logInfo(`Recording activity snapshot for task ${taskId}`);
      await this.jsonFetch('/v1/tasks/activity-snapshot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
      });
  }

  async queryProjectIndexes(projectId: string, items: Array<{ path: string; hash: string }>): Promise<ProjectIndexQueryResponse> {
      const pid = String(projectId || '').trim();
      if (!pid) throw new Error('Missing projectId');
      if (!Array.isArray(items) || items.length === 0) {
          return { ok: true, matches: {} };
      }

      const json = await this.jsonFetch(`/v1/projects/${encodeURIComponent(pid)}/indexes/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items })
      });
      return { ok: !!json?.ok, updatedAt: typeof json?.updatedAt === 'number' ? json.updatedAt : undefined, matches: (json?.matches || {}) as Record<string, ProjectIndexQueryMatch> };
  }

  async upsertProjectIndexes(projectId: string, entries: Record<string, ProjectIndexExplainerEntry>, deletePaths: string[] = []): Promise<ProjectIndexUpsertResponse> {
      const pid = String(projectId || '').trim();
      if (!pid) throw new Error('Missing projectId');
      const json = await this.jsonFetch(`/v1/projects/${encodeURIComponent(pid)}/indexes/upsert`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries, deletePaths })
      });
      return { ok: !!json?.ok, updatedAt: typeof json?.updatedAt === 'number' ? json.updatedAt : undefined, upserted: Number(json?.upserted || 0), deleted: Number(json?.deleted || 0), totalFiles: Number(json?.totalFiles || 0) };
  }
}
