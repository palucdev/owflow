import { HookEventName, isHostEventName, type EventName } from '../../types/hook-types.js';
import { CRITICAL_SIGNAL_MARKER } from './critical-signal.js';

export { HookFailureTracker, type FailureTrackerEntry, type HookFailureTrackerOptions } from './hook-failure-tracker.js';

export const ABORT_COOLDOWN_MS = 2000;
export const MAX_HOOK_FAILURES = 3;

const MAX_SUMMARY_CHARS = 200;
const TRUNCATED_PREFIX_CHARS = 197;

export const canAbortSessionForEvent = (event: EventName): boolean => !isHostEventName(event) && event !== HookEventName.Event;

export interface AbortSessionOptions {
  readonly event: EventName;
  readonly scriptPath: string;
  readonly sessionID?: string;
}

export class SessionAbortController {
  private readonly abortingSessions = new Map<string, number>();

  constructor(private readonly endSession?: (sessionID: string) => Promise<void> | void) {}

  clearSession(sessionID: string): void {
    this.abortingSessions.delete(sessionID);
  }

  async abortSession(options: AbortSessionOptions): Promise<void> {
    const { event, sessionID, scriptPath } = options;
    if (!sessionID || !this.endSession || !canAbortSessionForEvent(event)) {
      return;
    }
    const now = Date.now();
    const lastAbort = this.abortingSessions.get(sessionID);
    if (lastAbort !== undefined && now - lastAbort < ABORT_COOLDOWN_MS) {
      return;
    }
    this.abortingSessions.set(sessionID, now);
    try {
      await this.endSession(sessionID);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[owflow] hooks: failed to end session ${sessionID} after ${scriptPath} failed: ${message}`);
    }
  }

  dispose(): void {
    this.abortingSessions.clear();
  }
}

export const buildCircuitBreakerError = (scriptPath: string, reason: string): Error =>
  new Error(`Blocked: ${reason}. Hint: fix ${scriptPath} or wait for cooldown.`);

export const buildInterpreterUnavailableError = (scriptPath: string, label: string): Error =>
  new Error(
    `Blocked: hook ${scriptPath} cannot run: the ${label} interpreter is not available. ` +
      `Hint: install ${label} and restart OpenCode, or remove the script to stop failing closed.`,
  );

export interface SpawnErrorOptions {
  readonly event: EventName;
  readonly scriptPath: string;
  readonly spawnErrorMessage: string;
}

export const buildSpawnError = (options: SpawnErrorOptions): Error => {
  const { scriptPath, spawnErrorMessage, event } = options;
  const failPosture = canAbortSessionForEvent(event) ? 'failure ends the current session; fail closed' : 'failure recorded; fail closed';
  return new Error(
    `Blocked: failed to spawn hook ${scriptPath}: ${spawnErrorMessage}. Hint: fix the failing script ${scriptPath} (${failPosture}), or remove it and restart OpenCode to proceed.`,
  );
};

export interface ProcessFailureErrorOptions {
  readonly scriptPath: string;
  readonly reason: string | undefined;
  readonly event: EventName;
  readonly attempt?: number;
  readonly isCritical?: boolean;
  readonly maxAttempts?: number;
}

const JSON_REASON_PREFIX = '{';
const HINT_MARKER = 'Hint:';
const BLOCKED_MARKER = 'Blocked:';
const ATTEMPT_SUFFIX_OPEN = '(attempt ';
const FAILED_SUFFIX = ' failed';
const DIGIT_CHARACTERS = new Set('0123456789');

const extractSummary = (reason: string | undefined, defaultSummary: string): string => {
  if (!reason) {
    return defaultSummary;
  }
  const firstLine = reason
    .split('\n')
    .find((logLine) => logLine.trim().length > 0)
    ?.trim();

  if (!firstLine) {
    return defaultSummary;
  }

  if (firstLine.length > MAX_SUMMARY_CHARS) {
    return `${firstLine.slice(0, TRUNCATED_PREFIX_CHARS)}...`;
  }

  return firstLine;
};

const buildDefaultHint = (scriptPath: string, event: EventName): string => {
  const failPosture = canAbortSessionForEvent(event) ? 'failure ends the current session; fail closed' : 'failure recorded; fail closed';
  return `fix the failing script ${scriptPath} (${failPosture}), or remove it and restart OpenCode to proceed.`;
};

const buildLegacyProcessFailureError = (options: ProcessFailureErrorOptions): Error => {
  const { scriptPath, reason, event } = options;
  const summary = extractSummary(reason, reason || `hook ${scriptPath} failed`);
  const body = summary.startsWith('Blocked:') ? summary : `Blocked: ${summary}`;
  const punctuation = body.endsWith('.') ? '' : '.';
  return new Error(`${body}${punctuation} Hint: ${buildDefaultHint(scriptPath, event)}`);
};

const isNonNullObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readReasonField = (parsed: unknown): unknown => (isNonNullObject(parsed) ? parsed.reason : undefined);

const extractJsonReason = (reason: string): string | undefined => {
  const trimmed = reason.trim();
  if (!trimmed.startsWith(JSON_REASON_PREFIX)) {
    return undefined;
  }
  try {
    const reasonField = readReasonField(JSON.parse(trimmed));
    return typeof reasonField === 'string' ? reasonField : undefined;
  } catch {
    return undefined;
  }
};

const stripBlockedPrefix = (summary: string): string => {
  let cleaned = summary;
  while (cleaned.startsWith(BLOCKED_MARKER)) {
    cleaned = cleaned.slice(BLOCKED_MARKER.length).trimStart();
  }
  return cleaned;
};

const stripTrailingDots = (text: string): string => {
  let end = text.length;
  while (end > 0 && text.at(end - 1) === '.') {
    end -= 1;
  }
  return text.slice(0, end);
};

const isDigitRun = (text: string): boolean => text.length > 0 && [...text].every((character) => DIGIT_CHARACTERS.has(character));

const isStaleAttemptTail = (tail: string): boolean => {
  const slashIndex = tail.indexOf('/');
  return slashIndex !== -1 && tail.endsWith(')') && isDigitRun(tail.slice(0, slashIndex)) && isDigitRun(tail.slice(slashIndex + 1, -1));
};

const stripStaleAttemptSuffix = (mainReason: string): string => {
  const openIndex = mainReason.lastIndexOf(ATTEMPT_SUFFIX_OPEN);
  if (openIndex === -1) {
    return mainReason;
  }
  const tail = mainReason.slice(openIndex + ATTEMPT_SUFFIX_OPEN.length);
  return isStaleAttemptTail(tail) ? mainReason.slice(0, openIndex).trimEnd() : mainReason;
};

const stripTrailingFailed = (mainReason: string): string =>
  mainReason.endsWith(FAILED_SUFFIX) ? mainReason.slice(0, -FAILED_SUFFIX.length).trimEnd() : mainReason;

interface ReasonParts {
  readonly mainReason: string;
  readonly hint: string;
  readonly hasCustomHint: boolean;
}

const splitReasonHint = (cleanSummary: string): ReasonParts => {
  const hintIndex = cleanSummary.indexOf(HINT_MARKER);
  if (hintIndex === -1) {
    return { mainReason: cleanSummary, hint: '', hasCustomHint: false };
  }
  return {
    mainReason: stripTrailingDots(cleanSummary.slice(0, hintIndex).trim()),
    hint: cleanSummary.slice(hintIndex + HINT_MARKER.length).trim(),
    hasCustomHint: true,
  };
};

interface CriticalFailureFormatOptions {
  readonly mainReason: string;
  readonly messageAttempt: number;
  readonly hint: string;
}

const formatCriticalFailure = (options: CriticalFailureFormatOptions): Error => {
  const { mainReason, messageAttempt, hint } = options;
  const attemptNoun = messageAttempt === 1 ? 'time' : 'times';
  const criticalReason = mainReason.startsWith(CRITICAL_SIGNAL_MARKER)
    ? mainReason
    : `${CRITICAL_SIGNAL_MARKER} ${stripTrailingFailed(mainReason)} failed ${messageAttempt} ${attemptNoun}. Halting conversation.`;
  const normalized = criticalReason.endsWith('.') ? criticalReason : `${criticalReason}.`;
  return new Error(`Blocked: ${normalized} Hint: ${hint}`);
};

interface AttemptAwareFailureParts {
  readonly mainReason: string;
  readonly hint: string;
  readonly budget: number;
  readonly effectiveAttempt: number;
}

const resolveAttemptAwareParts = (options: ProcessFailureErrorOptions): AttemptAwareFailureParts => {
  const { scriptPath, reason, event, attempt, maxAttempts } = options;
  const rawReason = reason === undefined ? undefined : (extractJsonReason(reason) ?? reason);
  const summary = extractSummary(rawReason, rawReason || `hook ${scriptPath} failed`);
  const parts = splitReasonHint(stripBlockedPrefix(summary));
  const budget = maxAttempts ?? MAX_HOOK_FAILURES;
  return {
    mainReason: stripStaleAttemptSuffix(parts.mainReason),
    hint: parts.hasCustomHint ? parts.hint : buildDefaultHint(scriptPath, event),
    budget,
    effectiveAttempt: attempt ?? budget,
  };
};

const formatAttemptAwareFailure = (options: ProcessFailureErrorOptions): Error => {
  const { mainReason, hint, budget, effectiveAttempt } = resolveAttemptAwareParts(options);
  if (options.isCritical !== true && effectiveAttempt < budget) {
    return new Error(`Blocked: ${mainReason} (attempt ${effectiveAttempt}/${budget}). Hint: ${hint}`);
  }
  const messageAttempt = options.isCritical === true ? budget : effectiveAttempt;
  return formatCriticalFailure({ mainReason, messageAttempt, hint });
};

const hasAttemptContext = (options: ProcessFailureErrorOptions): boolean => options.attempt !== undefined || options.isCritical === true;

// The hint attempt-aware formatting embeds: the failure tracker stores it as the
// session's last agent-facing hint and re-injects it into later hook payloads.
export const resolveFailureHint = (options: ProcessFailureErrorOptions): string => resolveAttemptAwareParts(options).hint;

export const buildProcessFailureError = (options: ProcessFailureErrorOptions): Error =>
  hasAttemptContext(options) ? formatAttemptAwareFailure(options) : buildLegacyProcessFailureError(options);
