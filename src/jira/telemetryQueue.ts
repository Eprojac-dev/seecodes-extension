import { randomUUID } from 'crypto';
import type { ExtensionContextLike, Logger } from '../config';
import { TelemetryEventV1Draft } from './types';

export type TelemetryQueueItemV1 = {
  id: string;
  draft: TelemetryEventV1Draft;
  enqueuedAt: string; // ISO
  attempts: number;
  lastAttemptAt: string | null; // ISO
  lastError: string | null;
};

export type TelemetryQueueStoreV1 = {
  version: 1;
  updatedAt: string; // ISO
  items: TelemetryQueueItemV1[];
  clientRequestSeq: number;
};

export class TelemetryQueue {
  private static readonly STORE_KEY = 'seecodes.jira.telemetryQueue.v1';

  private store: TelemetryQueueStoreV1 = {
    version: 1,
    updatedAt: new Date().toISOString(),
    items: [],
    clientRequestSeq: 0,
  };

  constructor(
    private readonly ctx: ExtensionContextLike,
    private readonly logger: Logger,
    private readonly maxQueueSize: number,
    private readonly maxPersistBytes: number,
    private readonly maxQueueItemAgeMs: number,
    private readonly now: () => number
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await this.ctx.secrets.get(TelemetryQueue.STORE_KEY);
      if (!raw) {
        this.logger.info(`No existing telemetry queue found in SecretStorage.`);
        return;
      }

      const parsed = this.safeJsonParse<TelemetryQueueStoreV1>(raw);
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items)) {
        this.logger.warn(`Invalid telemetry queue format in SecretStorage, starting fresh.`);
        return;
      }

      const items: TelemetryQueueItemV1[] = [];
      for (const it of parsed.items) {
        if (!it || typeof it !== 'object') continue;
        const id = typeof (it as any).id === 'string' ? (it as any).id : null;
        const draft = (it as any).draft;
        if (!id || !draft || typeof draft !== 'object') continue;

        items.push({
          id,
          draft: draft as TelemetryEventV1Draft,
          enqueuedAt: typeof (it as any).enqueuedAt === 'string' ? (it as any).enqueuedAt : new Date().toISOString(),
          attempts: typeof (it as any).attempts === 'number' ? Math.max(0, Math.trunc((it as any).attempts)) : 0,
          lastAttemptAt: typeof (it as any).lastAttemptAt === 'string' ? (it as any).lastAttemptAt : null,
          lastError: typeof (it as any).lastError === 'string' ? (it as any).lastError : null,
        });
      }

      this.store = {
        version: 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        items,
        clientRequestSeq: typeof parsed.clientRequestSeq === 'number' ? Math.max(0, Math.trunc(parsed.clientRequestSeq)) : 0,
      };

      if (this.store.items.length > this.maxQueueSize) {
        this.logger.warn(`Loaded queue exceeds maxQueueSize (${this.store.items.length} > ${this.maxQueueSize}), dropping oldest.`);
        this.store.items = this.store.items.slice(this.store.items.length - this.maxQueueSize);
      }

      await this.persist();
      this.logger.info(`Loaded ${this.store.items.length} queued telemetry event(s) from SecretStorage.`);
    } catch (e) {
      this.logger.error(`Failed to load telemetry queue from SecretStorage: ${e instanceof Error ? e.message : String(e)}`, e);
    }
  }

  async persist(): Promise<void> {
    if (this.store.items.length > this.maxQueueSize) {
      this.store.items = this.store.items.slice(this.store.items.length - this.maxQueueSize);
    }

    for (let attempts = 0; attempts < 5; attempts++) {
      const raw = JSON.stringify(this.store);
      const bytes = Buffer.byteLength(raw, 'utf8');
      if (bytes <= this.maxPersistBytes) {
        try {
          await this.ctx.secrets.store(TelemetryQueue.STORE_KEY, raw);
          return;
        } catch (err) {
          this.logger.error(`Failed to store telemetry queue to SecretStorage: ${err instanceof Error ? err.message : String(err)}`, err);
          return;
        }
      }
      if (this.store.items.length === 0) {
        try {
          await this.ctx.secrets.store(TelemetryQueue.STORE_KEY, raw);
        } catch (err) {
          this.logger.error(`Failed to store empty telemetry queue: ${err instanceof Error ? err.message : String(err)}`, err);
        }
        return;
      }
      const drop = Math.max(1, Math.ceil(this.store.items.length * 0.1));
      this.store.items.splice(0, drop);
      this.logger.warn(`Telemetry persisted queue exceeded ${this.maxPersistBytes} bytes; dropped ${drop} oldest event(s). Retrying persist.`);
    }
    this.logger.error('Failed to persist telemetry queue after multiple attempts due to size limits.');
  }

  async enqueue(draft: TelemetryEventV1Draft, extensionVersion: string | null): Promise<void> {
    try {
      const seq = this.nextClientRequestSeq();
      const item: TelemetryQueueItemV1 = {
        id: randomUUID(),
        draft: {
          ...draft,
          requestId: (draft.requestId && String(draft.requestId).trim()) || randomUUID(),
          timestamp: draft.timestamp ?? draft.aiEnd,
          extensionVersion: draft.extensionVersion ?? extensionVersion ?? null,
          clientRequestSeq: draft.clientRequestSeq ?? seq,
        },
        enqueuedAt: new Date(this.now()).toISOString(),
        attempts: 0,
        lastAttemptAt: null,
        lastError: null,
      };

      this.store.items.push(item);

      const overflow = this.store.items.length - this.maxQueueSize;
      if (overflow > 0) {
        this.store.items.splice(0, overflow);
        this.logger.warn(`Telemetry queue overflow: dropped ${overflow} oldest event(s).`);
      }

      await this.persist();
      this.logger.info(`Enqueued telemetry event ${item.id} (queue size: ${this.store.items.length})`);
    } catch (e) {
      this.logger.error(`Failed to enqueue telemetry event: ${e instanceof Error ? e.message : String(e)}`, e);
    }
  }

  dropStale(): number {
    if (this.store.items.length === 0) return 0;
    const nowMs = this.now();
    const before = this.store.items.length;
    this.store.items = this.store.items.filter((it) => {
      const enqMs = Date.parse(it.enqueuedAt);
      if (!Number.isFinite(enqMs)) return true;
      return nowMs - enqMs <= this.maxQueueItemAgeMs;
    });
    const dropped = before - this.store.items.length;
    if (dropped > 0) {
      this.logger.info(`Dropped ${dropped} stale telemetry event(s).`);
    }
    return dropped;
  }

  peek(count: number): TelemetryQueueItemV1[] {
    return this.store.items.slice(0, count);
  }

  remove(ids: Set<string>): void {
    if (ids.size > 0) {
      const before = this.store.items.length;
      this.store.items = this.store.items.filter((it) => !ids.has(it.id));
      const removed = before - this.store.items.length;
      if (removed > 0) {
        this.logger.info(`Removed ${removed} telemetry event(s) from queue.`);
      }
    }
  }

  size(): number {
    return this.store.items.length;
  }

  private nextClientRequestSeq(): number {
    const next = (this.store.clientRequestSeq + 1) % 2_147_483_647;
    this.store.clientRequestSeq = next;
    this.store.updatedAt = new Date(this.now()).toISOString();
    return next;
  }

  private safeJsonParse<T>(raw: string): T | null {
    try {
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.error(`JSON parse error for telemetry queue: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }
}
