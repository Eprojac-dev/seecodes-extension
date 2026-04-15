import { extractIssueKeysFromText } from './types';

/**
 * Normalize common git ref prefixes so matching is more consistent.
 *
 * Examples:
 * - "refs/heads/feature/ABC-123-thing" -> "feature/ABC-123-thing"
 * - "origin/feature/ABC-123-thing" -> "feature/ABC-123-thing"
 */
export function normalizeBranchName(rawBranchName: string | null | undefined): string {
  const s = String(rawBranchName ?? '').trim();
  if (!s) return '';

  // Standard git ref prefixes
  const prefixes = ['refs/heads/', 'refs/remotes/', 'refs/', 'remotes/'];
  for (const p of prefixes) {
    if (s.startsWith(p)) return s.slice(p.length);
  }

  // Common remote prefix (origin/...)
  const originPrefix = 'origin/';
  if (s.startsWith(originPrefix)) return s.slice(originPrefix.length);

  return s;
}

/**
 * Detect Jira issue keys embedded in a branch name.
 *
 * Deterministic behavior:
 * - Returns keys in first-occurrence order
 * - Normalizes keys to canonical uppercase ("abc-123" -> "ABC-123")
 *
 * This is the Step 7 primitive that supports rule #1:
 * "If branchName contains an issue key like ABC-123, link to that issue automatically."
 */
export function detectIssueKeysFromBranchName(branchName: string | null | undefined): string[] {
  const normalized = normalizeBranchName(branchName);
  if (!normalized) return [];
  return extractIssueKeysFromText(normalized);
}

/**
 * Detect the single Jira issue key to attribute, using "first match wins".
 */
export function detectIssueKeyFromBranchName(branchName: string | null | undefined): string | null {
  const keys = detectIssueKeysFromBranchName(branchName);
  return keys.length > 0 ? keys[0] : null;
}

/**
 * Convenience helper: returns both issueKey + projectKey (derived from issueKey),
 * or null if no key is detected.
 */
export function detectIssueFromBranchName(
  branchName: string | null | undefined
): { issueKey: string; projectKey: string } | null {
  const issueKey = detectIssueKeyFromBranchName(branchName);
  if (!issueKey) return null;
  const projectKey = issueKey.split('-', 1)[0];
  return { issueKey, projectKey };
}

