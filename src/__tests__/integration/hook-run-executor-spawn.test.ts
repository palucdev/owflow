import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { EMPTY_HOOK_RETRY_CONFIG } from '../../hooks/hooks-config.js';
import { CircuitBreakerTracker } from '../../hooks/runtime/circuit-breaker.js';
import { HookDisableTracker } from '../../hooks/runtime/disable-tracker.js';
import { HookFailureTracker, SessionAbortController } from '../../hooks/runtime/failure-policy.js';
import { StatusRecorder } from '../../hooks/runtime/status-recorder.js';
import { executeHookRun, type HookRunDependencies } from '../../hooks/wrapper/hook-run-executor.js';
import { HookEventName, HookRunState, type HookRegistryEntry } from '../../types/hook-types.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';
import { bashInterpreter } from '../fixtures/hooks/platform-support.js';

// Extracted from the mirrored hook-run-executor suite: these runs spawn real
// bash processes reading scripts from the real disk, so they live here.
const EXECUTABLE_MODE = 0o755;
const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hook-run-executor-spawn');

const makeEntry = (scriptPath: string): HookRegistryEntry => ({
  path: scriptPath,
  event: HookEventName.ToolExecuteBefore,
  interpreter: { resolved: bashInterpreter ?? '/bin/bash', expected: 'bash', available: true },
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

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hook-run-executor (successful runs)', () => {
  test('successful run records SUCCESS status and leaves the circuit closed', async () => {
    const root = path.join(SCRATCH_ROOT, 'success-run');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    const hooksDirectory = path.join(root, '.owflow', 'hooks');
    fs.mkdirSync(hooksDirectory, { recursive: true });
    const scriptPath = path.join(hooksDirectory, 'tool-execute-before.sh');
    fs.writeFileSync(scriptPath, '#!/usr/bin/env bash\nexit 0\n', { mode: EXECUTABLE_MODE });
    const entry = makeEntry(scriptPath);

    await executeHookRun(makeRequest({ dependencies, entry }));

    expect(dependencies.statusRecorder.getStatus(HookEventName.ToolExecuteBefore)?.status).toBe(HookRunState.SUCCESS);
    expect(dependencies.circuitBreaker.check({ event: entry.event, scriptPath: entry.path }).tripped).toBe(false);
    expect(ended).toEqual([]);
  });

  test('silent successful event runs restore the previous status instead of recording SUCCESS', async () => {
    const root = path.join(SCRATCH_ROOT, 'silent-event');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    const hooksDirectory = path.join(root, '.owflow', 'hooks');
    fs.mkdirSync(hooksDirectory, { recursive: true });
    const scriptPath = path.join(hooksDirectory, 'event.sh');
    fs.writeFileSync(scriptPath, '#!/usr/bin/env bash\nexit 0\n', { mode: EXECUTABLE_MODE });
    const entry = makeEntry(scriptPath);

    await executeHookRun(makeRequest({ dependencies, entry, overrides: { event: HookEventName.Event, sessionID: undefined, hookName: 'event' } }));

    expect(dependencies.statusRecorder.getStatus(HookEventName.Event)).toBeUndefined();
    expect(ended).toEqual([]);
  });
});

describe('hook-run-executor (failing tool-gate run)', () => {
  test('failing tool gate run rejects with the soft attempt error, keeps the session alive, and records FAILURE', async () => {
    const root = path.join(SCRATCH_ROOT, 'failing-gate');
    const ended: string[] = [];
    const dependencies = makeDependencies(root, ended);
    const hooksDirectory = path.join(root, '.owflow', 'hooks');
    fs.mkdirSync(hooksDirectory, { recursive: true });
    const scriptPath = path.join(hooksDirectory, 'tool-execute-before.sh');
    fs.writeFileSync(scriptPath, '#!/usr/bin/env bash\necho "gate failed" >&2\nexit 2\n', { mode: EXECUTABLE_MODE });
    const entry = makeEntry(scriptPath);

    await expect(executeHookRun(makeRequest({ dependencies, entry }))).rejects.toThrow(/Blocked: gate failed \(attempt 1\/3\)/);

    expect(dependencies.statusRecorder.getStatus(HookEventName.ToolExecuteBefore)?.status).toBe(HookRunState.FAILURE);
    expect(ended).toEqual([]);
  });
});
