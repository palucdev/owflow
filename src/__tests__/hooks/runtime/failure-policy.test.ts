import { describe, expect, test } from 'bun:test';
import { hasCriticalSignal } from '../../../hooks/runtime/critical-signal.js';
import {
  SessionAbortController,
  buildCircuitBreakerError,
  buildInterpreterUnavailableError,
  buildProcessFailureError,
  buildSpawnError,
  canAbortSessionForEvent,
} from '../../../hooks/runtime/failure-policy.js';
import { HookEventName, HostEventName } from '../../../types/hook-types.js';

const LONG_LINE_LENGTH = 300;
const TRUNCATED_PREFIX_LENGTH = 197;

const buildBudgetedFailure = (options: Readonly<{ attempt: number; maxAttempts: number; isCritical?: boolean; reason?: string }>): Error =>
  buildProcessFailureError({
    event: HookEventName.ToolExecuteBefore,
    scriptPath: '/path/hook.sh',
    reason: 'Lint failed. Hint: Fix errors',
    ...options,
  });

describe('failure-policy (session abort gating)', () => {
  test('should only allow session abort for active lifecycle gate events, not reactive host events or catch-all event', () => {
    expect(canAbortSessionForEvent(HookEventName.ToolExecuteBefore)).toBe(true);
    expect(canAbortSessionForEvent(HookEventName.ChatMessage)).toBe(true);
    expect(canAbortSessionForEvent(HookEventName.CommandExecuteBefore)).toBe(true);
    expect(canAbortSessionForEvent(HookEventName.Config)).toBe(true);

    expect(canAbortSessionForEvent(HostEventName.SessionIdle)).toBe(false);
    expect(canAbortSessionForEvent(HostEventName.SessionStatus)).toBe(false);
    expect(canAbortSessionForEvent(HostEventName.SessionError)).toBe(false);
    expect(canAbortSessionForEvent(HostEventName.FileEdited)).toBe(false);
    expect(canAbortSessionForEvent(HookEventName.Event)).toBe(false);
  });
});

describe('failure-policy (session abort controller)', () => {
  test('SessionAbortController manages cooldown, session clearing, and disposal', async () => {
    const aborted: string[] = [];
    const controller = new SessionAbortController((sessionID) => {
      aborted.push(sessionID);
    });

    await controller.abortSession({ event: HookEventName.ToolExecuteBefore, sessionID: 'ses_abc', scriptPath: '/path/to/script.sh' });
    expect(aborted).toEqual(['ses_abc']);

    // Within cooldown, second abort is suppressed
    await controller.abortSession({ event: HookEventName.ToolExecuteBefore, sessionID: 'ses_abc', scriptPath: '/path/to/script.sh' });
    expect(aborted).toEqual(['ses_abc']);

    // Clearing session cooldown allows another abort
    controller.clearSession('ses_abc');
    await controller.abortSession({ event: HookEventName.ToolExecuteBefore, sessionID: 'ses_abc', scriptPath: '/path/to/script.sh' });
    expect(aborted).toEqual(['ses_abc', 'ses_abc']);

    controller.dispose();
  });

  test('SessionAbortController skips abort without sessionID, endSession, or for non-abortable events', async () => {
    const aborted: string[] = [];
    const controller = new SessionAbortController((sessionID) => {
      aborted.push(sessionID);
    });

    // No sessionID
    await controller.abortSession({ event: HookEventName.ToolExecuteBefore, scriptPath: '/a.sh' });
    // Non-abortable reactive event
    await controller.abortSession({ event: HostEventName.SessionIdle, sessionID: 'ses_x', scriptPath: '/a.sh' });
    expect(aborted).toEqual([]);

    // endSession throwing is swallowed with a warning
    const failing = new SessionAbortController(() => {
      throw new Error('abort exploded');
    });
    const warnSpy = console.warn;
    console.warn = () => {};
    try {
      await failing.abortSession({ event: HookEventName.ChatMessage, sessionID: 'ses_y', scriptPath: '/a.sh' });
    } finally {
      console.warn = warnSpy;
    }

    controller.dispose();
  });
});

describe('failure-policy (Blocked error builders)', () => {
  test('error builders generate expected Blocked error messages and hints', () => {
    const callbackError = buildCircuitBreakerError('/path/hook.sh', 'too many failures');
    expect(callbackError.message).toBe('Blocked: too many failures. Hint: fix /path/hook.sh or wait for cooldown.');

    const interpError = buildInterpreterUnavailableError('/path/hook.sh', 'pwsh');
    expect(interpError.message).toContain('the pwsh interpreter is not available');

    const spawnError = buildSpawnError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      spawnErrorMessage: 'permission denied',
    });
    expect(spawnError.message).toContain('failed to spawn hook /path/hook.sh: permission denied');
    expect(spawnError.message).toContain('failure ends the current session; fail closed');

    const procError = buildProcessFailureError({ event: HookEventName.ToolExecuteBefore, scriptPath: '/path/hook.sh', reason: 'exit 1' });
    expect(procError.message).toContain('Blocked: exit 1. Hint: fix the failing script');

    const nonAbortProcError = buildProcessFailureError({ event: HostEventName.SessionIdle, scriptPath: '/path/hook.sh', reason: 'exit 1' });
    expect(nonAbortProcError.message).toContain('failure recorded; fail closed');
  });

  test('buildProcessFailureError summarizes multiline reasons and truncates long first lines', () => {
    const multiline = buildProcessFailureError({
      event: HookEventName.ChatMessage,
      scriptPath: '/a.sh',
      reason: '\n\n  first line matters\nsecond line',
    });
    expect(multiline.message).toContain('Blocked: first line matters');

    const longLine = 'x'.repeat(LONG_LINE_LENGTH);
    const truncated = buildProcessFailureError({ event: HookEventName.ChatMessage, scriptPath: '/a.sh', reason: longLine });
    expect(truncated.message).toContain('x'.repeat(TRUNCATED_PREFIX_LENGTH) + '...');

    const missingReason = buildProcessFailureError({ event: HookEventName.ChatMessage, scriptPath: '/a.sh', reason: undefined });
    expect(missingReason.message).toContain('hook /a.sh failed');
  });
});

describe('failure-policy (attempt-aware soft failure formatting)', () => {
  test('formats the soft attempt message when attempt < 3 and preserves the custom hint', () => {
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: 'Lint failed. Hint: Fix syntax errors',
      attempt: 1,
    });
    expect(error.message).toBe('Blocked: Lint failed (attempt 1/3). Hint: Fix syntax errors');
  });

  test('parses JSON hook output and uses its reason string field', () => {
    const jsonPayload = JSON.stringify({
      decision: 'block',
      reason: 'Modifying config is forbidden. Hint: Contact admin',
    });
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: jsonPayload,
      attempt: 2,
    });
    expect(error.message).toBe('Blocked: Modifying config is forbidden (attempt 2/3). Hint: Contact admin');
  });

  test('falls back to the raw reason text for broken JSON or JSON without a string reason', () => {
    const broken = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: '{"reason":',
      attempt: 1,
    });
    expect(broken.message).toContain('Blocked: {"reason": (attempt 1/3).');

    const noReason = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: '{"decision":"block"}',
      attempt: 1,
    });
    expect(noReason.message).toContain('Blocked: {"decision":"block"} (attempt 1/3).');
  });
});

describe('failure-policy (attempt-aware critical failure formatting)', () => {
  test('formats the critical halting message when attempt >= 3', () => {
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: 'Lint failed. Hint: Fix syntax errors',
      attempt: 3,
    });
    expect(error.message).toBe('Blocked: CRITICAL: Lint failed 3 times. Halting conversation. Hint: Fix syntax errors');
  });

  test('preserves a pre-existing CRITICAL: prefix on attempt 3 instead of duplicating it', () => {
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: 'CRITICAL: Attempted to modify eslint.config.mjs 3 times. Stopping conversation. Hint: Ask the user.',
      attempt: 3,
    });
    expect(error.message).toBe('Blocked: CRITICAL: Attempted to modify eslint.config.mjs 3 times. Stopping conversation. Hint: Ask the user.');
  });

  test('isCritical formats the critical halting message regardless of the attempt number', () => {
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: 'Safety check failed. Hint: Ask the user.',
      attempt: 1,
      isCritical: true,
    });
    expect(error.message).toBe('Blocked: CRITICAL: Safety check failed 3 times. Halting conversation. Hint: Ask the user.');
  });
});

describe('failure-policy (attempt-aware reason normalization)', () => {
  test('keeps byte-identical legacy output when attempt is undefined', () => {
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: 'exit 1',
    });
    expect(error.message).toBe(
      'Blocked: exit 1. Hint: fix the failing script /path/hook.sh (failure ends the current session; fail closed), or remove it and restart OpenCode to proceed.',
    );
  });

  test('strips duplicate Blocked: prefixes and stale attempt suffixes from the incoming reason', () => {
    const error = buildProcessFailureError({
      event: HookEventName.ToolExecuteBefore,
      scriptPath: '/path/hook.sh',
      reason: 'Blocked: Blocked: Lint failed (attempt 1/3). Hint: Fix imports',
      attempt: 2,
    });
    expect(error.message).toBe('Blocked: Lint failed (attempt 2/3). Hint: Fix imports');
  });

  test('falls back to the default script hint and honors the event fail posture', () => {
    const soft = buildProcessFailureError({
      event: HostEventName.SessionIdle,
      scriptPath: '/a.sh',
      reason: 'exit 1',
      attempt: 1,
    });
    expect(soft.message).toBe(
      'Blocked: exit 1 (attempt 1/3). Hint: fix the failing script /a.sh (failure recorded; fail closed), or remove it and restart OpenCode to proceed.',
    );

    const critical = buildProcessFailureError({
      event: HookEventName.ToolExecuteAfter,
      scriptPath: '/a.sh',
      reason: 'exit 1',
      attempt: 3,
    });
    expect(critical.message).toBe(
      'Blocked: CRITICAL: exit 1 failed 3 times. Halting conversation. Hint: fix the failing script /a.sh (failure ends the current session; fail closed), or remove it and restart OpenCode to proceed.',
    );
  });
});

describe('failure-policy (configured retry budget)', () => {
  test('maxAttempts 1 shapes every attempt-aware failure as critical', () => {
    expect(buildBudgetedFailure({ attempt: 1, maxAttempts: 1 }).message).toBe(
      'Blocked: CRITICAL: Lint failed 1 time. Halting conversation. Hint: Fix errors',
    );
  });

  test('maxAttempts 4 keeps attempt 3 soft and fails hard on attempt 4', () => {
    expect(buildBudgetedFailure({ attempt: 3, maxAttempts: 4 }).message).toBe('Blocked: Lint failed (attempt 3/4). Hint: Fix errors');
    expect(buildBudgetedFailure({ attempt: 4, maxAttempts: 4 }).message).toBe(
      'Blocked: CRITICAL: Lint failed 4 times. Halting conversation. Hint: Fix errors',
    );
  });

  test('isCritical with a custom budget reports the configured budget, not the default', () => {
    const error = buildBudgetedFailure({ attempt: 1, maxAttempts: 1, isCritical: true, reason: 'Safety check failed. Hint: Ask the user.' });
    expect(error.message).toBe('Blocked: CRITICAL: Safety check failed 1 time. Halting conversation. Hint: Ask the user.');
  });
});

describe('critical-signal (hasCriticalSignal)', () => {
  test('detects the case-exact CRITICAL: signal in each individual source', () => {
    expect(hasCriticalSignal({ stdout: 'CRITICAL: stop now' })).toBe(true);
    expect(hasCriticalSignal({ stderr: 'CRITICAL: stop now' })).toBe(true);
    expect(hasCriticalSignal({ reason: 'CRITICAL: stop now' })).toBe(true);
    expect(hasCriticalSignal({ stdout: 'ok', stderr: 'warn', reason: 'CRITICAL: stop now' })).toBe(true);
  });

  test('ignores lowercase or clean sources and missing inputs', () => {
    expect(hasCriticalSignal({ stdout: 'critical: not the signal' })).toBe(false);
    expect(hasCriticalSignal({ stderr: 'CRITICAL missing colon' })).toBe(false);
    expect(hasCriticalSignal({ stdout: 'all good', stderr: '', reason: undefined })).toBe(false);
    expect(hasCriticalSignal({})).toBe(false);
  });
});
