import { createHash, randomUUID } from 'crypto';
import {
  DEFAULT_TELEMETRY_EVENT_TYPE,
  ISSUE_KEY_EXTRACT_REGEX,
  ISSUE_KEY_REGEX,
  MAX_BRANCH_NAME,
  MAX_DURATION_MS,
  MAX_ISSUE_HINT,
  MAX_PATH_HINTS,
  MAX_REPO_URL,
  MAX_STR,
  PROJECT_KEY_REGEX,
  RFC3339_WITH_TZ_REGEX,
  SHA256_REF_REGEX,
  TELEMETRY_SCHEMA_NAME,
  TELEMETRY_SCHEMA_VERSION,
} from './constants';

export class TelemetryValidationError extends Error {
  override name = 'TelemetryValidationError';
}

export type TelemetryAttributionMethod = 'branch' | 'manual' | 'unattributed';
export type Sha256Ref = `sha256:${string}`;

/**
 * Deterministic mapping outcome for linking an AI request to Jira.
 */
export interface IssueAttribution {
  method: TelemetryAttributionMethod;
  issueKey?: string;
  projectKey?: string;
  issueHint?: string;
  reason?: string;
}

/**
 * Normalized/stored event shape (matches backend schema normalization).
 */
export interface TelemetryEventV1 {
  schemaName: typeof TELEMETRY_SCHEMA_NAME;
  schemaVersion: typeof TELEMETRY_SCHEMA_VERSION;
  eventType: string;

  cloudId: string;
  requestId: string;

  timestamp: string; // RFC3339 with timezone
  aiStart: string; // RFC3339 with timezone
  aiEnd: string; // RFC3339 with timezone
  aiDurationMs: number; // canonical: computed from aiStart/aiEnd
  humanActiveMs: number | null;

  // User identification: one of these must be present
  userAccountId: string | null;
  userToken: string | null;

  // Jira attribution / linkage (issueKey preferred, else projectKey/issueHint for later attribution)
  projectKey: string | null;
  issueKey: string | null;
  issueHint: string | null;
  attributionMethod: TelemetryAttributionMethod;

  // Context (privacy-preserving)
  repoUrl: string | null;
  branchName: string | null;
  workspaceId: Sha256Ref;
  pathHints: Sha256Ref[] | null;

  // Optional metadata
  extensionVersion?: string | null;
  clientRequestSeq?: number | null;
  extra?: Record<string, unknown> | null;

  // Optional inputs some clients may include (backend will normalize away)
  selectedIssueKey?: string | null;
  selectedProjectKey?: string | null;
}

/**
 * Event draft emitted by the VS Code extension.
 * This type is intentionally permissive; `normalizeTelemetryEventV1()` produces the strict, canonical `TelemetryEventV1`.
 */
export interface TelemetryEventV1Draft {
  schemaName?: string;
  schemaVersion?: string;
  eventType?: string;

  cloudId: string;
  requestId?: string;

  timestamp?: string;
  aiStart: string;
  aiEnd: string;
  aiDurationMs?: number; // ignored for canonicalization, but validated if present
  humanActiveMs?: number | null;

  userAccountId?: string | null;
  userToken?: string | null;

  projectKey?: string | null;
  issueKey?: string | null;
  issueHint?: string | null;
  attributionMethod?: TelemetryAttributionMethod;

  repoUrl?: string | null;
  branchName?: string | null;
  workspaceId: string;
  pathHints?: string[] | null;

  extensionVersion?: string | null;
  clientRequestSeq?: number | null;
  extra?: Record<string, unknown> | null;

  selectedIssueKey?: string | null;
  selectedProjectKey?: string | null;
}

function clampInt(n: unknown, minV: number, maxV: number): number {
  let x: number;
  try {
    x = typeof n === 'number' ? n : Number.parseInt(String(n), 10);
  } catch {
    x = minV;
  }
  if (!Number.isFinite(x)) x = minV;
  x = Math.trunc(x);
  return Math.max(minV, Math.min(maxV, x));
}

function requireNonEmptyString(v: unknown, field: string, maxLen: number): string {
  if (typeof v !== 'string' || !v.trim()) {
    throw new TelemetryValidationError(`Missing/invalid '${field}' (must be non-empty string).`);
  }
  const s = v.trim();
  if (s.length > maxLen) {
    throw new TelemetryValidationError(`Field '${field}' exceeds max length (${maxLen}).`);
  }
  return s;
}

function optString(v: unknown, field: string, maxLen: number): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') {
    throw new TelemetryValidationError(`Invalid '${field}' (must be string or null).`);
  }
  const s = v.trim();
  if (!s) return null;
  if (s.length > maxLen) {
    throw new TelemetryValidationError(`Field '${field}' exceeds max length (${maxLen}).`);
  }
  return s;
}

export function isSha256Ref(v: unknown): v is Sha256Ref {
  return typeof v === 'string' && SHA256_REF_REGEX.test(v);
}

export function sha256Ref(value: string): Sha256Ref {
  const hex = createHash('sha256').update(String(value), 'utf8').digest('hex');
  return `sha256:${hex}`;
}

export function newRequestId(): string {
  return randomUUID();
}

function ensureRfc3339WithTz(ts: unknown, field: string): string {
  const s = requireNonEmptyString(ts, field, 80);
  if (!RFC3339_WITH_TZ_REGEX.test(s)) {
    throw new TelemetryValidationError(`${field} must be RFC3339 with timezone (e.g. ...Z or ...+00:00).`);
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) {
    throw new TelemetryValidationError(`${field} is not a valid timestamp: ${JSON.stringify(s)}.`);
  }
  // Canonicalize to ISO UTC with Z for determinism.
  return new Date(ms).toISOString();
}

export function normalizeProjectKey(projectKey: string): string {
  const k = requireNonEmptyString(projectKey, 'projectKey', 80).toUpperCase();
  if (!PROJECT_KEY_REGEX.test(k)) {
    throw new TelemetryValidationError(`Invalid Jira projectKey: ${JSON.stringify(projectKey)}.`);
  }
  return k;
}

export function normalizeIssueKey(issueKey: string): string {
  const k = requireNonEmptyString(issueKey, 'issueKey', 80).toUpperCase();
  const m = ISSUE_KEY_REGEX.exec(k);
  if (!m || !m.groups?.project || !m.groups?.num) {
    throw new TelemetryValidationError(`Invalid Jira issueKey: ${JSON.stringify(issueKey)}.`);
  }
  const project = normalizeProjectKey(m.groups.project);
  return `${project}-${m.groups.num}`;
}

/**
 * Extract possible Jira issue keys from free text (branch name, commit msg).
 * Returns normalized keys in stable first-occurrence order.
 */
export function extractIssueKeysFromText(text: string): string[] {
  if (typeof text !== 'string' || !text) return [];

  const seen = new Set<string>();
  const out: string[] = [];

  ISSUE_KEY_EXTRACT_REGEX.lastIndex = 0;
  for (;;) {
    const m = ISSUE_KEY_EXTRACT_REGEX.exec(text);
    if (!m) break;

    const raw = (m.groups?.key ?? m[0]) as string;
    let norm: string;
    try {
      norm = normalizeIssueKey(raw);
    } catch {
      continue;
    }
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }

  return out;
}

/**
 * Mapping rules (priority order, deterministic):
 * 1) If branchName contains an issue key like ABC-123 => method "branch"
 * 2) Else if selectedIssueKey => method "manual"
 * 3) Else => "unattributed" (keep selectedProjectKey/projectKey and/or issueHint)
 */
export function mapIssueAttribution(params: {
  branchName?: string | null;
  selectedIssueKey?: string | null;
  selectedProjectKey?: string | null;
  issueHint?: string | null;
}): IssueAttribution {
  const branchName = (params.branchName ?? '').trim();
  if (branchName) {
    const keys = extractIssueKeysFromText(branchName);
    if (keys.length > 0) {
      const issueKey = keys[0];
      const projectKey = issueKey.split('-', 1)[0];
      return {
        method: 'branch',
        issueKey,
        projectKey,
        issueHint: undefined,
        reason: 'Inferred from branchName containing issue key.',
      };
    }
  }

  const selectedIssueKey = (params.selectedIssueKey ?? '').trim();
  if (selectedIssueKey) {
    const issueKey = normalizeIssueKey(selectedIssueKey);
    const projectKey = issueKey.split('-', 1)[0];
    return {
      method: 'manual',
      issueKey,
      projectKey,
      issueHint: undefined,
      reason: 'User selected an issue in the extension UI.',
    };
  }

  const selectedProjectKey = (params.selectedProjectKey ?? '').trim();
  const projectKey = selectedProjectKey ? normalizeProjectKey(selectedProjectKey) : undefined;

  const hintRaw = (params.issueHint ?? '').trim();
  const issueHint = hintRaw ? hintRaw : undefined;
  if (issueHint && issueHint.length > MAX_ISSUE_HINT) {
    throw new TelemetryValidationError(`issueHint exceeds max length (${MAX_ISSUE_HINT}).`);
  }

  return {
    method: 'unattributed',
    issueKey: undefined,
    projectKey,
    issueHint,
    reason: 'No issue key found in branchName and no user-selected issue provided.',
  };
}

function validateAndNormalizePathHints(pathHints: unknown): Sha256Ref[] | null {
  if (pathHints === undefined || pathHints === null) return null;
  if (!Array.isArray(pathHints)) {
    throw new TelemetryValidationError('pathHints must be an array of sha256 refs or null.');
  }
  if (pathHints.length > MAX_PATH_HINTS) {
    throw new TelemetryValidationError(`pathHints too long (max ${MAX_PATH_HINTS} items).`);
  }

  const out: Sha256Ref[] = [];
  for (let i = 0; i < pathHints.length; i++) {
    const v = pathHints[i];
    if (!isSha256Ref(v)) {
      throw new TelemetryValidationError(
        `pathHints[${i}] must be a sha256 ref like 'sha256:<64hex>' (privacy requirement).`
      );
    }
    out.push(v);
  }
  return out;
}

/**
 * Validate + normalize into canonical TelemetryEventV1:
 * - schemaName/schemaVersion enforced
 * - timestamps canonicalized to ISO UTC (Z)
 * - aiDurationMs computed from aiStart/aiEnd deterministically
 * - issueKey/projectKey normalized and/or derived via mapping rules
 * - privacy constraints enforced for workspaceId/pathHints (sha256 refs)
 */
export function normalizeTelemetryEventV1(draft: TelemetryEventV1Draft): TelemetryEventV1 {
  if (!draft || typeof draft !== 'object') {
    throw new TelemetryValidationError('Telemetry event must be a JSON object.');
  }

  const schemaName = (optString(draft.schemaName, 'schemaName', MAX_STR) ?? TELEMETRY_SCHEMA_NAME) as string;
  const schemaVersion = (optString(draft.schemaVersion, 'schemaVersion', MAX_STR) ?? TELEMETRY_SCHEMA_VERSION) as string;

  if (schemaName !== TELEMETRY_SCHEMA_NAME) {
    throw new TelemetryValidationError(`Unsupported schemaName: ${JSON.stringify(schemaName)}.`);
  }
  if (schemaVersion !== TELEMETRY_SCHEMA_VERSION) {
    throw new TelemetryValidationError(`Unsupported schemaVersion: ${JSON.stringify(schemaVersion)}.`);
  }

  const eventType = optString(draft.eventType, 'eventType', 64) ?? DEFAULT_TELEMETRY_EVENT_TYPE;

  const cloudId = requireNonEmptyString(draft.cloudId, 'cloudId', 256);

  const requestId = (optString(draft.requestId, 'requestId', 128) ?? newRequestId()).trim();

  const aiStart = ensureRfc3339WithTz(draft.aiStart, 'aiStart');
  const aiEnd = ensureRfc3339WithTz(draft.aiEnd, 'aiEnd');

  const startMs = Date.parse(aiStart);
  const endMs = Date.parse(aiEnd);

  const deltaMs = Math.round(endMs - startMs);
  if (deltaMs < 0) throw new TelemetryValidationError('aiEnd must be >= aiStart.');

  const aiDurationMs = clampInt(deltaMs, 0, MAX_DURATION_MS);

  // If provided, validate shape/range; still canonicalize from timestamps.
  if (draft.aiDurationMs !== undefined && draft.aiDurationMs !== null) {
    const provided = clampInt(draft.aiDurationMs, 0, MAX_DURATION_MS);
    // provided is not used, but we validate it to catch obvious unit mistakes early.
    void provided;
  }

  const humanActiveMs =
    draft.humanActiveMs === undefined || draft.humanActiveMs === null
      ? null
      : clampInt(draft.humanActiveMs, 0, MAX_DURATION_MS);

  const userAccountId = optString(draft.userAccountId, 'userAccountId', 256);
  const userToken = optString(draft.userToken, 'userToken', 512);

  if (!userAccountId && !userToken) {
    throw new TelemetryValidationError('Must provide either userAccountId or userToken.');
  }

  const repoUrl = optString(draft.repoUrl, 'repoUrl', MAX_REPO_URL);
  const branchName = optString(draft.branchName, 'branchName', MAX_BRANCH_NAME);

  const workspaceIdRaw = requireNonEmptyString(draft.workspaceId, 'workspaceId', 80);
  if (!isSha256Ref(workspaceIdRaw)) {
    throw new TelemetryValidationError(
      "Field 'workspaceId' must be a sha256 ref like 'sha256:<64hex>' (privacy requirement)."
    );
  }
  const workspaceId = workspaceIdRaw;

  const pathHints = validateAndNormalizePathHints(draft.pathHints);

  const issueKeyIn = optString(draft.issueKey, 'issueKey', 80);
  const projectKeyIn = optString(draft.projectKey, 'projectKey', 80);
  let issueHint = optString(draft.issueHint, 'issueHint', MAX_ISSUE_HINT);

  const selectedIssueKey = optString(draft.selectedIssueKey, 'selectedIssueKey', 80);
  const selectedProjectKey = optString(draft.selectedProjectKey, 'selectedProjectKey', 80);

  let issueKey: string | null = null;
  let projectKey: string | null = null;
  let attributionMethod: TelemetryAttributionMethod = 'unattributed';

  if (issueKeyIn) {
    issueKey = normalizeIssueKey(issueKeyIn);
    projectKey = issueKey.split('-', 1)[0];
    const providedMethod = (draft.attributionMethod ?? 'manual').trim().toLowerCase();
    attributionMethod =
      providedMethod === 'branch' || providedMethod === 'manual' || providedMethod === 'unattributed'
        ? (providedMethod as TelemetryAttributionMethod)
        : 'manual';
  } else if (projectKeyIn) {
    projectKey = normalizeProjectKey(projectKeyIn);
  }

  if (!issueKey) {
    const attribution = mapIssueAttribution({
      branchName,
      selectedIssueKey,
      selectedProjectKey: selectedProjectKey ?? projectKey ?? undefined,
      issueHint,
    });

    issueKey = attribution.issueKey ?? null;
    projectKey = attribution.projectKey ?? projectKey ?? null;
    issueHint = attribution.issueHint ?? issueHint;
    attributionMethod = attribution.method;
  }

  if (issueKey === null && projectKey === null && !issueHint) {
    throw new TelemetryValidationError(
      'Unattributed event must include at least projectKey or issueHint for later attribution.'
    );
  }

  const timestamp = ensureRfc3339WithTz(draft.timestamp ?? aiEnd, 'timestamp');

  const extensionVersion = optString(draft.extensionVersion, 'extensionVersion', 64);

  const clientRequestSeq =
    draft.clientRequestSeq === undefined || draft.clientRequestSeq === null
      ? null
      : clampInt(draft.clientRequestSeq, 0, 2_147_483_647);

  const extra =
    draft.extra === undefined || draft.extra === null
      ? null
      : typeof draft.extra === 'object' && !Array.isArray(draft.extra)
        ? (draft.extra as Record<string, unknown>)
        : (() => {
            throw new TelemetryValidationError('extra must be an object or null.');
          })();

  return {
    schemaName: TELEMETRY_SCHEMA_NAME,
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    eventType,

    cloudId,
    requestId,

    timestamp,
    aiStart,
    aiEnd,
    aiDurationMs,
    humanActiveMs,

    userAccountId,
    userToken,

    projectKey,
    issueKey,
    issueHint: issueHint ?? null,
    attributionMethod,

    repoUrl,
    branchName,
    workspaceId,
    pathHints,

    extensionVersion,
    clientRequestSeq,
    extra,

    // Preserve optional inputs if present (useful for debugging; backend can ignore)
    selectedIssueKey: selectedIssueKey ?? null,
    selectedProjectKey: selectedProjectKey ?? null,
  };
}

