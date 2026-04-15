import type { ExtensionContextLike, Logger } from '../config';
import { defaultLogger, joinUrl, readExtensionConfig } from '../config';
import { normalizeTelemetryEventV1, type TelemetryEventV1, type TelemetryEventV1Draft } from './types';
import { TelemetryQueue } from './telemetryQueue';

export interface JiraTelemetryAuth {
  getTokens(): Promise<{ accessToken: string; apiKey?: string } | null>;
  getJiraUserToken(cloudId: string): Promise<string | null>;
}

export type TelemetrySenderOptions = {
  apiBaseUrl?: string;
  ingestionUrlOverride?: string | null;
  ingestionPath?: string;
  enabled?: boolean;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  maxQueueSize?: number;
  maxPersistBytes?: number;
  requestTimeoutMs?: number;
  maxQueueItemAgeMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  persistQueue?: boolean;
  extensionVersion?: string | null;
  logger?: Logger;
  now?: () => number;
  fetchImpl?: typeof fetch;
};

export type FlushResult = {
  attempted: number;
  sent: number;
  dropped: number;
  queuedRemaining: number;
  nextAllowedSendAt: number | null;
  lastError: string | null;
};

export class TelemetrySender {
  private readonly ctx: ExtensionContextLike;
  private readonly auth: JiraTelemetryAuth;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly queue: TelemetryQueue;

  private enabled: boolean;
  private apiBaseUrl: string;
  private ingestionUrlOverride: string | null;
  private ingestionPath: string;
  private flushIntervalMs: number;
  private maxBatchSize: number;
  private requestTimeoutMs: number;
  private backoffBaseMs: number;
  private backoffMaxMs: number;
  private persistQueue: boolean;
  private extensionVersion: string | null;

  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private flushing = false;
  private nextAllowedSendAtMs: number | null = null;
  private consecutiveFailures = 0;

  constructor(context: ExtensionContextLike, auth: JiraTelemetryAuth, opts: TelemetrySenderOptions = {}) {
    this.ctx = context;
    this.auth = auth;
    const cfg = readExtensionConfig();
    const debug = Boolean(cfg.jiraTelemetry.debugLogging);
    this.logger = opts.logger ?? defaultLogger(debug);
    this.now = opts.now ?? (() => Date.now());
    this.fetchImpl = opts.fetchImpl ?? fetch;

    this.enabled = opts.enabled ?? cfg.jiraTelemetry.enabled ?? true;
    this.apiBaseUrl = (opts.apiBaseUrl ?? cfg.apiBaseUrl ?? '').trim();
    this.ingestionUrlOverride = (opts.ingestionUrlOverride ?? cfg.jiraTelemetry.ingestionUrlOverride ?? null) || null;
    this.ingestionPath = String(opts.ingestionPath ?? cfg.jiraTelemetry.ingestionPath ?? '/v1/jira/telemetry/events').trim();
    this.flushIntervalMs = clampInt(opts.flushIntervalMs ?? cfg.jiraTelemetry.flushIntervalMs ?? 15_000, 1_000, 300_000, 15_000);
    this.maxBatchSize = clampInt(opts.maxBatchSize ?? cfg.jiraTelemetry.maxBatchSize ?? 25, 1, 200, 25);
    this.requestTimeoutMs = clampInt(opts.requestTimeoutMs ?? cfg.jiraTelemetry.requestTimeoutMs ?? 12_000, 2_000, 120_000, 12_000);
    this.backoffBaseMs = clampInt(opts.backoffBaseMs ?? cfg.jiraTelemetry.backoffBaseMs ?? 1_000, 250, 30_000, 1_000);
    this.backoffMaxMs = clampInt(opts.backoffMaxMs ?? cfg.jiraTelemetry.backoffMaxMs ?? 60_000, 1_000, 10 * 60_000, 60_000);
    this.persistQueue = opts.persistQueue ?? cfg.jiraTelemetry.persistQueue ?? true;
    this.extensionVersion = opts.extensionVersion ?? null;

    const maxQueueSize = clampInt(opts.maxQueueSize ?? cfg.jiraTelemetry.maxQueueSize ?? 2_000, 10, 20_000, 2_000);
    const maxPersistBytes = clampInt(opts.maxPersistBytes ?? cfg.jiraTelemetry.maxPersistBytes ?? 750_000, 50_000, 5_000_000, 750_000);
    const maxQueueItemAgeMs = clampInt(opts.maxQueueItemAgeMs ?? cfg.jiraTelemetry.maxQueueItemAgeMs ?? 7 * 24 * 60 * 60 * 1000, 60_000, 90 * 24 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000);

    this.queue = new TelemetryQueue(context, this.logger, maxQueueSize, maxPersistBytes, maxQueueItemAgeMs, this.now);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (this.persistQueue) {
      await this.queue.load();
    }
    const dropped = this.queue.dropStale();
    if (dropped > 0) {
      this.logger.warn(`Dropped ${dropped} stale queued telemetry event(s) on startup.`);
      if (this.persistQueue) await this.queue.persist();
    }
    if (!this.enabled) {
      this.logger.warn('TelemetrySender is disabled; queue will not be sent.');
      return;
    }
    this.timer = setInterval(() => {
      void this.flush().catch((e) => this.logger.error('Periodic flush failed.', e));
    }, this.flushIntervalMs);
    setTimeout(() => void this.flush(), 250).unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
  }

  dispose(): void {
    this.stop();
  }

  getQueueSize(): number {
    return this.queue.size();
  }

  async enqueue(draft: TelemetryEventV1Draft): Promise<void> {
    if (!draft || typeof draft !== 'object') throw new Error('enqueue: draft must be an object.');
    if (!String(draft.cloudId || '').trim()) throw new Error('enqueue: cloudId is required.');
    
    await this.queue.enqueue(draft, this.extensionVersion);
    if (this.enabled && this.queue.size() >= this.maxBatchSize) {
      setTimeout(() => void this.flush(), 0).unref?.();
    }
  }

  async flush(): Promise<FlushResult> {
    if (!this.enabled || this.flushing) {
      return this.emptyFlushResult();
    }
    const nowMs = this.now();
    if (this.nextAllowedSendAtMs !== null && nowMs < this.nextAllowedSendAtMs) {
      return this.emptyFlushResult();
    }

    this.flushing = true;
    try {
      const droppedStale = this.queue.dropStale();
      const { batch, attemptedIds, skippedCount, droppedInvalid, lastError } = await this.buildSendableBatch(nowMs);

      if (batch.length === 0) {
        if ((droppedStale > 0 || droppedInvalid > 0) && this.persistQueue) {
          await this.queue.persist();
        }
        return { attempted: 0, sent: 0, dropped: droppedStale + droppedInvalid, queuedRemaining: this.queue.size(), nextAllowedSendAt: this.nextAllowedSendAtMs, lastError: lastError ?? null };
      }

      await this.sendBatch(batch);
      
      this.queue.remove(attemptedIds);
      this.consecutiveFailures = 0;
      this.nextAllowedSendAtMs = null;
      if (this.persistQueue) await this.queue.persist();
      void skippedCount;

      return { attempted: batch.length, sent: batch.length, dropped: droppedStale + droppedInvalid, queuedRemaining: this.queue.size(), nextAllowedSendAt: this.nextAllowedSendAtMs, lastError: null };
    } catch (e) {
      const msg = formatErr(e);
      this.logger.warn(`Telemetry flush failed: ${msg}`);
      this.consecutiveFailures = Math.min(this.consecutiveFailures + 1, 50);
      const backoff = computeBackoffMs(this.consecutiveFailures, this.backoffBaseMs, this.backoffMaxMs);
      this.nextAllowedSendAtMs = this.now() + backoff;
      if (this.persistQueue) await this.queue.persist();
      return { attempted: 0, sent: 0, dropped: 0, queuedRemaining: this.queue.size(), nextAllowedSendAt: this.nextAllowedSendAtMs, lastError: msg };
    } finally {
      this.flushing = false;
    }
  }

  private emptyFlushResult(): FlushResult {
    return { attempted: 0, sent: 0, dropped: 0, queuedRemaining: this.queue.size(), nextAllowedSendAt: this.nextAllowedSendAtMs, lastError: null };
  }

  private ingestionUrl(): string {
    if (this.ingestionUrlOverride && this.ingestionUrlOverride.startsWith('http')) return this.ingestionUrlOverride;
    return joinUrl(this.apiBaseUrl, this.ingestionPath);
  }

  private async buildSendableBatch(nowMs: number): Promise<{ batch: TelemetryEventV1[]; attemptedIds: Set<string>; skippedCount: number; droppedInvalid: number; lastError: string | null }> {
    const attemptedIds = new Set<string>();
    const batch: TelemetryEventV1[] = [];
    let skippedCount = 0;
    let droppedInvalid = 0;
    let lastError: string | null = null;
    const invalidIds = new Set<string>();

    const items = this.queue.peek(this.maxBatchSize * 3);

    for (const it of items) {
      if (batch.length >= this.maxBatchSize) break;
      const resolvedDraft = await this.resolveDraftUser(it.draft);
      if (!resolvedDraft.userToken && !resolvedDraft.userAccountId) {
        skippedCount += 1;
        continue;
      }
      try {
        const normalized = normalizeTelemetryEventV1(resolvedDraft);
        if (!normalized.extensionVersion && this.extensionVersion) {
          (normalized as any).extensionVersion = this.extensionVersion;
        }
        batch.push(normalized);
        attemptedIds.add(it.id);
        it.attempts += 1;
        it.lastAttemptAt = new Date(nowMs).toISOString();
        it.lastError = null;
      } catch (e) {
        droppedInvalid += 1;
        it.attempts += 1;
        it.lastAttemptAt = new Date(nowMs).toISOString();
        it.lastError = `normalize: ${formatErr(e)}`;
        lastError = it.lastError;
        invalidIds.add(it.id);
      }
    }
    this.queue.remove(invalidIds);
    return { batch, attemptedIds, skippedCount, droppedInvalid, lastError };
  }

  private async resolveDraftUser(draft: TelemetryEventV1Draft): Promise<TelemetryEventV1Draft> {
    if (draft.userAccountId || draft.userToken) return draft;
    const cloudId = String(draft.cloudId || '').trim();
    if (!cloudId) return draft;
    try {
      const token = await this.auth.getJiraUserToken(cloudId);
      if (token) return { ...draft, userToken: token };
    } catch (e) {
      this.logger.warn(`Failed to resolve Jira userToken for cloudId=${cloudId}: ${formatErr(e)}`);
    }
    return draft;
  }

  private async sendBatch(events: TelemetryEventV1[]): Promise<void> {
    if (events.length === 0) return;
    const url = this.ingestionUrl();
    if (!url || !url.startsWith('http')) throw new Error(`Invalid ingestion URL: ${JSON.stringify(url)}`);
    const tokens = await this.auth.getTokens().catch(() => null);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (tokens?.accessToken) headers['Authorization'] = `Bearer ${tokens.accessToken}`;
    if (tokens?.apiKey) headers['X-Api-Key'] = tokens.apiKey;
    const body = JSON.stringify({ schemaName: events[0]?.schemaName, schemaVersion: events[0]?.schemaVersion, sentAt: new Date(this.now()).toISOString(), events });
    
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.requestTimeoutMs);
    try {
      const res = await this.fetchImpl(url, { method: 'POST', headers, body, signal: ctrl.signal });
      if (res.ok) {
        try { await res.text(); } catch {} 
        return;
      }
      const txt = await safeReadText(res);
      const errMsg = `Ingestion failed (${res.status}): ${txt || res.statusText}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        throw new NonRetryableSendError(errMsg);
      }
      throw new Error(errMsg);
    } finally {
      clearTimeout(t);
    }
  }
}

export async function createTelemetrySender(context: ExtensionContextLike, auth: JiraTelemetryAuth, opts: TelemetrySenderOptions = {}): Promise<TelemetrySender> {
  const sender = new TelemetrySender(context, auth, opts);
  await sender.start();
  return sender;
}

export class NonRetryableSendError extends Error {
  override name = 'NonRetryableSendError';
}

function clampInt(n: unknown, minV: number, maxV: number, fallback: number): number {
  let x = fallback;
  try {
    if (typeof n === 'number') x = n;
    else if (typeof n === 'string' && n.trim()) x = Number(n);
  } catch {
    x = fallback;
  }
  if (!Number.isFinite(x)) x = fallback;
  return Math.max(minV, Math.min(maxV, Math.trunc(x)));
}

function computeBackoffMs(failures: number, baseMs: number, maxMs: number): number {
  const f = Math.max(1, Math.min(50, Math.trunc(failures)));
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.min(10, f - 1)));
  const jitter = 0.5 + Math.random();
  return Math.trunc(Math.min(maxMs, exp * jitter));
}

function formatErr(e: unknown): string {
  if (!e) return '(unknown error)';
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  if (typeof e === 'string') return e;
  try { return JSON.stringify(e); } catch { return String(e); }
}

async function safeReadText(res: Response): Promise<string> {
  try {
    const t = await res.text();
    return String(t || '').slice(0, 4_000);
  } catch {
    return '';
  }
}


