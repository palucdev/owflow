import { HookEventName, type EventName, type HookRetryConfig } from '../../types/hook-types.js';
import { resolveMaxAttempts } from '../hooks-config.js';
import { hasCriticalSignal } from '../runtime/critical-signal.js';
import { buildProcessFailureError, resolveFailureHint, type FailureTrackerEntry, type HookFailureTracker } from '../runtime/failure-policy.js';
import type { OwflowAttemptContext } from './payload-builder.js';

export type FailureOutcome =
  // continue: soft tool.execute.after (output bridged, loop continues); throw: soft
  // tool.execute.before (agent-delivered error); abort: hard stop (session ends).
  // The reason member is the text status entries and JSONL logs carry: the
  // agent-facing text for tool events, the raw hook reason for other gates.
  | { readonly action: 'continue'; readonly reason: string; readonly error: Error }
  | { readonly action: 'throw' | 'abort'; readonly reason: string | undefined; readonly error: Error };

export const POST_TOOL_CHECK_HINT = 'Fix the reported issues to keep code quality standards.';

interface TrackerBoundOptions {
  readonly event: EventName;
  readonly scriptPath: string;
  readonly sessionID?: string;
  readonly tracker: HookFailureTracker;
}

export interface FailureOutcomeOptions extends TrackerBoundOptions {
  readonly retryConfig: HookRetryConfig;
  readonly rawReason: string | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

export const isToolExecuteEvent = (event: EventName): boolean =>
  event === HookEventName.ToolExecuteBefore || event === HookEventName.ToolExecuteAfter;

export const trackerEntry = (options: TrackerBoundOptions): FailureTrackerEntry => ({
  event: options.event,
  checkKey: options.scriptPath,
  ...(options.sessionID !== undefined && { sessionID: options.sessionID }),
});

// D4: scripts are stateless consumers of the plugin-owned counters — each
// per-entry stdin payload carries the peeked attempt context for its hook.
export const buildOwflowAttemptContext = (
  options: TrackerBoundOptions & { readonly retryConfig: HookRetryConfig },
): OwflowAttemptContext | undefined => {
  if (!isToolExecuteEvent(options.event)) return undefined;
  const entry = trackerEntry(options);
  const lastHint = options.tracker.getLastHint(entry);
  return {
    attempt: options.tracker.getCount(entry) + 1,
    maxAttempts: resolveMaxAttempts(options.retryConfig, options.event),
    ...(lastHint !== undefined && { lastHint }),
  };
};

// A clean run re-arms the escalation budget for this (event, script, session).
export const recordSuccessfulToolRun = (options: TrackerBoundOptions): void => {
  if (isToolExecuteEvent(options.event)) options.tracker.recordSuccess(trackerEntry(options));
};

export const appendOutputText = (output: Record<string, unknown> | undefined, text: string): void => {
  if (output === undefined) return;
  const existing = typeof output.output === 'string' ? output.output : '';
  output.output = existing === '' ? text : `${existing}\n\n${text}`;
};

export interface PostToolCheckBlockOptions {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly reason: string | undefined;
}

// The soft tool.execute.after failure block: one format shared by the legacy
// escalation path and the mutation-aware classification in run-outcome.ts.
export const buildPostToolCheckBlock = ({ attempt, maxAttempts, reason }: PostToolCheckBlockOptions): string =>
  `[Post-Tool Check Failed (attempt ${attempt}/${maxAttempts})]:\n${reason || 'Check failed'}\nHint: ${POST_TOOL_CHECK_HINT}`;

export const POST_TOOL_HINT_LABEL = '[Post-Tool Hint]:';

export interface PostToolHintOptions {
  readonly event: EventName;
  readonly output?: Record<string, unknown>;
  readonly stdout: string;
}

// A successful post-tool hook's plain-text stdout is appended to output.output
// so the hint reaches agent context without interrupting the turn. Empty stdout
// is a no-op; the no-mutation-envelope condition becomes meaningful when
// mutation envelopes take over the output patch.
export const bridgePostToolHint = (options: PostToolHintOptions): void => {
  if (options.event !== HookEventName.ToolExecuteAfter) return;
  const stdout = options.stdout.trim();
  if (stdout.length === 0) return;
  appendOutputText(options.output, `${POST_TOOL_HINT_LABEL}\n${stdout}`);
};

const resolveToolFailure = (options: FailureOutcomeOptions, attempt: number): FailureOutcome => {
  const { event, scriptPath, rawReason } = options;
  const maxAttempts = resolveMaxAttempts(options.retryConfig, event);
  const isCritical = hasCriticalSignal({ stdout: options.stdout, stderr: options.stderr, reason: rawReason });
  if (isCritical || attempt >= maxAttempts) {
    const error = buildProcessFailureError({ scriptPath, reason: rawReason, event, attempt, maxAttempts, isCritical });
    return { action: 'abort', reason: error.message, error };
  }
  if (event === HookEventName.ToolExecuteAfter) {
    const block = buildPostToolCheckBlock({ attempt, maxAttempts, reason: rawReason });
    return { action: 'continue', reason: block, error: new Error(block) };
  }
  const error = buildProcessFailureError({ scriptPath, reason: rawReason, event, attempt, maxAttempts });
  return { action: 'throw', reason: error.message, error };
};

// The PR's handleFailure: soft tool failures deliver descriptive hints into the
// agent's context instead of hard-aborting; escalation to a session abort fires
// only when the configured retry budget is exhausted or a CRITICAL: signal is
// present. Non-tool gate events keep their fail-closed baseline.
export const resolveFailureOutcome = (options: FailureOutcomeOptions): FailureOutcome => {
  const { event, scriptPath, rawReason, tracker } = options;
  if (!isToolExecuteEvent(event)) {
    const error = buildProcessFailureError({ scriptPath, reason: rawReason, event });
    return { action: 'abort', reason: rawReason, error };
  }
  const entry = trackerEntry(options);
  const attempt = tracker.getCount(entry) + 1;
  tracker.recordFailure(entry, resolveFailureHint({ scriptPath, reason: rawReason, event }));
  return resolveToolFailure(options, attempt);
};
