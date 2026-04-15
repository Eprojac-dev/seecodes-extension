import type * as vscodeT from 'vscode';
import { createHash } from 'crypto';

export type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string, err?: unknown) => void;
};

export type JiraTelemetrySettings = {
  enabled: boolean;

  /**
   * Absolute URL overrides baseUrl+path if set (rare).
   * Example: "https://dev.seecodes.com/v1/jira/telemetry/events"
   */
  ingestionUrlOverride: string | null;

  /**
   * Path appended to seeCodes.apiBaseUrl if ingestionUrlOverride is null.
   */
  ingestionPath: string;

  flushIntervalMs: number;
  maxBatchSize: number;

  /**
   * Maximum number of queued events kept locally.
   */
  maxQueueSize: number;

  /**
   * Hard cap for serialized queue size (bytes) when persisting to SecretStorage.
   * If exceeded, oldest events are dropped until under limit.
   */
  maxPersistBytes: number;

  requestTimeoutMs: number;

  /**
   * Maximum age of a queued item before it is dropped.
   */
  maxQueueItemAgeMs: number;

  /**
   * Backoff parameters for retry after failures.
   */
  backoffBaseMs: number;
  backoffMaxMs: number;

  /**
   * If true, the sender persists its queue into SecretStorage.
   */
  persistQueue: boolean;

  /**
   * Emit verbose logs to console (or injected logger).
   */
  debugLogging: boolean;
};

export type ExtensionConfig = {
  apiBaseUrl: string;
  language: string;
  jiraTelemetry: JiraTelemetrySettings;
};

export function normalizeBaseUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.endsWith('/') ? s.slice(0, -1) : s;
}

export function normalizeHttpUrl(raw: string | null | undefined): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    // Normalize: strip trailing slash for consistency
    const out = u.toString();
    return out.endsWith('/') ? out.slice(0, -1) : out;
  } catch {
    return null;
  }
}

export function joinUrl(baseUrl: string, path: string): string {
  const base = normalizeBaseUrl(baseUrl);
  const p = String(path || '').trim();
  if (!base) return p;
  if (!p) return base;
  if (p.startsWith('http://') || p.startsWith('https://')) return p;
  if (p.startsWith('/')) return `${base}${p}`;
  return `${base}/${p}`;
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
  x = Math.trunc(x);
  return Math.max(minV, Math.min(maxV, x));
}

function coerceBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes' || s === 'y') return true;
    if (s === 'false' || s === '0' || s === 'no' || s === 'n') return false;
  }
  if (typeof v === 'number') return v !== 0;
  return fallback;
}

function tryRequireVscode(): typeof import('vscode') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('vscode') as typeof import('vscode');
  } catch {
    return null;
  }
}

/**
 * Read VS Code settings (safe to import from unit tests without requiring 'vscode' at module load time).
 */
export function readExtensionConfig(defaults?: Partial<ExtensionConfig>): ExtensionConfig {
  const vscode = tryRequireVscode();

  const apiBaseUrlRaw =
    vscode?.workspace?.getConfiguration?.('seeCodes')?.get?.('apiBaseUrl') ??
    defaults?.apiBaseUrl ??
    'https://dev.seecodes.com';

  const language =
    (vscode?.workspace?.getConfiguration?.('seeCodes')?.get?.('language') as string | undefined) ??
    defaults?.language ??
    'auto';

  const cfg = vscode?.workspace?.getConfiguration?.('seeCodes');

  // These keys may not be declared in package.json yet; VS Code still supports reading them.
  const enabled = coerceBool(cfg?.get?.('jiraTelemetry.enabled'), defaults?.jiraTelemetry?.enabled ?? false);

  const ingestionUrlOverride =
    normalizeHttpUrl((cfg?.get?.('jiraTelemetry.ingestionUrlOverride') as string | undefined) ?? null) ??
    defaults?.jiraTelemetry?.ingestionUrlOverride ??
    null;

  const ingestionPath =
    String(cfg?.get?.('jiraTelemetry.ingestionPath') ?? defaults?.jiraTelemetry?.ingestionPath ?? '/v1/jira/telemetry/events').trim() ||
    '/v1/jira/telemetry/events';

  const flushIntervalMs = clampInt(
    cfg?.get?.('jiraTelemetry.flushIntervalMs'),
    1_000,
    300_000,
    defaults?.jiraTelemetry?.flushIntervalMs ?? 15_000
  );

  const maxBatchSize = clampInt(
    cfg?.get?.('jiraTelemetry.maxBatchSize'),
    1,
    200,
    defaults?.jiraTelemetry?.maxBatchSize ?? 25
  );

  const maxQueueSize = clampInt(
    cfg?.get?.('jiraTelemetry.maxQueueSize'),
    10,
    20_000,
    defaults?.jiraTelemetry?.maxQueueSize ?? 2_000
  );

  const maxPersistBytes = clampInt(
    cfg?.get?.('jiraTelemetry.maxPersistBytes'),
    50_000,
    5_000_000,
    defaults?.jiraTelemetry?.maxPersistBytes ?? 750_000
  );

  const requestTimeoutMs = clampInt(
    cfg?.get?.('jiraTelemetry.requestTimeoutMs'),
    2_000,
    120_000,
    defaults?.jiraTelemetry?.requestTimeoutMs ?? 12_000
  );

  const maxQueueItemAgeMs = clampInt(
    cfg?.get?.('jiraTelemetry.maxQueueItemAgeMs'),
    60_000,
    90 * 24 * 60 * 60 * 1000,
    defaults?.jiraTelemetry?.maxQueueItemAgeMs ?? 7 * 24 * 60 * 60 * 1000
  );

  const backoffBaseMs = clampInt(
    cfg?.get?.('jiraTelemetry.backoffBaseMs'),
    250,
    30_000,
    defaults?.jiraTelemetry?.backoffBaseMs ?? 1_000
  );

  const backoffMaxMs = clampInt(
    cfg?.get?.('jiraTelemetry.backoffMaxMs'),
    1_000,
    10 * 60_000,
    defaults?.jiraTelemetry?.backoffMaxMs ?? 60_000
  );

  const persistQueue = coerceBool(cfg?.get?.('jiraTelemetry.persistQueue'), defaults?.jiraTelemetry?.persistQueue ?? true);

  const debugLogging = coerceBool(cfg?.get?.('jiraTelemetry.debugLogging'), defaults?.jiraTelemetry?.debugLogging ?? false);

  return {
    apiBaseUrl: normalizeBaseUrl(String(apiBaseUrlRaw)),
    language: String(language || 'auto'),
    jiraTelemetry: {
      enabled,
      ingestionUrlOverride,
      ingestionPath,
      flushIntervalMs,
      maxBatchSize,
      maxQueueSize,
      maxPersistBytes,
      requestTimeoutMs,
      maxQueueItemAgeMs,
      backoffBaseMs,
      backoffMaxMs,
      persistQueue,
      debugLogging,
    },
  };
}

/**
 * Privacy-preserving workspace identifier:
 * sha256(machineId + ":" + firstWorkspaceFolderPath)
 *
 * If 'vscode' isn't available (unit tests), you can pass explicit values.
 */
export function computeWorkspaceIdSha256Ref(params?: {
  machineId?: string;
  workspacePath?: string;
}): `sha256:${string}` {
  const vscode = tryRequireVscode();

  const machineId = String(params?.machineId ?? vscode?.env?.machineId ?? '').trim() || 'unknown-machine';
  const wsPath =
    String(params?.workspacePath ?? vscode?.workspace?.workspaceFolders?.[0]?.uri?.fsPath ?? '').trim() || 'no-workspace';

  const basis = `${machineId}:${wsPath}`;
  const hex = createHash('sha256').update(basis, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

/**
 * Best-effort helper to pick a reasonable default logger.
 */
export function defaultLogger(debug: boolean = false): Logger {
  const prefix = '[jira-telemetry]';
  if (debug) {
    return {
      info: (msg) => console.log(`${prefix} ${msg}`),
      warn: (msg) => console.warn(`${prefix} ${msg}`),
      error: (msg, err) => console.error(`${prefix} ${msg}`, err),
    };
  }
  return {
    info: (_msg) => void 0,
    warn: (msg) => console.warn(`${prefix} ${msg}`),
    error: (msg, err) => console.error(`${prefix} ${msg}`, err),
  };
}

/**
 * Narrow helper type for VS Code ExtensionContext without importing vscode at runtime.
 */
export type ExtensionContextLike = vscodeT.ExtensionContext;
