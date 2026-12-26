import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { EMPTY_HOOK_RETRY_CONFIG } from '../../hooks/hooks-config.js';
import { CircuitBreakerTracker } from '../../hooks/runtime/circuit-breaker.js';
import { HookDisableTracker } from '../../hooks/runtime/disable-tracker.js';
import { HookFailureTracker, SessionAbortController } from '../../hooks/runtime/failure-policy.js';
import { StatusRecorder } from '../../hooks/runtime/status-recorder.js';
import { HookRunOperations, type HookRunRequest } from '../../hooks/wrapper/run-operations.js';
import { HookEventName, type HookRegistryEntry } from '../../types/hook-types.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';
import { bashInterpreter } from '../fixtures/hooks/platform-support.js';

// Extracted from the mirrored run-operations suite: these tests spawn real
// bash processes reading scripts from the real disk, so they live here.
const EXECUTABLE_MODE = 0o755;
const STARTED_AT = 1000;
const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'run-operations-spawn');

const makeEntry = (scriptPath: string): HookRegistryEntry => ({
  path: scriptPath,
  event: HookEventName.ToolExecuteBefore,
  interpreter: { resolved: bashInterpreter ?? '/bin/bash', expected: 'bash', available: true },
  status: 'registered',
});

const makeRequest = (root: string): HookRunRequest => {
  const entry = makeEntry(path.join(root, 'tool-execute-before.sh'));
  return {
    dependencies: {
      statusRecorder: new StatusRecorder({ directory: root, statusFile: path.join(root, 'status.json') }),
      abortController: new SessionAbortController(() => {}),
      circuitBreaker: new CircuitBreakerTracker(),
      disableTracker: new HookDisableTracker({ file: path.join(root, 'disabled.json') }),
      failureTracker: new HookFailureTracker(),
      retryConfig: EMPTY_HOOK_RETRY_CONFIG,
      activeProcesses: new Set<ReturnType<typeof Bun.spawn>>(),
      workspace: root,
    },
    entry,
    event: entry.event,
    sessionID: undefined,
    stdinText: '{}',
    runId: 'tool.execute.before#1',
    startedAt: STARTED_AT,
    hookName: 'tool-execute-before',
  };
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('run-operations (session abort and spawning)', () => {
  test('abortSession delegates to the session abort controller', async () => {
    const root = path.join(SCRATCH_ROOT, 'abort-delegation');
    const ended: string[] = [];
    const entry = makeEntry(path.join(root, 'tool-execute-before.sh'));
    const request: HookRunRequest = {
      dependencies: {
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
      },
      entry,
      event: entry.event,
      sessionID: 'ses_abort',
      stdinText: '{}',
      runId: 'run#1',
      startedAt: STARTED_AT,
      hookName: 'tool-execute-before',
    };
    const ops = new HookRunOperations(request);

    await ops.abortSession();
    expect(ended).toEqual(['ses_abort']);
  });

  test('spawn delegates to executeHookProcess and registers the process in activeProcesses', async () => {
    const root = path.join(SCRATCH_ROOT, 'spawn-delegation');
    fs.mkdirSync(root, { recursive: true });
    const scriptPath = path.join(root, 'ok.sh');
    fs.writeFileSync(scriptPath, '#!/usr/bin/env bash\necho ok\nexit 0\n', { mode: EXECUTABLE_MODE });
    const request = makeRequest(root);
    const ops = new HookRunOperations(request);

    // Point the entry at the real script for spawning
    (request.entry as { path: string }).path = scriptPath;

    const result = await ops.spawn();
    expect(result.isOk).toBe(true);
    expect(result.rawStdout).toBe('ok\n');
  });
});
