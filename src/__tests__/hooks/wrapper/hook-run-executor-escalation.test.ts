import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import path from 'node:path';
import { EMPTY_HOOK_RETRY_CONFIG } from '../../../hooks/hooks-config.js';
import { CircuitBreakerTracker } from '../../../hooks/runtime/circuit-breaker.js';
import { HookDisableTracker } from '../../../hooks/runtime/disable-tracker.js';
import { HookFailureTracker, SessionAbortController } from '../../../hooks/runtime/failure-policy.js';
import { StatusRecorder } from '../../../hooks/runtime/status-recorder.js';
import { executeHookRun, type HookRunDependencies } from '../../../hooks/wrapper/hook-run-executor.js';
import { HookRunOperations, type HookRunRequest } from '../../../hooks/wrapper/run-operations.js';
import { HookEventName, HookRunState, type HookRegistryEntry } from '../../../types/hook-types.js';
import { makeHookProcessResult } from '../../fixtures/hooks/hook-process-result.js';
import { createVirtualFsHarness } from '../../fixtures/virtual-fs.js';

// No describe in this file spawns a process: the resolved interpreter path is
// inert here and HookRunOperations.spawn is stubbed per test.
const INERT_BASH_PATH = '/bin/bash';
const SESSION_ID = 'ses_esc';
// The PR default budget: three total attempts per (event, script, session).
const FINAL_ATTEMPT = 3;

const workspaceHarness = createVirtualFsHarness('hook-run-executor-escalation');

interface EscalationSetup {
  readonly dependencies: HookRunDependencies;
  readonly ended: string[];
  readonly tracker: HookFailureTracker;
}

const makeDependencies = (root: string): EscalationSetup => {
  const ended: string[] = [];
  const tracker = new HookFailureTracker();
  const dependencies: HookRunDependencies = {
    statusRecorder: new StatusRecorder({ directory: root }),
    abortController: new SessionAbortController((sessionID) => {
      ended.push(sessionID);
    }),
    circuitBreaker: new CircuitBreakerTracker(),
    disableTracker: new HookDisableTracker({ file: path.join(root, 'disabled.json') }),
    failureTracker: tracker,
    retryConfig: EMPTY_HOOK_RETRY_CONFIG,
    activeProcesses: new Set<ReturnType<typeof Bun.spawn>>(),
    workspace: root,
  };
  return { dependencies, ended, tracker };
};

const makeEntry = (scriptPath: string, event: HookEventName): HookRegistryEntry => ({
  path: scriptPath,
  event,
  interpreter: { resolved: INERT_BASH_PATH, expected: 'bash', available: true },
  status: 'registered',
});

interface RequestOptions {
  readonly dependencies: HookRunDependencies;
  readonly entry: HookRegistryEntry;
  readonly output?: Record<string, unknown>;
}

const makeRequest = ({ dependencies, entry, output }: RequestOptions): HookRunRequest => ({
  dependencies,
  entry,
  event: entry.event,
  sessionID: SESSION_ID,
  ...(output !== undefined && { output }),
  stdinText: '{}',
  runId: 'test#1',
  startedAt: Date.now(),
  hookName: path.basename(entry.path, path.extname(entry.path)),
});

const failingResult = (rawReason: string) =>
  makeHookProcessResult({ isOk: false, ok: false, exitCode: 1, reason: rawReason, rawStderr: `${rawReason}\n` });

const stubSpawn = (result: ReturnType<typeof makeHookProcessResult>) => spyOn(HookRunOperations.prototype, 'spawn').mockResolvedValue(result);

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

describe('hook-run-executor (soft tool failure escalation wiring)', () => {
  test('soft tool.execute.after failure resolves, bridges the block into output, and records the counter', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'soft-after');
    const { dependencies, ended, tracker } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-after.sh'), HookEventName.ToolExecuteAfter);
    const output: Record<string, unknown> = { output: 'Tool executed' };
    const spawnSpy = stubSpawn(failingResult('Parsing error'));

    try {
      await executeHookRun(makeRequest({ dependencies, entry, output }));

      expect(String(output.output)).toContain('Tool executed');
      expect(String(output.output)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
      expect(String(output.output)).toContain('Parsing error');
      expect(ended).toEqual([]);
      expect(tracker.getCount({ event: entry.event, checkKey: entry.path, sessionID: SESSION_ID })).toBe(1);

      const status = dependencies.statusRecorder.getStatus(entry.event);
      expect(status?.status).toBe(HookRunState.FAILURE);
      expect(status?.reason).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
    } finally {
      spawnSpy.mockRestore();
    }
  });

  test('soft tool.execute.before failure rejects with a Blocked attempt error without aborting', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'soft-before');
    const { dependencies, ended, tracker } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), HookEventName.ToolExecuteBefore);
    const spawnSpy = stubSpawn(failingResult('Safety check failed'));

    try {
      await expect(executeHookRun(makeRequest({ dependencies, entry, output: {} }))).rejects.toThrow(/Blocked: Safety check failed \(attempt 1\/3\)/);
      expect(ended).toEqual([]);
      expect(tracker.getCount({ event: entry.event, checkKey: entry.path, sessionID: SESSION_ID })).toBe(1);
    } finally {
      spawnSpy.mockRestore();
    }
  });
});

describe('hook-run-executor (hard tool failures and counter resets)', () => {
  test('the final tool failure aborts the session and throws the critical error', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hard-before');
    const { dependencies, ended, tracker } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), HookEventName.ToolExecuteBefore);
    const tracked = { event: entry.event, checkKey: entry.path, sessionID: SESSION_ID };
    tracker.recordFailure(tracked, 'first hint');
    tracker.recordFailure(tracked, 'second hint');
    const spawnSpy = stubSpawn(failingResult('Safety check failed'));

    try {
      await expect(executeHookRun(makeRequest({ dependencies, entry, output: {} }))).rejects.toThrow(
        /CRITICAL: Safety check failed 3 times\. Halting conversation/,
      );
      expect(ended).toEqual([SESSION_ID]);
      expect(tracker.getCount(tracked)).toBe(FINAL_ATTEMPT);
    } finally {
      spawnSpy.mockRestore();
    }
  });

  test('a successful tool run resets the escalation counter', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'success-reset');
    const { dependencies, tracker } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), HookEventName.ToolExecuteBefore);
    const tracked = { event: entry.event, checkKey: entry.path, sessionID: SESSION_ID };
    const request = makeRequest({ dependencies, entry, output: {} });
    tracker.recordFailure(tracked, 'stale hint');

    const okSpy = stubSpawn(makeHookProcessResult());
    try {
      await executeHookRun(request);
    } finally {
      okSpy.mockRestore();
    }
    expect(tracker.getCount(tracked)).toBe(0);

    const failSpy = stubSpawn(failingResult('Safety check failed'));
    try {
      await expect(executeHookRun(request)).rejects.toThrow(/\(attempt 1\/3\)/);
    } finally {
      failSpy.mockRestore();
    }
  });
});

describe('hook-run-executor (non-tool gate failures)', () => {
  test('non-tool gate failures keep the byte-identical fail-closed path', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'legacy-gate');
    const { dependencies, ended, tracker } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'chat-message.sh'), HookEventName.ChatMessage);
    const spawnSpy = stubSpawn(failingResult('policy violation'));

    try {
      await expect(executeHookRun(makeRequest({ dependencies, entry, output: {} }))).rejects.toThrow(/Blocked: policy violation\./);
      expect(ended).toEqual([SESSION_ID]);
      expect(tracker.getCount({ event: entry.event, checkKey: entry.path, sessionID: SESSION_ID })).toBe(0);
    } finally {
      spawnSpy.mockRestore();
    }
  });
});
