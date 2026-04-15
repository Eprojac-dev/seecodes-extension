export const TELEMETRY_SCHEMA_NAME = 'com.seecodes.jira.ai_telemetry_event' as const;
export const TELEMETRY_SCHEMA_VERSION = '1.0.0' as const;

export const DEFAULT_TELEMETRY_EVENT_TYPE = 'ai.usage' as const;

export const MAX_STR = 4096 as const;
export const MAX_REPO_URL = 2048 as const;
export const MAX_BRANCH_NAME = 512 as const;
export const MAX_ISSUE_HINT = 2048 as const;
export const MAX_PATH_HINTS = 200 as const;

export const MAX_DURATION_MS = 86_400_000 as const; // 24h

export const SHA256_REF_REGEX = /^sha256:[0-9a-f]{64}$/;

export const PROJECT_KEY_REGEX = /^[A-Z][A-Z0-9]{1,49}$/;
export const ISSUE_KEY_REGEX = /^(?<project>[A-Z][A-Z0-9]{1,49})-(?<num>[0-9]{1,18})$/;

// Conservative extraction boundaries to avoid over-matching in branch names / free text.
// Mirrors backend extraction behavior.
export const ISSUE_KEY_EXTRACT_REGEX =
  /(?<![A-Z0-9])(?<key>[A-Z][A-Z0-9]{1,49}-[0-9]{1,18})(?![A-Z0-9])/gi;

// Require timezone to avoid ambiguity across tenants.
// Accepts "Z" or "+/-HH:MM". Allows optional fractional seconds.
export const RFC3339_WITH_TZ_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

