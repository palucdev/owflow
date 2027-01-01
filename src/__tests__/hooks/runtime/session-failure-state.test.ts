import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { getUserTemporaryDirectory, workspaceKey } from '../../../hooks/hooks-persistence.js';
import { HookFailureTracker } from '../../../hooks/runtime/hook-failure-tracker.js';
import {
  createSessionFailureStatePersistence,
  resolveSessionFailureStateFile,
  sanitizeSessionFailureStateID,
  type SessionFailureCounters,
  type SessionFailureStateDocument,
  type SessionFailureStatePersistence,
} from '../../../hooks/runtime/session-failure-state.js';
import { HookEventName } from '../../../types/hook-types.js';
import { createTestEnvironmentConfig } from '../../../utils/environment-config.js';
import { createVirtualFsHarness } from '../../fixtures/virtual-fs.js';

const SESSION_ID_LENGTH_LIMIT = 64;
const LONG_SESSION_ID_LENGTH = 100;
const COLLIDING_SESSION_ID_LENGTH = 70;
const SECOND_ATTEMPT = 2;
const THIRD_ATTEMPT = 3;
const STATE_FILE_PREFIX = 'owflow-hook-state';
const TRACKER_COUNTER_KEY = 'tool.execute.after::/hooks/lint.sh';

const workspaceHarness = createVirtualFsHarness('session-failure-state');

const stateDirectory = (): string => workspaceHarness.workspace().temporaryDirectory;

const projectRoot = (): string => path.join(stateDirectory(), 'project');

const persistenceFor = (root: string): SessionFailureStatePersistence =>
  createSessionFailureStatePersistence({
    workspace: root,
    config: createTestEnvironmentConfig({ stateDirectory: stateDirectory() }),
  });

const lintEntry = { event: HookEventName.ToolExecuteAfter, checkKey: '/hooks/lint.sh', sessionID: 'ses_1' };

const seedMarkerFile = (): void => {
  workspaceHarness.workspace().write(path.join(stateDirectory(), 'marker.txt'), 'directory anchor');
};

const temporaryFiles = (): readonly string[] => fs.readdirSync(stateDirectory()).filter((entry) => entry.endsWith('.tmp'));

const seedState = (root: string, content: string): SessionFailureCounters => {
  const persistence = persistenceFor(root);
  workspaceHarness.workspace().write(persistence.stateFile('ses_1'), content);
  return persistence.loadCounters('ses_1');
};

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

describe('session-failure-state (state file resolution)', () => {
  test('stateFile joins the state directory with the owflow-hook-state naming convention', () => {
    const root = projectRoot();
    const persistence = persistenceFor(root);
    const expectedName = `owflow-hook-state-${workspaceKey(root)}-ses_AbC-123_xyz.json`;
    expect(persistence.stateFile('ses_AbC-123_xyz')).toBe(path.join(stateDirectory(), expectedName));
  });

  test('distinct workspaces resolve distinct state files', () => {
    const firstRoot = path.join(stateDirectory(), 'project-a');
    const secondRoot = path.join(stateDirectory(), 'project-b');
    const first = persistenceFor(firstRoot).stateFile('ses_1');
    const second = persistenceFor(secondRoot).stateFile('ses_1');
    expect(first).not.toBe(second);
  });

  test('resolveSessionFailureStateFile defaults to the user temporary directory', () => {
    const file = resolveSessionFailureStateFile(projectRoot(), 'ses_1');
    const expectedName = `owflow-hook-state-${workspaceKey(projectRoot())}-ses_1.json`;
    expect(path.dirname(file)).toBe(getUserTemporaryDirectory());
    expect(path.basename(file)).toBe(expectedName);
  });

  test('sessionIDs are sanitized to a bounded [a-zA-Z0-9_-] segment', () => {
    expect(sanitizeSessionFailureStateID('ses_AbC-123_xyz')).toBe('ses_AbC-123_xyz');
    expect(sanitizeSessionFailureStateID('a/b\\c d:e')).toBe('a-b-c-d-e');
    expect(sanitizeSessionFailureStateID('../ses_1')).toBe('ses_1');
    expect(sanitizeSessionFailureStateID('a'.repeat(LONG_SESSION_ID_LENGTH))).toHaveLength(SESSION_ID_LENGTH_LIMIT);
    expect(sanitizeSessionFailureStateID('///')).toBe('session');
  });
});

describe('session-failure-state (persistence round-trip)', () => {
  test('saved counters reload from a fresh persistence instance', () => {
    const counters = {
      'tool.execute.after::/hooks/lint.sh': { count: 2, lastHint: 'fix the reported issues' },
      'tool.execute.before::/hooks/guard.sh': { count: 1 },
    };
    persistenceFor(projectRoot()).saveCounters('ses_1', counters);
    expect(persistenceFor(projectRoot()).loadCounters('ses_1')).toEqual(counters);
  });

  test('unknown sessions load empty counters', () => {
    expect(persistenceFor(projectRoot()).loadCounters('ses_missing')).toEqual({});
  });

  test('the on-disk document carries the versioned session state shape', () => {
    const persistence = persistenceFor(projectRoot());
    persistence.saveCounters('ses_1', { 'event::hook': { count: 3 } });
    const document: SessionFailureStateDocument = JSON.parse(fs.readFileSync(persistence.stateFile('ses_1'), 'utf8'));
    expect(document.version).toBe(1);
    expect(document.sessionID).toBe('ses_1');
    expect(document.counters).toEqual({ 'event::hook': { count: 3 } });
    expect(typeof document.updatedAt).toBe('number');
  });
});

describe('session-failure-state (atomic writes)', () => {
  test('saveCounters leaves no temporary files behind', () => {
    const persistence = persistenceFor(projectRoot());
    persistence.saveCounters('ses_1', { 'event::hook': { count: 1 } });
    expect(temporaryFiles()).toHaveLength(0);
    expect(fs.existsSync(persistence.stateFile('ses_1'))).toBe(true);
  });

  test('a symlinked state file is never followed or replaced', () => {
    const persistence = persistenceFor(projectRoot());
    const file = persistence.stateFile('ses_1');
    workspaceHarness.workspace().symlink('/outside/evil-target.json', file);

    persistence.saveCounters('ses_1', { 'event::hook': { count: 9 } });

    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(fs.existsSync('/outside/evil-target.json')).toBe(false);
    expect(temporaryFiles()).toHaveLength(0);
  });
});

describe('session-failure-state (best-effort fault tolerance)', () => {
  test('rename failures degrade to no-throw and clean up the temporary file', () => {
    seedMarkerFile();
    const persistence = persistenceFor(projectRoot());
    const file = persistence.stateFile('ses_1');
    const renameSpy = spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('EACCES: mock rename failure');
    });

    try {
      persistence.saveCounters('ses_1', { 'event::hook': { count: 1 } });
      expect(fs.existsSync(file)).toBe(false);
      expect(temporaryFiles()).toHaveLength(0);
    } finally {
      renameSpy.mockRestore();
    }
  });

  test('mkdir failures never escape the module', () => {
    const persistence = persistenceFor(projectRoot());
    const mkdirSpy = spyOn(fs, 'mkdirSync').mockImplementation(() => {
      throw new Error('EACCES: mock mkdir failure');
    });

    try {
      persistence.saveCounters('ses_1', { 'event::hook': { count: 1 } });
      expect(fs.existsSync(persistence.stateFile('ses_1'))).toBe(false);
    } finally {
      mkdirSpy.mockRestore();
    }
  });

  test('read and delete failures degrade to empty counters and no-throw', () => {
    const persistence = persistenceFor(projectRoot());
    const readSpy = spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('EACCES: mock read failure');
    });

    try {
      expect(persistence.loadCounters('ses_1')).toEqual({});
    } finally {
      readSpy.mockRestore();
    }

    persistence.deleteState('ses_missing');
  });
});

describe('session-failure-state (corrupt state tolerance)', () => {
  test('unparseable content loads as empty counters', () => {
    const root = path.join(stateDirectory(), 'corrupt-raw');
    expect(seedState(root, 'not-json{')).toEqual({});
  });

  test('wrong versions and shapes load as empty counters', () => {
    const arrayRoot = path.join(stateDirectory(), 'corrupt-array');
    const versionRoot = path.join(stateDirectory(), 'corrupt-version');
    const shapeRoot = path.join(stateDirectory(), 'corrupt-shape');
    expect(seedState(arrayRoot, '[]')).toEqual({});
    expect(seedState(versionRoot, '{"version":2,"sessionID":"ses_1","counters":{},"updatedAt":1}')).toEqual({});
    expect(seedState(shapeRoot, '{"version":1,"sessionID":"ses_1","updatedAt":1}')).toEqual({});
  });

  test('malformed counter entries are dropped while valid ones survive', () => {
    const root = path.join(stateDirectory(), 'corrupt-counters');
    const content = JSON.stringify({
      version: 1,
      sessionID: 'ses_1',
      counters: {
        'event::hook': { count: 2, lastHint: 'keep me' },
        negative: { count: -1 },
        textual: { count: 'many' },
        hinted: { count: 1, lastHint: 5 },
        scalar: 'not-a-counter',
      },
      updatedAt: 1,
    });
    expect(seedState(root, content)).toEqual({ 'event::hook': { count: 2, lastHint: 'keep me' } });
  });

  test('documents written for a different sessionID load as empty counters', () => {
    const longID = 'x'.repeat(COLLIDING_SESSION_ID_LENGTH);
    const persistence = persistenceFor(path.join(stateDirectory(), 'colliding'));
    persistence.saveCounters(longID, { 'event::hook': { count: 4 } });

    expect(persistence.stateFile(`${longID}y`)).toBe(persistence.stateFile(longID));
    expect(persistence.loadCounters(`${longID}y`)).toEqual({});
    expect(persistence.loadCounters(longID)).toEqual({ 'event::hook': { count: 4 } });
  });
});

describe('session-failure-state (tracker hydration)', () => {
  test('counters and last hints survive into a fresh tracker instance', () => {
    const persistence = persistenceFor(projectRoot());
    const first = new HookFailureTracker({ persistence });
    expect(first.recordFailure(lintEntry, 'attempt 1 hint')).toBe(1);
    expect(first.recordFailure(lintEntry, 'attempt 2 hint')).toBe(SECOND_ATTEMPT);

    const file = persistence.stateFile('ses_1');
    expect(fs.existsSync(file)).toBe(true);
    const document: SessionFailureStateDocument = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(document.counters[TRACKER_COUNTER_KEY]).toEqual({ count: SECOND_ATTEMPT, lastHint: 'attempt 2 hint' });

    const second = new HookFailureTracker({ persistence: persistenceFor(projectRoot()) });
    expect(second.getCount(lintEntry)).toBe(SECOND_ATTEMPT);
    expect(second.getLastHint(lintEntry)).toBe('attempt 2 hint');
    expect(second.recordFailure(lintEntry, 'attempt 3 hint')).toBe(THIRD_ATTEMPT);
  });

  test('a clean run deletes the session state file', () => {
    const persistence = persistenceFor(projectRoot());
    const tracker = new HookFailureTracker({ persistence });
    tracker.recordFailure(lintEntry, 'hint');
    const file = persistence.stateFile('ses_1');
    expect(fs.existsSync(file)).toBe(true);

    tracker.recordSuccess(lintEntry);

    expect(fs.existsSync(file)).toBe(false);
    expect(tracker.getCount(lintEntry)).toBe(0);
  });
});

describe('session-failure-state (tracker session scoping)', () => {
  test('clearSession removes only the target session state file', () => {
    const persistence = persistenceFor(projectRoot());
    const tracker = new HookFailureTracker({ persistence });
    tracker.recordFailure(lintEntry, 'hint');
    tracker.recordFailure({ ...lintEntry, sessionID: 'ses_2' }, 'hint');
    const firstFile = persistence.stateFile('ses_1');
    const secondFile = persistence.stateFile('ses_2');

    tracker.clearSession('ses_1');

    expect(fs.existsSync(firstFile)).toBe(false);
    expect(fs.existsSync(secondFile)).toBe(true);
    const revived = new HookFailureTracker({ persistence: persistenceFor(projectRoot()) });
    expect(revived.getCount(lintEntry)).toBe(0);
    expect(revived.getCount({ ...lintEntry, sessionID: 'ses_2' })).toBe(1);
  });

  test('global entries are never persisted', () => {
    seedMarkerFile();
    const tracker = new HookFailureTracker({ persistence: persistenceFor(projectRoot()) });
    tracker.recordFailure({ event: HookEventName.ToolExecuteBefore, checkKey: '/hooks/guard.sh', sessionID: undefined }, 'global hint');
    tracker.recordFailure({ event: HookEventName.ToolExecuteBefore, checkKey: '/hooks/guard.sh', sessionID: '' }, 'global hint');

    const fileNames = fs.readdirSync(stateDirectory());
    const stateFiles = fileNames.filter((entry) => entry.startsWith(STATE_FILE_PREFIX));
    expect(stateFiles).toHaveLength(0);
  });
});
