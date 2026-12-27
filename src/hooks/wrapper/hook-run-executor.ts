import { HookEventName } from '../../types/hook-types.js';
import { buildCircuitBreakerError, buildInterpreterUnavailableError, buildSpawnError } from '../runtime/failure-policy.js';
import { HookSpawnError, type HookProcessResult } from '../runtime/process-executor.js';
import { appendOutputText } from './tool-failure-escalation.js';
import { HookRunOperations, type HookRunRequest } from './run-operations.js';
import { bridgePostToolHint } from './tool-output-bridge.js';
import { resolveRunOutcome, type RunOutcome } from './run-outcome.js';

export type { HookRunDependencies, HookRunRequest } from './run-operations.js';

// Guard totality: any throw inside the check-and-record fails toward running the hook.
const isDisabledHook = (ops: HookRunOperations): boolean => {
  try {
    if (!ops.checkDisabled()) return false;
    ops.recordDisabled();
    return true;
  } catch {
    return false;
  }
};

const ensureCircuitClosed = (request: HookRunRequest, ops: HookRunOperations): void => {
  const checkResult = ops.checkCircuit();
  if (!checkResult.tripped) return;

  const reason = checkResult.reason ?? `Circuit breaker active for ${request.entry.path}`;
  ops.recordFailure(reason, request.startedAt);
  throw buildCircuitBreakerError(request.entry.path, reason);
};

const isInterpreterAvailable = (request: HookRunRequest): boolean =>
  request.entry.interpreter.available && Boolean(request.entry.interpreter.resolved);

const rejectUnavailableInterpreter = async (request: HookRunRequest, ops: HookRunOperations): Promise<never> => {
  const { interpreter } = request.entry;
  const label = interpreter.resolved ?? interpreter.expected;
  ops.recordFailure(`${label} is not available`, request.startedAt);
  await ops.abortSession();
  throw buildInterpreterUnavailableError(request.entry.path, label);
};

interface SpawnFailureOptions {
  readonly request: HookRunRequest;
  readonly ops: HookRunOperations;
  readonly spawnError: HookSpawnError;
}

const rethrowSpawnError = async (options: SpawnFailureOptions): Promise<never> => {
  const { request, ops, spawnError } = options;
  const finishedAt = Date.now();
  const spawnErrorMessage = spawnError.originalError instanceof Error ? spawnError.originalError.message : String(spawnError.originalError);
  const reason = `failed to spawn ${request.entry.path}: ${spawnErrorMessage}`;
  ops.recordFailure(reason, finishedAt);
  await ops.abortSession();
  throw buildSpawnError({ scriptPath: request.entry.path, spawnErrorMessage, event: request.event });
};

const spawnHookProcess = async (request: HookRunRequest, ops: HookRunOperations): Promise<HookProcessResult> => {
  ops.recordPending();
  try {
    return await ops.spawn();
  } catch (spawnError) {
    if (!(spawnError instanceof HookSpawnError)) throw spawnError;
    return rethrowSpawnError({ request, ops, spawnError });
  }
};

interface SilentCheckOptions {
  readonly result: HookProcessResult;
  readonly outcome: RunOutcome;
}

const isSilentEventSuccess = (request: HookRunRequest, options: SilentCheckOptions): boolean =>
  options.outcome.isOk &&
  request.event === HookEventName.Event &&
  options.result.rawStdout.trim().length === 0 &&
  options.result.rawStderr.trim().length === 0;

interface SuccessOutputOptions {
  readonly request: HookRunRequest;
  readonly result: HookProcessResult;
  readonly outcome: Extract<RunOutcome, { isOk: true }>;
}

// A mutation notice replaces the plain post-tool hint: the envelope already
// patched the output, so only the tag reaches agent context.
const applySuccessOutput = ({ request, result, outcome }: SuccessOutputOptions): void => {
  if (outcome.reason !== undefined && request.event === HookEventName.ToolExecuteAfter) {
    appendOutputText(request.output, outcome.reason);
    return;
  }
  bridgePostToolHint({ event: request.event, output: request.output, stdout: result.rawStdout });
};

interface ConcludeFailureOptions {
  readonly request: HookRunRequest;
  readonly ops: HookRunOperations;
  readonly outcome: Extract<RunOutcome, { isOk: false }>;
}

// The outcome (and its agent-facing reason) resolves before terminal recording
// so status entries and JSONL logs carry the final reason the agent faces.
const concludeFailedRun = async ({ request, ops, outcome }: ConcludeFailureOptions): Promise<void> => {
  if (outcome.action === 'continue') {
    appendOutputText(request.output, outcome.reason);
    return;
  }
  if (outcome.action === 'abort') {
    await ops.abortSession();
  }
  throw outcome.error;
};

export const executeHookRun = async (request: HookRunRequest): Promise<void> => {
  const ops = new HookRunOperations(request);
  if (isDisabledHook(ops)) return;
  ensureCircuitClosed(request, ops);
  if (!isInterpreterAvailable(request)) await rejectUnavailableInterpreter(request, ops);

  const previousStatus = ops.previousStatus();
  const result = await spawnHookProcess(request, ops);
  const outcome = resolveRunOutcome({ request, result });
  ops.recordCircuitOutcome(result, outcome.isOk);

  if (isSilentEventSuccess(request, { result, outcome })) {
    ops.restoreStatus(previousStatus);
    return;
  }

  ops.recordTerminalStatus(result, outcome.reason);
  ops.appendTerminalLog(result, outcome.reason);

  if (outcome.isOk) {
    applySuccessOutput({ request, result, outcome });
    return;
  }
  await concludeFailedRun({ request, ops, outcome });
};
