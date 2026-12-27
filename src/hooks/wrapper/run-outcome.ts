import type { OwflowMutationEnvelope } from '../../types/hook-mutation-types.js';
import { HookEventName, type EventName } from '../../types/hook-types.js';
import { resolveMaxAttempts } from '../hooks-config.js';
import { hasCriticalSignal } from '../runtime/critical-signal.js';
import { buildProcessFailureError, resolveFailureHint, type FailureTrackerEntry } from '../runtime/failure-policy.js';
import type { HookProcessResult } from '../runtime/process-executor.js';
import { applyHookMutation } from '../runtime/mutation/mutation-appliers.js';
import { parseMutationEnvelope } from '../runtime/mutation/mutation-envelope.js';
import { buildMutationNotice, isMutableHookEvent } from '../runtime/mutation/mutation-notice.js';
import type { HookRunRequest } from './run-operations.js';
import {
  POST_TOOL_CHECK_HINT,
  buildOwflowAttemptContext,
  recordSuccessfulToolRun,
  resolveFailureOutcome,
  type FailureOutcomeOptions,
} from './tool-failure-escalation.js';

// The reason is the agent-facing text status entries and JSONL logs carry:
// the mutation notice on successful runs, the escalation block or Blocked
// error on failures.
export type RunOutcome =
  | { readonly isOk: true; readonly reason?: string }
  | { readonly isOk: false; readonly action: 'continue'; readonly reason: string; readonly error: Error }
  | { readonly isOk: false; readonly action: 'throw' | 'abort'; readonly reason: string | undefined; readonly error: Error };

export interface RunOutcomeOptions {
  readonly request: HookRunRequest;
  readonly result: HookProcessResult;
}

const PROTOCOL_ERROR_PREFIX = 'invalid mutation payload: ';
const HOOK_FAILED_REASON = 'hook failed';

interface MutationParse {
  readonly envelope?: OwflowMutationEnvelope;
  readonly protocolError?: string;
}

interface OutcomeState {
  readonly isOk: boolean;
  readonly reason: string | undefined;
  readonly isCritical: boolean;
  readonly envelope?: OwflowMutationEnvelope;
  readonly protocolError?: string;
  readonly notice?: string;
}

// Candidate detection lives in parseMutationEnvelope: ordinary text and
// non-envelope JSON resolve to kind 'none'; only strict validation throws.
const parseMutation = (event: EventName, rawStdout: string): MutationParse => {
  if (!isMutableHookEvent(event)) return {};
  try {
    const parsed = parseMutationEnvelope(rawStdout);
    return parsed.kind === 'mutation' ? { envelope: parsed.envelope } : {};
  } catch (error) {
    return { protocolError: error instanceof Error ? error.message : String(error) };
  }
};

interface ReasonOptions {
  readonly result: HookProcessResult;
  readonly parse: MutationParse;
}

// Failure reason precedence: stderr -> envelope reason -> envelope hint ->
// 'hook failed'. A parse error demotes a successful run to a failure and
// appends the protocol detail to a failing run's raw reason.
const resolveEffectiveReason = ({ result, parse }: ReasonOptions): string | undefined => {
  const { envelope, protocolError } = parse;
  if (envelope !== undefined && !result.isOk) {
    return result.rawStderr.trim() || envelope.reason?.trim() || envelope.hint.trim() || HOOK_FAILED_REASON;
  }
  if (protocolError !== undefined) {
    return result.isOk
      ? `${PROTOCOL_ERROR_PREFIX}${protocolError}`
      : `${result.reason ?? HOOK_FAILED_REASON}; ${PROTOCOL_ERROR_PREFIX}${protocolError}`;
  }
  return result.reason;
};

interface CriticalOptions {
  readonly result: HookProcessResult;
  readonly envelope?: OwflowMutationEnvelope;
  readonly protocolError?: string;
}

// CRITICAL: inside an envelope hint is ordinary text: only stderr and the
// envelope reason field count as hard-stop signals for envelope runs.
const hasCriticalSource = ({ result, envelope, protocolError }: CriticalOptions): boolean => {
  if (envelope !== undefined) return hasCriticalSignal({ stdout: envelope.reason, stderr: result.rawStderr });
  if (protocolError !== undefined) return hasCriticalSignal({ stderr: result.rawStderr });
  return hasCriticalSignal({ stdout: result.rawStdout, stderr: result.rawStderr });
};

const escalationOptions = (request: HookRunRequest): Omit<FailureOutcomeOptions, 'event' | 'rawReason' | 'stdout' | 'stderr'> => ({
  scriptPath: request.entry.path,
  ...(request.sessionID !== undefined && { sessionID: request.sessionID }),
  tracker: request.dependencies.failureTracker,
  retryConfig: request.dependencies.retryConfig,
});

const isToolExecuteEvent = (event: EventName): boolean => event === HookEventName.ToolExecuteBefore || event === HookEventName.ToolExecuteAfter;

// D4: the mutation gate peeks the plugin-owned counter (getCount + 1) without
// committing, so clean-run and chat.message resets stay authoritative.
const canApplyMutation = (options: { request: HookRunRequest; state: OutcomeState }): boolean => {
  const { request, state } = options;
  if (state.envelope === undefined) return false;
  if (state.isOk) return true;
  if (state.isCritical) return false;
  const context = buildOwflowAttemptContext({ ...escalationOptions(request), event: request.event });
  return context !== undefined && context.attempt < context.maxAttempts;
};

const mutationFailedState = (options: { state: OutcomeState; error: unknown }): OutcomeState => {
  const detail = options.error instanceof Error ? options.error.message : String(options.error);
  const { state } = options;
  return state.isOk
    ? { ...state, isOk: false, isCritical: false, reason: `${PROTOCOL_ERROR_PREFIX}${detail}`, protocolError: detail }
    : { ...state, reason: `${state.reason ?? HOOK_FAILED_REASON}; ${PROTOCOL_ERROR_PREFIX}${detail}`, protocolError: detail };
};

// Mutations apply before terminal recording so status entries and JSONL logs
// carry the final agent-facing reason; a rejected patch demotes the run to a
// protocol failure under the same soft-retry policy.
const applyRunMutation = (options: { request: HookRunRequest; state: OutcomeState }): OutcomeState => {
  const { request, state } = options;
  const { envelope } = state;
  if (envelope === undefined || !canApplyMutation(options)) return state;
  const notice = buildMutationNotice(request.hookName, envelope.hint);
  try {
    applyHookMutation({ event: request.event, output: request.output, patch: envelope.mutate, notice });
    return { ...state, notice };
  } catch (error) {
    return mutationFailedState({ state, error });
  }
};

const buildOutcomeState = (options: RunOutcomeOptions): OutcomeState => {
  const { request, result } = options;
  const parse = parseMutation(request.event, result.rawStdout);
  const isOk = result.isOk && parse.protocolError === undefined;
  const isMutationInvolved = parse.envelope !== undefined || parse.protocolError !== undefined;
  const state: OutcomeState = {
    isOk,
    reason: resolveEffectiveReason({ result, parse }),
    isCritical: !isOk && isMutationInvolved && hasCriticalSource({ result, envelope: parse.envelope, protocolError: parse.protocolError }),
    ...(parse.envelope !== undefined && { envelope: parse.envelope }),
    ...(parse.protocolError !== undefined && { protocolError: parse.protocolError }),
  };
  return applyRunMutation({ request, state });
};

interface ClassifyOptions extends RunOutcomeOptions {
  readonly state: OutcomeState;
}

// Plain failures keep the byte-identical Slice 4 escalation path; only
// mutation-involved runs take the protocol-aware classification.
const classifyFailure = (options: ClassifyOptions): RunOutcome => {
  const { request, state } = options;
  if (state.envelope === undefined && state.protocolError === undefined) {
    return legacyFailureOutcome(options);
  }
  if (!isToolExecuteEvent(request.event)) {
    const error = buildProcessFailureError({ scriptPath: request.entry.path, reason: state.reason, event: request.event });
    return { isOk: false, action: 'abort', reason: state.reason, error };
  }
  return toolMutationFailure(options);
};

const legacyFailureOutcome = (options: ClassifyOptions): RunOutcome => {
  const { request, result } = options;
  const legacy = resolveFailureOutcome({
    ...escalationOptions(request),
    event: request.event,
    rawReason: result.reason,
    stdout: result.rawStdout,
    stderr: result.rawStderr,
  });
  return legacy.action === 'continue'
    ? { isOk: false, action: 'continue', reason: legacy.reason, error: legacy.error }
    : { isOk: false, action: legacy.action, reason: legacy.reason, error: legacy.error };
};

const trackerEntry = (request: HookRunRequest): FailureTrackerEntry => ({
  event: request.event,
  checkKey: request.entry.path,
  ...(request.sessionID !== undefined && { sessionID: request.sessionID }),
});

const toolMutationFailure = (options: ClassifyOptions): RunOutcome => {
  const { request, state } = options;
  const { failureTracker, retryConfig } = request.dependencies;
  const attempt = failureTracker.recordFailure(
    trackerEntry(request),
    resolveFailureHint({ scriptPath: request.entry.path, reason: state.reason, event: request.event }),
  );
  const maxAttempts = resolveMaxAttempts(retryConfig, request.event);
  if (state.isCritical || attempt >= maxAttempts) {
    const error = buildProcessFailureError({
      scriptPath: request.entry.path,
      reason: state.reason,
      event: request.event,
      attempt,
      maxAttempts,
      isCritical: state.isCritical,
    });
    return { isOk: false, action: 'abort', reason: error.message, error };
  }
  return softMutationFailure({ request, state, attempt, maxAttempts });
};

interface SoftMutationOptions {
  readonly request: HookRunRequest;
  readonly state: OutcomeState;
  readonly attempt: number;
  readonly maxAttempts: number;
}

const softMutationFailure = ({ request, state, attempt, maxAttempts }: SoftMutationOptions): RunOutcome => {
  if (request.event === HookEventName.ToolExecuteAfter) {
    const block = `[Post-Tool Check Failed (attempt ${attempt}/${maxAttempts})]:\n${state.reason || 'Check failed'}\nHint: ${POST_TOOL_CHECK_HINT}`;
    const reason = state.notice === undefined ? block : `${block}\n\n${state.notice}`;
    return { isOk: false, action: 'continue', reason, error: new Error(block) };
  }
  const error = buildProcessFailureError({ scriptPath: request.entry.path, reason: state.reason, event: request.event, attempt, maxAttempts });
  if (state.notice !== undefined) error.message = `${error.message} ${state.notice}`;
  return { isOk: false, action: 'throw', reason: error.message, error };
};

// Resolves a run's outcome before terminal recording: parses the stdout
// envelope for mutable events, applies the mutation when the retry budget
// allows it, and classifies into ok / soft failure / hard failure / protocol
// error with the final agent-facing reason.
export const resolveRunOutcome = (options: RunOutcomeOptions): RunOutcome => {
  const { request } = options;
  const state = buildOutcomeState(options);
  if (state.isOk) {
    recordSuccessfulToolRun({ ...escalationOptions(request), event: request.event });
    return { isOk: true, ...(state.notice !== undefined && { reason: state.notice }) };
  }
  return classifyFailure({ ...options, state });
};
