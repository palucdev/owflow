import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { EMPTY_HOOK_RETRY_CONFIG } from '../../../hooks/hooks-config.js';
import { CircuitBreakerTracker } from '../../../hooks/runtime/circuit-breaker.js';
import { HookDisableTracker } from '../../../hooks/runtime/disable-tracker.js';
import { HookFailureTracker, SessionAbortController } from '../../../hooks/runtime/failure-policy.js';
import { StatusRecorder } from '../../../hooks/runtime/status-recorder.js';
import { executeHookRun, type HookRunDependencies } from '../../../hooks/wrapper/hook-run-executor.js';
import { HookEventName, HookRunState, type HookRegistryEntry } from '../../../types/hook-types.js';
import { createVirtualFsHarness, disableDocumentContent } from '../../fixtures/virtual-fs.js';

const CIRCUIT_FAILURE_COUNT = 4;
const OFFSET_TEN_MS = 10;
const OFFSET_FIVE_MS = 5;
// No describe in this file spawns a process: the resolved interpreter path
// is inert here, a plain literal satisfies the registry entry shape.
const INERT_BASH_PATH = '/bin/bash';

const workspaceHarness = createVirtualFsHarness('hook-run-executor');

const makeEntry = (scriptPath: string, isAvailable = true): HookRegistryEntry => ({
  path: scriptPath,
  event: HookEventName.ToolExecuteBefore,
  interpreter: { resolved: isAvailable ? INERT_BASH_PATH : undefined, expected: 'bash', available: isAvailable },
  status: 'registered',
});

const makeDependencies = (root: string, ended: string[]): HookRunDependencies => ({
  statusRecorder: new StatusRecorder({ directory: root }),
  abortController: new SessionAbortController((sessionID) => {
    ended.push(sessionID);
  }),
  circuitBreaker: new CircuitBreakerTracker(),
  disableTracker: new HookDisableTracker({ file: path.join(root, 'disabled.json') }),
  failureTracker: new HookFailureTracker(),
  retryConfig: EMPTY_HOOK_RETRY_CONFIG,
  activeProcesses: new Set<ReturnType<typeof Bun.spawn>>(),
  workspace: root,
});

interface RequestOptions {
  dependencies: HookRunDependencies;
  entry: HookRegistryEntry;
  overrides?: Partial<Parameters<typeof executeHookRun>[0]>;
}

const makeRequest = ({ dependencies, entry, overrides = {} }: RequestOptions): Parameters<typeof executeHookRun>[0] => ({
  dependencies,
  entry,
  event: entry.event,
  sessionID: 'ses_exec',
  stdinText: '{}',
  runId: 'test#1',
  startedAt: Date.now(),
  hookName: path.basename(entry.path, path.extname(entry.path)),
  ...overrides,
});

beforeEach(() => {
  // Every dispatch in this file is intercepted before any real script or
  // interpreter is needed, so the whole suite runs on the virtual fs.
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

describe('hook-run-executor (open circuit)', () => {
  test('open circuit rejects with the circuit breaker error without spawning a process', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'open-circuit');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'));

    const now = Date.now();
    for (let index = 0; index < CIRCUIT_FAILURE_COUNT; index += 1) {
      dependencies.circuitBreaker.recordFailure({
        event: entry.event,
        scriptPath: entry.path,
        sessionID: 'ses_exec',
        startedAt: now + index * OFFSET_TEN_MS,
        finishedAt: now + index * OFFSET_TEN_MS + OFFSET_FIVE_MS,
      });
    }

    const spawnSpy = spyOn(Bun, 'spawn');
    try {
      await expect(executeHookRun(makeRequest({ dependencies, entry }))).rejects.toThrow(/Blocked: Circuit breaker active/);
      expect(spawnSpy).not.toHaveBeenCalled();
    } finally {
      spawnSpy.mockRestore();
    }

    const status = dependencies.statusRecorder.getStatus(HookEventName.ToolExecuteBefore);
    expect(status?.status).toBe(HookRunState.FAILURE);
    expect(status?.reason).toContain('Circuit breaker active');
    expect(ended).toEqual([]);
  });
});

describe('hook-run-executor (unavailable interpreter)', () => {
  test('unavailable interpreter rejects with a Blocked error and aborts the session', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'unavailable-interpreter');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    // The interpreter gate rejects before any script file or spawn is needed.
    const entry = makeEntry(path.join(root, 'config.sh'), false);

    await expect(executeHookRun(makeRequest({ dependencies, entry, overrides: { event: HookEventName.Config } }))).rejects.toThrow(
      /bash interpreter is not available/,
    );
    expect(ended).toEqual(['ses_exec']);
  });
});

describe('hook-run-executor (session-disabled runs)', () => {
  test('should resolve without spawning and record DISABLED when the hook is disabled for the session', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'disabled-run');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    fs.writeFileSync(path.join(root, 'disabled.json'), disableDocumentContent({ 'tool-execute-before': ['ses_exec'] }));
    // No script file or bash needed: a disabled dispatch returns before the interpreter and spawn checks.
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), false);

    const spawnSpy = spyOn(Bun, 'spawn');
    try {
      // Deliberate contrast with the open-circuit case: a deliberate disable resolves as a no-op instead of rejecting.
      await executeHookRun(makeRequest({ dependencies, entry }));

      const status = dependencies.statusRecorder.getStatus(HookEventName.ToolExecuteBefore);
      expect(status?.status).toBe(HookRunState.DISABLED);
      expect(status?.sessionID).toBe('ses_exec');
      expect(spawnSpy).not.toHaveBeenCalled();
    } finally {
      spawnSpy.mockRestore();
    }
    expect(ended).toEqual([]);
  });
});

describe('hook-run-executor (disable precedence and totality)', () => {
  test('should let a deliberate disable win over a tripped circuit breaker', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'disable-over-circuit');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    fs.writeFileSync(path.join(root, 'disabled.json'), disableDocumentContent({ 'tool-execute-before': ['ses_exec'] }));
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), false);

    const now = Date.now();
    for (let index = 0; index < CIRCUIT_FAILURE_COUNT; index += 1) {
      dependencies.circuitBreaker.recordFailure({
        event: entry.event,
        scriptPath: entry.path,
        sessionID: 'ses_exec',
        startedAt: now + index * OFFSET_TEN_MS,
        finishedAt: now + index * OFFSET_TEN_MS + OFFSET_FIVE_MS,
      });
    }

    await executeHookRun(makeRequest({ dependencies, entry }));

    // Honest attribution (SC3): the run records DISABLED with no reason, never a breaker FAILURE entry.
    const status = dependencies.statusRecorder.getStatus(HookEventName.ToolExecuteBefore);
    expect(status?.status).toBe(HookRunState.DISABLED);
    expect(status?.reason).toBeUndefined();
    expect(dependencies.circuitBreaker.check({ event: entry.event, scriptPath: entry.path, sessionID: 'ses_exec' }).tripped).toBe(true);
    expect(ended).toEqual([]);
  });

  test('should fail toward running when the disabled check throws', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'disable-check-throwing');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'), false);
    const isDisabledStub = spyOn(dependencies.disableTracker, 'isDisabled').mockImplementation(() => {
      throw new Error('tracker lookup exploded');
    });

    try {
      // The tracker throw never surfaces; the run proceeds into the normal pipeline and hits its own interpreter gate.
      await expect(executeHookRun(makeRequest({ dependencies, entry }))).rejects.toThrow(/bash interpreter is not available/);
      expect(isDisabledStub).toHaveBeenCalled();
    } finally {
      isDisabledStub.mockRestore();
    }
    expect(ended).toEqual(['ses_exec']);
  });
});
