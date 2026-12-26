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
const SESSION_ID = 'ses_bridge';

const workspaceHarness = createVirtualFsHarness('hook-run-executor-hint-bridge');

interface BridgeSetup {
  readonly dependencies: HookRunDependencies;
  readonly ended: string[];
  readonly tracker: HookFailureTracker;
}

const makeDependencies = (root: string): BridgeSetup => {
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

const stubSpawn = (result: ReturnType<typeof makeHookProcessResult>) => spyOn(HookRunOperations.prototype, 'spawn').mockResolvedValue(result);

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

describe('hook-run-executor (post-tool hint bridge)', () => {
  test('successful post-tool stdout reaches agent context with the original output preserved', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hint-bridge');
    const { dependencies, ended, tracker } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-after.sh'), HookEventName.ToolExecuteAfter);
    const output: Record<string, unknown> = { output: 'Tool executed' };
    const spawnSpy = stubSpawn(makeHookProcessResult({ rawStdout: 'ESLint clean.\nConsider running tests.\n' }));

    try {
      await executeHookRun(makeRequest({ dependencies, entry, output }));

      expect(output.output).toBe('Tool executed\n\n[Post-Tool Hint]:\nESLint clean.\nConsider running tests.');
      expect(ended).toEqual([]);
      // A clean run re-arms the escalation budget (PR parity).
      expect(tracker.getCount({ event: entry.event, checkKey: entry.path, sessionID: SESSION_ID })).toBe(0);
    } finally {
      spawnSpy.mockRestore();
    }
  });

  test('status and log recording stay unaffected by the bridged hint', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hint-bridge-recording');
    const { dependencies } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-after.sh'), HookEventName.ToolExecuteAfter);
    const output: Record<string, unknown> = { output: 'Tool executed' };
    const rawStdout = 'ESLint clean.\n';
    const logSpy = spyOn(dependencies.statusRecorder, 'appendLog');
    const spawnSpy = stubSpawn(makeHookProcessResult({ rawStdout }));

    try {
      await executeHookRun(makeRequest({ dependencies, entry, output }));

      const status = dependencies.statusRecorder.getStatus(entry.event);
      expect(status?.status).toBe(HookRunState.SUCCESS);
      expect(status?.reason).toBeUndefined();
      expect(logSpy).toHaveBeenCalledTimes(1);
      const logged = logSpy.mock.calls[0]?.[0];
      expect(logged?.status).toBe(HookRunState.SUCCESS);
      expect(logged?.stdout).toBe(rawStdout);
      expect(logged?.reason).toBeUndefined();
    } finally {
      spawnSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});

describe('hook-run-executor (hint bridge edge cases)', () => {
  test('successful post-tool run with empty stdout leaves the output untouched', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hint-bridge-empty');
    const { dependencies, ended } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-after.sh'), HookEventName.ToolExecuteAfter);
    const output: Record<string, unknown> = { output: 'Tool executed' };
    const spawnSpy = stubSpawn(makeHookProcessResult());

    try {
      await executeHookRun(makeRequest({ dependencies, entry, output }));

      expect(output.output).toBe('Tool executed');
      expect(ended).toEqual([]);
      expect(dependencies.statusRecorder.getStatus(entry.event)?.status).toBe(HookRunState.SUCCESS);
    } finally {
      spawnSpy.mockRestore();
    }
  });

  test('a non-string output.output is replaced by the hint block instead of crashing', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hint-bridge-non-string');
    const { dependencies, ended } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-after.sh'), HookEventName.ToolExecuteAfter);
    const output: Record<string, unknown> = { output: true };
    const spawnSpy = stubSpawn(makeHookProcessResult({ rawStdout: 'Consider running tests.' }));

    try {
      await executeHookRun(makeRequest({ dependencies, entry, output }));

      expect(output.output).toBe('[Post-Tool Hint]:\nConsider running tests.');
      expect(ended).toEqual([]);
    } finally {
      spawnSpy.mockRestore();
    }
  });
});

describe('hook-run-executor (hint bridge event guard)', () => {
  test('successful tool.execute.before stdout never bridges into the output', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hint-bridge-before');
    const { dependencies, ended } = makeDependencies(root);
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), HookEventName.ToolExecuteBefore);
    const output: Record<string, unknown> = { output: 'Tool executed' };
    const spawnSpy = stubSpawn(makeHookProcessResult({ rawStdout: 'gate note' }));

    try {
      await executeHookRun(makeRequest({ dependencies, entry, output }));

      expect(output.output).toBe('Tool executed');
      expect(ended).toEqual([]);
    } finally {
      spawnSpy.mockRestore();
    }
  });
});
