import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { HookEventName, HookRunState, HostEventName } from '../../types/hook-types.js';
import { removeDisableEntry, writeDisableEntry } from '../../tui/disable-file-store.js';
import { DEFAULT_HOOK_CONTENT, EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { isSymlinkCreationSupported } from '../fixtures/hooks/platform-support.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';
import { disableDocumentContent } from '../fixtures/virtual-fs.js';

const SPAWN_COUNT_DISABLED_HOOK = 0;
const SPAWN_COUNT_SINGLE_HOOK = 1;
const SPAWN_COUNT_BOTH_HOOKS = 2;
const SINGLE_RECORD_COUNT = 1;
const CORRUPT_DISABLE_DOCUMENT = '{not valid json';
const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-disable');

interface HookScriptOptions {
  readonly root: string;
  readonly name: string;
}

const makeHookScript = (options: HookScriptOptions): void => {
  const scriptPath = path.join(options.root, '.owflow', 'hooks', options.name);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, DEFAULT_HOOK_CONTENT, { mode: EXECUTABLE_MODE });
};

interface ScratchPaths {
  readonly statusFile: string;
  readonly logFile: string;
  readonly disableFile: string;
}

const scratchPaths = (root: string): ScratchPaths => ({
  statusFile: path.join(root, 'status.json'),
  logFile: path.join(root, 'logs.jsonl'),
  disableFile: path.join(root, 'disabled.json'),
});

const makeHostPayload = (eventType: HostEventName, sessionID: string) => ({
  event: { type: eventType, properties: { sessionID } },
});

const readDisabledRecords = (logFile: string): Array<{ status?: string }> =>
  fs
    .readFileSync(logFile, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { status?: string })
    .filter((record) => record.status === HookRunState.DISABLED);

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (session-disabled dispatch)', () => {
  test('should suppress the dispatch of a session-disabled hook with an observable DISABLED no-op', async () => {
    const root = path.join(SCRATCH_ROOT, 'suppressed-noop');
    makeHookScript({ root, name: 'session-idle.sh' });
    const { statusFile, logFile, disableFile } = scratchPaths(root);
    fs.writeFileSync(disableFile, disableDocumentContent({ 'session-idle': ['ses_disable_1'] }));
    const ended: string[] = [];
    const spawnSpy = spyOn(Bun, 'spawn');
    try {
      const wrapper = new HooksWrapper(root, {
        statusFile,
        logFile,
        disableFile,
        endSession: (sessionID) => {
          ended.push(sessionID);
        },
      });
      await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_disable_1') });
      // Read immediately after the await: the DISABLED entry must already be on disk via the immediate flush, not the 50 ms debounce.
      const snapshot = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      expect(snapshot.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.DISABLED);
      expect(snapshot.hooks[HostEventName.SessionIdle]?.sessionID).toBe('ses_disable_1');
      expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_DISABLED_HOOK);
      expect(ended).toEqual([]);
      wrapper.dispose();
    } finally {
      spawnSpy.mockRestore();
    }
  });
});

describe('hooks-wrapper (disabled record dedup)', () => {
  test('should append the DISABLED run record once per transition, not per suppressed dispatch', async () => {
    const root = path.join(SCRATCH_ROOT, 'record-once-per-transition');
    makeHookScript({ root, name: 'session-idle.sh' });
    const { statusFile, logFile, disableFile } = scratchPaths(root);
    fs.writeFileSync(disableFile, disableDocumentContent({ 'session-idle': ['ses_first', 'ses_second'] }));
    const wrapper = new HooksWrapper(root, { statusFile, logFile, disableFile });

    await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_first') });
    await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_second') });

    // Two scopes prove both halves of L-2: the second dispatch rewrites the snapshot entry with its own
    // sessionID while the previous-status gate keeps the JSONL at a single DISABLED record.
    const snapshot = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    expect(snapshot.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.DISABLED);
    expect(snapshot.hooks[HostEventName.SessionIdle]?.sessionID).toBe('ses_second');
    expect(readDisabledRecords(logFile)).toHaveLength(SINGLE_RECORD_COUNT);
    wrapper.dispose();
  });
});

describe('hooks-wrapper (mixed dispatch isolation)', () => {
  test('should keep a second non-disabled hook spawning through the identical dispatch path', async () => {
    const root = path.join(SCRATCH_ROOT, 'second-hook-spawns');
    makeHookScript({ root, name: 'session-idle.sh' });
    makeHookScript({ root, name: 'chat-message.sh' });
    const { statusFile, logFile, disableFile } = scratchPaths(root);
    fs.writeFileSync(disableFile, disableDocumentContent({ 'session-idle': ['ses_mix'] }));
    const spawnSpy = spyOn(Bun, 'spawn');
    try {
      const wrapper = new HooksWrapper(root, { statusFile, logFile, disableFile });
      await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_mix') });
      await wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID: 'ses_mix' } });
      const snapshot = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      expect(snapshot.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.DISABLED);
      expect(snapshot.hooks[HookEventName.ChatMessage]?.status).toBe(HookRunState.SUCCESS);
      expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_SINGLE_HOOK);
      wrapper.dispose();
    } finally {
      spawnSpy.mockRestore();
    }
  });
});

interface FailSafeScenario {
  readonly root: string;
  readonly prepareDisableFile?: (file: string) => void;
}

const dispatchBoth = async (wrapper: HooksWrapper, sessionID: string): Promise<void> => {
  await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, sessionID) });
  await wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID } });
};

const expectBothHooksToRun = async (scenario: FailSafeScenario): Promise<void> => {
  const { root, prepareDisableFile } = scenario;
  makeHookScript({ root, name: 'session-idle.sh' });
  makeHookScript({ root, name: 'chat-message.sh' });
  const { statusFile, logFile, disableFile } = scratchPaths(root);
  prepareDisableFile?.(disableFile);
  const spawnSpy = spyOn(Bun, 'spawn');
  try {
    const wrapper = new HooksWrapper(root, { statusFile, logFile, disableFile });
    await dispatchBoth(wrapper, 'ses_failsafe');
    expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_BOTH_HOOKS);
    const snapshot = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    expect(snapshot.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.SUCCESS);
    expect(snapshot.hooks[HookEventName.ChatMessage]?.status).toBe(HookRunState.SUCCESS);
    wrapper.dispose();
  } finally {
    spawnSpy.mockRestore();
  }
};

describe('hooks-wrapper (store round-trip)', () => {
  test('should resume dispatch after the store removes the disable entry', async () => {
    const root = path.join(SCRATCH_ROOT, 'store-round-trip');
    makeHookScript({ root, name: 'session-idle.sh' });
    const { statusFile, logFile, disableFile } = scratchPaths(root);
    // The real TUI store module drives the bridge file (not the test schema
    // helper): this closes the loop disable -> suppressed dispatch ->
    // re-enable -> dispatch resumes with the same on-disk contract.
    writeDisableEntry({ file: disableFile, stem: 'session-idle', scope: 'ses_resume' });
    const spawnSpy = spyOn(Bun, 'spawn');
    try {
      const wrapper = new HooksWrapper(root, { statusFile, logFile, disableFile });
      await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_resume') });
      expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_DISABLED_HOOK);
      const suppressed = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      expect(suppressed.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.DISABLED);

      removeDisableEntry({ file: disableFile, stem: 'session-idle', scope: 'ses_resume' });
      await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_resume') });
      expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_SINGLE_HOOK);
      const resumed = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      expect(resumed.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.SUCCESS);
      wrapper.dispose();
    } finally {
      spawnSpy.mockRestore();
    }
  });
});

describe('hooks-wrapper (mid-instance disable arrival)', () => {
  test('should suppress the dispatch when the disable entry is written after construction', async () => {
    const root = path.join(SCRATCH_ROOT, 'late-disable-arrival');
    makeHookScript({ root, name: 'session-idle.sh' });
    const { statusFile, logFile, disableFile } = scratchPaths(root);
    const spawnSpy = spyOn(Bun, 'spawn');
    try {
      // The live failure shape: the host constructs the wrapper first, the
      // sidebar writes the disable entry only later — the tracker must notice
      // the mid-instance file arrival (mtime+size gate), not just removals.
      const wrapper = new HooksWrapper(root, { statusFile, logFile, disableFile });
      await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_live') });
      expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_SINGLE_HOOK);

      writeDisableEntry({ file: disableFile, stem: 'session-idle', scope: 'ses_live' });
      await wrapper.runHook({ event: HostEventName.SessionIdle, input: makeHostPayload(HostEventName.SessionIdle, 'ses_live') });
      expect(spawnSpy).toHaveBeenCalledTimes(SPAWN_COUNT_SINGLE_HOOK);
      const snapshot = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      expect(snapshot.hooks[HostEventName.SessionIdle]?.status).toBe(HookRunState.DISABLED);
      wrapper.dispose();
    } finally {
      spawnSpy.mockRestore();
    }
  });
});

describe('hooks-wrapper (fail-safe disable decode)', () => {
  test('should run hooks unchanged when the disable file is missing or unreadable', async () => {
    await expectBothHooksToRun({ root: path.join(SCRATCH_ROOT, 'missing-disable-file') });
    await expectBothHooksToRun({
      root: path.join(SCRATCH_ROOT, 'corrupt-disable-file'),
      prepareDisableFile: (file) => fs.writeFileSync(file, CORRUPT_DISABLE_DOCUMENT),
    });
    // The symlinked bridge file is the one platform-dependent sub-case (the tracker unit suite gates it the same way).
    if (isSymlinkCreationSupported) {
      await expectBothHooksToRun({
        root: path.join(SCRATCH_ROOT, 'symlinked-disable-file'),
        prepareDisableFile: (file) => {
          const realFile = `${file}.real`;
          fs.writeFileSync(realFile, disableDocumentContent({ 'session-idle': ['ses_failsafe'] }));
          fs.symlinkSync(realFile, file);
        },
      });
    }
  });
});
