import * as vscode from 'vscode';
import { MAX_DURATION_MS } from './constants';

export type ActivitySource =
  | 'textDocumentChange'
  | 'selectionChange'
  | 'visibleRangeChange'
  | 'activeEditorChange'
  | 'windowFocusChange'
  | 'manual';

export interface ActivityTrackerOptions {
  /**
   * Idle cutoff for attributing "active time".
   * If time between activity events exceeds this threshold, the previous active segment is closed.
   *
   * Default: 120_000ms (2 minutes).
   */
  idleThresholdMs?: number;

  /**
   * Optional clock injection for deterministic tests.
   * Default: Date.now
   */
  now?: () => number;

  /**
   * Whether to count cursor/selection changes as activity.
   * Default: true
   */
  includeSelectionChanges?: boolean;

  /**
   * Whether to count visible range changes (scrolling) as activity.
   * Default: true
   */
  includeScrollChanges?: boolean;

  /**
   * Whether to count active editor changes as activity.
   * Default: true
   */
  includeEditorChanges?: boolean;
}

export interface ActivityTrackerSnapshot {
  focused: boolean;
  idleThresholdMs: number;
  accumulatedMs: number;
  activeSegmentStartMs: number | null;
  lastActivityMs: number | null;
}

/**
 * ActivityTracker measures *human active time* (best-effort) for telemetry.
 *
 * Philosophy (defensible measurement):
 * - We do not claim "time since last request".
 * - We approximate "manual labor" as *active editor time* using keyboard/mouse-derived editor signals,
 *   with an idle cutoff (default 2 minutes).
 *
 * How it works:
 * - Each user activity event (typing, selection change, scrolling, editor switch) is treated as a signal.
 * - Time between consecutive signals counts as "active" only if it is <= idleThresholdMs.
 * - When asked (peek/consume), we optionally include the time from the last signal to "now" if still within idle threshold.
 *
 * Notes:
 * - VS Code does not expose raw mouse movement events; selection/scrolling are practical proxies.
 * - This tracker stores only durations/timestamps (no file paths, no PII).
 */
export class ActivityTracker implements vscode.Disposable {
  private readonly idleThresholdMs: number;
  private readonly now: () => number;

  private readonly includeSelectionChanges: boolean;
  private readonly includeScrollChanges: boolean;
  private readonly includeEditorChanges: boolean;

  private focused = true;

  private accumulatedMs = 0;
  private activeSegmentStartMs: number | null = null;
  private lastActivityMs: number | null = null;

  private started = false;
  private disposables: vscode.Disposable[] = [];

  constructor(opts: ActivityTrackerOptions = {}) {
    const idle = Number.isFinite(opts.idleThresholdMs as number) ? Number(opts.idleThresholdMs) : 120_000;
    // Guardrails: prevent nonsensical settings (min 1s, max 30min).
    this.idleThresholdMs = clampInt(idle, 1_000, 1_800_000);

    this.now = opts.now ?? (() => Date.now());

    this.includeSelectionChanges = opts.includeSelectionChanges !== false;
    this.includeScrollChanges = opts.includeScrollChanges !== false;
    this.includeEditorChanges = opts.includeEditorChanges !== false;
  }

  /**
   * Start listening to VS Code editor/window events.
   * Safe to call multiple times (subsequent calls are no-ops).
   */
  start(): void {
    if (this.started) return;
    this.started = true;

    // Initialize focus state as best-effort.
    // In most cases this is correct; it will also be updated by onDidChangeWindowState.
    try {
      this.focused = vscode.window.state.focused;
    } catch {
      this.focused = true;
    }

    // 1) Typing / edits
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (!this.focused) return;
        if (!isEligibleDocument(e.document)) return;
        this.recordActivity('textDocumentChange');
      })
    );

    // 2) Cursor movement / selection changes (keyboard or mouse)
    if (this.includeSelectionChanges) {
      this.disposables.push(
        vscode.window.onDidChangeTextEditorSelection((e) => {
          if (!this.focused) return;
          if (!isEligibleDocument(e.textEditor?.document)) return;
          this.recordActivity('selectionChange');
        })
      );
    }

    // 3) Scrolling (mouse wheel / trackpad) and viewport changes
    if (this.includeScrollChanges) {
      this.disposables.push(
        vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
          if (!this.focused) return;
          if (!isEligibleDocument(e.textEditor?.document)) return;
          this.recordActivity('visibleRangeChange');
        })
      );
    }

    // 4) Switching editors can be a strong signal of active navigation
    if (this.includeEditorChanges) {
      this.disposables.push(
        vscode.window.onDidChangeActiveTextEditor((editor) => {
          if (!this.focused) return;
          if (!isEligibleDocument(editor?.document)) return;
          this.recordActivity('activeEditorChange');
        })
      );
    }

    // 5) Window focus: stop counting when VS Code loses focus
    this.disposables.push(
      vscode.window.onDidChangeWindowState((s) => {
        const nowMs = this.now();

        if (this.focused && !s.focused) {
          // Flush any open segment up to focus loss (defensible: user was still in VS Code until it lost focus).
          this.flushTo(nowMs);
          this.resetOpenSegment();
        }

        this.focused = s.focused;

        if (this.focused) {
          // Focus regained: do NOT open a segment automatically.
          // We'll only start counting when we receive a real activity event.
          this.recordActivity('windowFocusChange');
          // recordActivity will start a segment at "now" which can overcount if user doesn't do anything.
          // To avoid that, immediately close and leave no open segment; the focus change itself isn't "editor labor".
          this.flushTo(nowMs);
          this.resetOpenSegment();
        }
      })
    );
  }

  /**
   * Explicitly record an activity signal.
   * Useful for wiring additional signals (e.g., a command that indicates user interaction),
   * and for deterministic tests (by providing atMs).
   */
  recordActivity(source: ActivitySource = 'manual', atMs?: number): void {
    const t = sanitizeNow(atMs ?? this.now());

    // If VS Code isn't focused, do not count activity (defensible).
    if (!this.focused && source !== 'manual') {
      return;
    }

    // First activity opens a segment
    if (this.activeSegmentStartMs === null || this.lastActivityMs === null) {
      this.activeSegmentStartMs = t;
      this.lastActivityMs = t;
      return;
    }

    // Guard against clock skew / non-monotonic input
    if (t < this.lastActivityMs) {
      // Ignore backward events; do not corrupt state.
      return;
    }

    const gap = t - this.lastActivityMs;

    if (gap <= this.idleThresholdMs) {
      // Continue the segment
      this.lastActivityMs = t;
      return;
    }

    // Idle gap too large: close previous segment at lastActivityMs (not at t),
    // then start a new segment at t.
    this.accumulatedMs = clampInt(
      this.accumulatedMs + Math.max(0, this.lastActivityMs - this.activeSegmentStartMs),
      0,
      MAX_DURATION_MS
    );

    this.activeSegmentStartMs = t;
    this.lastActivityMs = t;
  }

  /**
   * Return active ms since the last reset/consume, *without* resetting.
   * Includes time since last activity up to now, but only if within idle threshold.
   */
  peekActiveMs(nowMs?: number): number {
    const nowT = sanitizeNow(nowMs ?? this.now());
    const total = this.accumulatedMs + this.currentOpenSegmentMs(nowT);
    return clampInt(total, 0, MAX_DURATION_MS);
  }

  /**
   * Return active ms since the last consume/reset, then reset internal counters.
   * This is typically what you'd attach to a telemetry event as humanActiveMs.
   */
  consumeActiveMs(nowMs?: number): number {
    const nowT = sanitizeNow(nowMs ?? this.now());
    const total = this.accumulatedMs + this.currentOpenSegmentMs(nowT);

    this.accumulatedMs = 0;
    this.resetOpenSegment();

    return clampInt(total, 0, MAX_DURATION_MS);
  }

  /**
   * Reset counters without returning a value.
   */
  reset(): void {
    this.accumulatedMs = 0;
    this.resetOpenSegment();
  }

  /**
   * Snapshot for debugging/tests.
   */
  snapshot(): ActivityTrackerSnapshot {
    return {
      focused: this.focused,
      idleThresholdMs: this.idleThresholdMs,
      accumulatedMs: this.accumulatedMs,
      activeSegmentStartMs: this.activeSegmentStartMs,
      lastActivityMs: this.lastActivityMs,
    };
  }

  /**
   * Flush open segment into accumulatedMs up to "now" (bounded by idle rules),
   * then keep the segment open (caller may also resetOpenSegment()).
   */
  private flushTo(nowMs: number): void {
    if (this.activeSegmentStartMs === null || this.lastActivityMs === null) return;

    const end = computeOpenEnd(nowMs, this.lastActivityMs, this.idleThresholdMs, this.focused);
    const seg = Math.max(0, end - this.activeSegmentStartMs);

    this.accumulatedMs = clampInt(this.accumulatedMs + seg, 0, MAX_DURATION_MS);

    // Keep the segment consistent: if we flushed to "end", update start/last accordingly.
    // If we flushed to lastActivityMs (idle exceeded), the segment should be considered closed.
    if (end === this.lastActivityMs) {
      // Closed
      this.resetOpenSegment();
      return;
    }

    // Flushed to now (still within idle): rebase to avoid double counting on subsequent flushes.
    this.activeSegmentStartMs = end;
    this.lastActivityMs = end;
  }

  private resetOpenSegment(): void {
    this.activeSegmentStartMs = null;
    this.lastActivityMs = null;
  }

  private currentOpenSegmentMs(nowMs: number): number {
    if (this.activeSegmentStartMs === null || this.lastActivityMs === null) return 0;

    const end = computeOpenEnd(nowMs, this.lastActivityMs, this.idleThresholdMs, this.focused);
    return Math.max(0, end - this.activeSegmentStartMs);
  }

  dispose(): void {
    for (const d of this.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    this.disposables = [];
    this.started = false;
  }
}

function clampInt(n: number, minV: number, maxV: number): number {
  const x = Number.isFinite(n) ? Math.trunc(n) : minV;
  return Math.max(minV, Math.min(maxV, x));
}

function sanitizeNow(n: number): number {
  const x = Number.isFinite(n) ? Math.trunc(n) : Date.now();
  return x < 0 ? 0 : x;
}

function computeOpenEnd(nowMs: number, lastActivityMs: number, idleThresholdMs: number, focused: boolean): number {
  if (!focused) return lastActivityMs;
  const gap = nowMs - lastActivityMs;
  if (gap <= idleThresholdMs) return nowMs;
  return lastActivityMs;
}

function isEligibleDocument(doc: vscode.TextDocument | undefined | null): boolean {
  if (!doc) return false;

  // Count only "editor-like" documents. Exclude known non-code UI streams.
  // This list is conservative and can be extended later.
  const scheme = String(doc.uri?.scheme ?? '').toLowerCase();
  if (!scheme) return false;

  const excluded = new Set([
    'output',
    'debug',
    'vscode',
    'extension-output',
    'vscode-notebook-cell',
    'walkthrough',
    'comment',
    'log',
  ]);

  if (excluded.has(scheme)) return false;

  // If there is an active text editor and it matches doc, that's a strong signal
  // this is a real editing context.
  // Otherwise still allow file-like docs.
  const allowed = new Set(['file', 'untitled', 'vscode-remote', 'git', 'memfs']);
  if (allowed.has(scheme)) return true;

  // Default allow other schemes (e.g., remote/workspace providers) unless explicitly excluded above.
  return true;
}

/**
 * Helper for one-line setup in extension activation:
 * - creates tracker
 * - starts it
 * - registers for disposal
 */
export function startActivityTracker(
  context: vscode.ExtensionContext,
  opts: ActivityTrackerOptions = {}
): ActivityTracker {
  const tracker = new ActivityTracker(opts);
  tracker.start();
  context.subscriptions.push(tracker);
  return tracker;
}

