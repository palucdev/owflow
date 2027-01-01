import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import * as hooksPersistenceModule from '../../hooks/hooks-persistence.js';
import type { HookFailureTracker } from '../../hooks/runtime/hook-failure-tracker.js';
import { HookEventName, HookRunState, HostEventName } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-session-deleted');
const FAILING_BEFORE_SCRIPT = '#!/usr/bin/env bash\necho "Safety check failed" >&2\nexit 1\n';
const SIBLING_COUNT = 2;

type HostHandler = (input: unknown, output?: Record<string, unknown>) => Promise<void>;

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly eventHandler: HostHandler;
  readonly stateDirectory: string;
  readonly statusFile: string;
}

interface HookFileOptions {
  readonly root: string;
  readonly name: string;
  readonly body: string;
}

const asHostHandler = (handler: unknown): HostHandler => handler as unknown as HostHandler;

const writeHookFile = (options: HookFileOptions): string => {
  const filePath = path.join(options.root, '.owflow', 'hooks', options.name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, options.body, { mode: EXECUTABLE_MODE });
  return filePath;
};

const makeHarness = (root: string): WrapperHarness => {
  const wrapper = new HooksWrapper(root, {
    statusFile: path.join(root, 'status.json'),
    logFile: path.join(root, 'logs.jsonl'),
    stateDirectory: path.join(root, 'state'),
  });
  const handlers = wrapper.createHostEventHandlers();
  return {
    wrapper,
    eventHandler: asHostHandler(handlers[HookEventName.Event]),
    stateDirectory: path.join(root, 'state'),
    statusFile: path.join(root, 'status.json'),
  };
};

const sessionDeletedEnvelope = (sessionID: string): unknown => ({
  event: { type: HostEventName.SessionDeleted, properties: { info: { id: sessionID } } },
});

const primeFailure = (harness: WrapperHarness, sessionID: string): Promise<void> =>
  harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output: {} });

const stateFiles = (harness: WrapperHarness): readonly string[] => {
  try {
    return fs.readdirSync(harness.stateDirectory);
  } catch {
    return [];
  }
};

const statusOf = (harness: WrapperHarness, event: string): string | undefined => {
  try {
    return JSON.parse(fs.readFileSync(harness.statusFile, 'utf8')).hooks[event]?.status;
  } catch {
    return undefined;
  }
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (session.deleted state cleanup)', () => {
  test('removes the deleted session state file and counters end-to-end with no session-deleted script', async () => {
    const root = path.join(SCRATCH_ROOT, 'end-to-end');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeHarness(root);
    const sessionID = 'ses_deleted';

    await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 2\/3\)/);
    expect(stateFiles(harness)).toHaveLength(1);

    await harness.eventHandler(sessionDeletedEnvelope(sessionID));

    expect(stateFiles(harness)).toHaveLength(0);
    await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 1\/3\)/);
    harness.wrapper.dispose();
  });

  test('sibling sessions survive the cleanup untouched', async () => {
    const root = path.join(SCRATCH_ROOT, 'siblings');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeHarness(root);

    await expect(primeFailure(harness, 'ses_keep')).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(primeFailure(harness, 'ses_gone')).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(stateFiles(harness)).toHaveLength(SIBLING_COUNT);

    await harness.eventHandler(sessionDeletedEnvelope('ses_gone'));

    const remaining = stateFiles(harness);
    expect(remaining).toHaveLength(1);
    expect(remaining.some((name) => name.includes('ses_keep'))).toBe(true);
    await expect(primeFailure(harness, 'ses_keep')).rejects.toThrow(/\(attempt 2\/3\)/);
    await expect(primeFailure(harness, 'ses_gone')).rejects.toThrow(/\(attempt 1\/3\)/);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (session.deleted cleanup coexistence)', () => {
  test('coexists with a session-deleted script that still dispatches reactively', async () => {
    const root = path.join(SCRATCH_ROOT, 'with-script');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    writeHookFile({ root, name: 'session-deleted.sh', body: '#!/usr/bin/env bash\necho "session deleted" >&2\nexit 0\n' });
    const harness = makeHarness(root);
    const sessionID = 'ses_with_script';

    await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(stateFiles(harness)).toHaveLength(1);

    await harness.eventHandler(sessionDeletedEnvelope(sessionID));

    expect(stateFiles(harness)).toHaveLength(0);
    expect(statusOf(harness, HostEventName.SessionDeleted)).toBe(HookRunState.SUCCESS);
    harness.wrapper.dispose();
  });

  test('malformed session.deleted envelopes and other host events are no-ops without crash logs', async () => {
    const root = path.join(SCRATCH_ROOT, 'no-op');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeHarness(root);
    const sessionID = 'ses_noop';
    const crashEvents: Array<{ source: string }> = [];
    const crashSpy = spyOn(hooksPersistenceModule, 'writeHookCrashLog').mockImplementation((options) => {
      crashEvents.push({ source: options.source });
    });

    try {
      await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 1\/3\)/);
      expect(stateFiles(harness)).toHaveLength(1);

      await harness.eventHandler({ event: { type: HostEventName.SessionDeleted } });
      await harness.eventHandler({ event: { type: HostEventName.SessionDeleted, properties: {} } });
      await harness.eventHandler({ event: { type: HostEventName.SessionDeleted, properties: { info: { id: '' } } } });
      await harness.eventHandler({ event: { type: HostEventName.SessionIdle, properties: { sessionID } } });

      expect(crashEvents).toHaveLength(0);
      expect(stateFiles(harness)).toHaveLength(1);
      await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 2\/3\)/);
    } finally {
      crashSpy.mockRestore();
      harness.wrapper.dispose();
    }
  });
});

describe('hooks-wrapper (session.deleted cleanup isolation)', () => {
  test('the cleanup is not blocked while a reactive host-event run is in-flight', async () => {
    const root = path.join(SCRATCH_ROOT, 'in-flight');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeHarness(root);
    const sessionID = 'ses_inflight';

    await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(stateFiles(harness)).toHaveLength(1);

    const { promise: barrier, resolve: releaseBarrier } = Promise.withResolvers<void>();
    const runHookSpy = spyOn(harness.wrapper, 'runHook').mockImplementation(async (options) => {
      if (options.event === HookEventName.Event) await barrier;
    });

    const idleDispatch = harness.eventHandler({ event: { type: HostEventName.SessionIdle } });
    const deletedDispatch = harness.eventHandler(sessionDeletedEnvelope(sessionID));

    expect(stateFiles(harness)).toHaveLength(0);

    releaseBarrier();
    await Promise.all([idleDispatch, deletedDispatch]);
    runHookSpy.mockRestore();

    await expect(primeFailure(harness, sessionID)).rejects.toThrow(/\(attempt 1\/3\)/);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (session.deleted cleanup failure isolation)', () => {
  test('an unexpected cleanup error is crash-logged and never blocks the event dispatch', async () => {
    const root = path.join(SCRATCH_ROOT, 'cleanup-error');
    writeHookFile({ root, name: 'session-deleted.sh', body: '#!/usr/bin/env bash\nexit 0\n' });
    const harness = makeHarness(root);
    const sessionID = 'ses_cleanup_error';
    const tracker = (harness.wrapper as unknown as { failureTracker: HookFailureTracker }).failureTracker;
    const crashEvents: Array<{ source: string; error: unknown }> = [];
    const crashSpy = spyOn(hooksPersistenceModule, 'writeHookCrashLog').mockImplementation((options) => {
      crashEvents.push({ source: options.source, error: options.error });
    });
    const clearSpy = spyOn(tracker, 'clearSession').mockImplementation(() => {
      throw new Error('cleanup exploded');
    });

    try {
      await harness.eventHandler(sessionDeletedEnvelope(sessionID));

      expect(crashEvents).toHaveLength(1);
      expect(crashEvents[0]?.source).toBe('session_deleted_cleanup');
      expect(String(crashEvents[0]?.error)).toContain('cleanup exploded');
      expect(statusOf(harness, HostEventName.SessionDeleted)).toBe(HookRunState.SUCCESS);
    } finally {
      clearSpy.mockRestore();
      crashSpy.mockRestore();
      harness.wrapper.dispose();
    }
  });
});
