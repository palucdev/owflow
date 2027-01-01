import { describe, expect, test } from 'bun:test';
import { EMPTY_HOOK_RETRY_CONFIG } from '../../../hooks/hooks-config.js';
import { HookFailureTracker, resolveFailureHint } from '../../../hooks/runtime/failure-policy.js';
import { HookEventName, type HookRetryConfig } from '../../../types/hook-types.js';
import {
  appendOutputText,
  bridgePostToolHint,
  buildOwflowAttemptContext,
  POST_TOOL_HINT_LABEL,
  recordSuccessfulToolRun,
  resolveFailureOutcome,
  type FailureOutcomeOptions,
} from '../../../hooks/wrapper/tool-failure-escalation.js';

const SCRIPT_PATH = '/ws/.owflow/hooks/tool-execute-after.sh';
const SESSION_ID = 'ses_escalation';
const EXPECTED_DEFAULT_ATTEMPTS = 3;
const POST_TOOL_CHECK_HINT = 'Fix the reported issues to keep code quality standards.';

const trackerEntry = { event: HookEventName.ToolExecuteAfter, checkKey: SCRIPT_PATH, sessionID: SESSION_ID };

const makeOptions = (
  overrides: Partial<FailureOutcomeOptions> = {},
  tracker: HookFailureTracker = new HookFailureTracker(),
): FailureOutcomeOptions => ({
  event: HookEventName.ToolExecuteAfter,
  scriptPath: SCRIPT_PATH,
  sessionID: SESSION_ID,
  tracker,
  retryConfig: EMPTY_HOOK_RETRY_CONFIG,
  rawReason: 'Parsing error',
  stdout: '',
  stderr: 'Parsing error',
  ...overrides,
});

const resolveWith = (overrides: Partial<FailureOutcomeOptions> = {}, tracker?: HookFailureTracker) =>
  resolveFailureOutcome(makeOptions(overrides, tracker));

describe('tool-failure-escalation (soft tool.execute.after failures)', () => {
  test('attempt 1 continues the run with the bridged failure block and commits the counter', () => {
    const tracker = new HookFailureTracker();
    const outcome = resolveWith(undefined, tracker);

    expect(outcome.action).toBe('continue');
    expect(outcome.reason).toBe(`[Post-Tool Check Failed (attempt 1/${EXPECTED_DEFAULT_ATTEMPTS})]:\nParsing error\nHint: ${POST_TOOL_CHECK_HINT}`);
    expect(tracker.getCount(trackerEntry)).toBe(1);
  });

  test('attempt 2 keeps the session alive and counts up', () => {
    const tracker = new HookFailureTracker();
    const options = makeOptions({}, tracker);

    resolveFailureOutcome(options);
    const outcome = resolveFailureOutcome(options);

    expect(outcome.action).toBe('continue');
    expect(outcome.reason).toContain(`[Post-Tool Check Failed (attempt 2/${EXPECTED_DEFAULT_ATTEMPTS})]:`);
    expect(tracker.getCount(trackerEntry)).toBe(EXPECTED_DEFAULT_ATTEMPTS - 1);
  });

  test('attempt 3 escalates to an abort with the critical halting error', () => {
    const tracker = new HookFailureTracker();
    const options = makeOptions({}, tracker);

    resolveFailureOutcome(options);
    resolveFailureOutcome(options);
    const outcome = resolveFailureOutcome(options);

    expect(outcome.action).toBe('abort');
    expect(outcome.error.message).toContain('Blocked: CRITICAL: Parsing error failed 3 times. Halting conversation.');
    expect(outcome.reason).toBe(outcome.error.message);
    expect(tracker.getCount(trackerEntry)).toBe(EXPECTED_DEFAULT_ATTEMPTS);
  });

  test('a missing reason falls back to the generic check body', () => {
    const outcome = resolveWith({ rawReason: undefined, stderr: '' });
    expect(outcome.reason).toBe(`[Post-Tool Check Failed (attempt 1/${EXPECTED_DEFAULT_ATTEMPTS})]:\nCheck failed\nHint: ${POST_TOOL_CHECK_HINT}`);
  });
});

describe('tool-failure-escalation (soft tool.execute.before failures)', () => {
  test('attempt 1 throws a Blocked error with the attempt label and the custom hint', () => {
    const tracker = new HookFailureTracker();
    const outcome = resolveWith(
      {
        event: HookEventName.ToolExecuteBefore,
        rawReason: 'Safety check failed. Hint: Inspect the command first',
        stderr: 'Safety check failed. Hint: Inspect the command first',
      },
      tracker,
    );

    expect(outcome.action).toBe('throw');
    expect(outcome.error.message).toBe('Blocked: Safety check failed (attempt 1/3). Hint: Inspect the command first');
    expect(tracker.getCount({ event: HookEventName.ToolExecuteBefore, checkKey: SCRIPT_PATH, sessionID: SESSION_ID })).toBe(1);
  });

  test('the final attempt aborts the session with the critical error', () => {
    const tracker = new HookFailureTracker();
    const options = makeOptions({ event: HookEventName.ToolExecuteBefore, rawReason: 'Safety check failed', stderr: 'Safety check failed' }, tracker);

    resolveFailureOutcome(options);
    resolveFailureOutcome(options);
    const outcome = resolveFailureOutcome(options);

    expect(outcome.action).toBe('abort');
    expect(outcome.error.message).toContain('Blocked: CRITICAL: Safety check failed 3 times. Halting conversation.');
    expect(tracker.getCount({ event: HookEventName.ToolExecuteBefore, checkKey: SCRIPT_PATH, sessionID: SESSION_ID })).toBe(
      EXPECTED_DEFAULT_ATTEMPTS,
    );
  });
});

describe('tool-failure-escalation (CRITICAL hard stops)', () => {
  test('a CRITICAL: stderr signal aborts on attempt 1 preserving the marker', () => {
    const tracker = new HookFailureTracker();
    const criticalReason = 'CRITICAL: File foo.ts failed linting 3 times. Halting conversation.';
    const outcome = resolveWith({ rawReason: criticalReason, stderr: criticalReason }, tracker);

    expect(outcome.action).toBe('abort');
    expect(outcome.error.message).toContain('Blocked: CRITICAL: File foo.ts failed linting 3 times. Halting conversation.');
    expect(tracker.getCount(trackerEntry)).toBe(1);
  });

  test('a CRITICAL: signal present only in stdout still hard-stops on attempt 1', () => {
    const outcome = resolveWith({ stdout: 'CRITICAL: stop now', stderr: 'Parsing error', rawReason: 'Parsing error' });

    expect(outcome.action).toBe('abort');
    expect(outcome.error.message).toContain('CRITICAL: Parsing error failed 3 times. Halting conversation.');
  });
});

describe('tool-failure-escalation (non-tool gates stay fail-closed)', () => {
  test('a shell.env failure aborts with the legacy error and never touches the tracker', () => {
    const tracker = new HookFailureTracker();
    const outcome = resolveWith({ event: HookEventName.ShellEnv, rawReason: 'env gate failed', stderr: 'env gate failed' }, tracker);

    expect(outcome.action).toBe('abort');
    expect(outcome.error.message).toContain('Blocked: env gate failed. Hint: fix the failing script');
    expect(outcome.reason).toBe('env gate failed');
    expect(tracker.getCount({ event: HookEventName.ShellEnv, checkKey: SCRIPT_PATH, sessionID: SESSION_ID })).toBe(0);
  });
});

describe('tool-failure-escalation (configured retry budget)', () => {
  test('retries 0 hard-fails the first attempt', () => {
    const outcome = resolveWith({ retryConfig: { retries: { 'tool.execute.after': 0 } } });

    expect(outcome.action).toBe('abort');
    expect(outcome.error.message).toContain('CRITICAL: Parsing error failed 1 time. Halting conversation.');
  });

  test('retries 1 grants exactly one soft failure before the hard stop', () => {
    const tracker = new HookFailureTracker();
    const retryConfig: HookRetryConfig = { retries: { 'tool.execute.after': 1 } };

    const first = resolveWith({ retryConfig }, tracker);
    expect(first.action).toBe('continue');
    expect(first.reason).toContain('(attempt 1/2)');

    const second = resolveWith({ retryConfig }, tracker);
    expect(second.action).toBe('abort');
    expect(second.error.message).toContain('CRITICAL: Parsing error failed 2 times. Halting conversation.');
  });
});

describe('tool-failure-escalation (counter resets)', () => {
  test('a successful tool run resets the counter so the next failure is attempt 1', () => {
    const tracker = new HookFailureTracker();
    const options = makeOptions({}, tracker);

    resolveFailureOutcome(options);
    resolveFailureOutcome(options);
    recordSuccessfulToolRun({ event: options.event, scriptPath: options.scriptPath, sessionID: SESSION_ID, tracker });

    const outcome = resolveFailureOutcome(options);
    expect(outcome.reason).toContain('(attempt 1/3)');
    expect(tracker.getCount(trackerEntry)).toBe(1);
  });

  test('a failure without a custom hint stores the default script hint as the last hint', () => {
    const tracker = new HookFailureTracker();
    resolveWith(undefined, tracker);
    expect(tracker.getLastHint(trackerEntry)).toContain('fix the failing script');
  });
});

const buildPayloadContext = (options: {
  readonly event: HookEventName;
  readonly tracker: HookFailureTracker;
  readonly retryConfig?: HookRetryConfig;
}) =>
  buildOwflowAttemptContext({
    event: options.event,
    scriptPath: SCRIPT_PATH,
    sessionID: SESSION_ID,
    tracker: options.tracker,
    retryConfig: options.retryConfig ?? EMPTY_HOOK_RETRY_CONFIG,
  });

describe('tool-failure-escalation (owflow payload context)', () => {
  test('non-tool events never receive an owflow block', () => {
    expect(buildPayloadContext({ event: HookEventName.ChatMessage, tracker: new HookFailureTracker() })).toBeUndefined();
  });

  test('the first attempt carries attempt 1 and the default budget without a lastHint', () => {
    expect(buildPayloadContext({ event: HookEventName.ToolExecuteBefore, tracker: new HookFailureTracker() })).toEqual({
      attempt: 1,
      maxAttempts: 3,
    });
  });

  test('after a hinted failure the next payload carries the raised attempt and the stored last hint', () => {
    const tracker = new HookFailureTracker();
    resolveWith(
      {
        rawReason: 'Lint failed. Hint: Remove unused imports before re-running.',
        stderr: 'Lint failed. Hint: Remove unused imports before re-running.',
      },
      tracker,
    );
    expect(buildPayloadContext({ event: HookEventName.ToolExecuteAfter, tracker })).toEqual({
      attempt: 2,
      maxAttempts: 3,
      lastHint: 'Remove unused imports before re-running.',
    });
  });

  test('a custom retry budget is reflected in the payload maxAttempts', () => {
    expect(
      buildPayloadContext({
        event: HookEventName.ToolExecuteBefore,
        tracker: new HookFailureTracker(),
        retryConfig: { retries: { 'tool.execute.before': 1 } },
      }),
    ).toEqual({ attempt: 1, maxAttempts: 2 });
  });
});

describe('tool-failure-escalation (output text bridging)', () => {
  test('appends after existing output text with a blank line separator', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    appendOutputText(output, '[Post-Tool Hint]:\nESLint clean');
    expect(output.output).toBe('Tool executed\n\n[Post-Tool Hint]:\nESLint clean');
  });

  test('replaces missing or non-string output text in place', () => {
    const missing: Record<string, unknown> = {};
    appendOutputText(missing, 'notice');
    expect(missing.output).toBe('notice');

    const nonString: Record<string, unknown> = { output: 42 };
    appendOutputText(nonString, 'notice');
    expect(nonString.output).toBe('notice');
  });

  test('tolerates a missing output object without throwing', () => {
    expect(() => appendOutputText(undefined, 'notice')).not.toThrow();
  });
});

describe('tool-failure-escalation (post-tool hint bridging)', () => {
  test('bridges trimmed stdout after the existing tool output with the hint label', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: 'Consider running tests.\n' });
    expect(output.output).toBe(`Tool executed\n\n${POST_TOOL_HINT_LABEL}\nConsider running tests.`);
  });

  test('empty or whitespace-only stdout is a no-op', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: '' });
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: '  \n\t ' });
    expect(output.output).toBe('Tool executed');
  });

  test('events other than tool.execute.after never bridge', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    bridgePostToolHint({ event: HookEventName.ToolExecuteBefore, output, stdout: 'Consider running tests.' });
    bridgePostToolHint({ event: HookEventName.ChatMessage, output, stdout: 'Consider running tests.' });
    expect(output.output).toBe('Tool executed');
  });
});

describe('resolveFailureHint (attempt-aware hint extraction)', () => {
  test('extracts the custom hint a hook embedded in its reason', () => {
    expect(resolveFailureHint({ event: HookEventName.ToolExecuteBefore, scriptPath: SCRIPT_PATH, reason: 'Lint failed. Hint: Fix imports' })).toBe(
      'Fix imports',
    );
  });

  test('falls back to the default script hint when the hook emitted none', () => {
    expect(resolveFailureHint({ event: HookEventName.ToolExecuteBefore, scriptPath: SCRIPT_PATH, reason: 'exit 1' })).toContain(
      'fix the failing script',
    );
  });
});
