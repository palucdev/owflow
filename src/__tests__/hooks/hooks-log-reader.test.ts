import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_LOG_TAIL_READ_BYTES,
  readHookLogRecords,
  readHookStatusSnapshot,
  readSessionHookLogs,
  readSessionLatestLogs,
} from '../../hooks/hooks-log-reader.js';
import { HookEventName, HookRunState, type HookRunLogRecord, type HookStatusSnapshot } from '../../types/hook-types.js';
import { createVirtualFsHarness } from '../fixtures/virtual-fs.js';

const SINCE_OFFSET_MS = 1500;
const FAR_FUTURE_TIMESTAMP_MS = 10_000;
const EXPECTED_SES1_LATEST_COUNT = 2;
const NULL_VALUE: null = JSON.parse('null');
const PADDING_KILOBYTES = 260;
const BYTES_PER_KILOBYTE = 1024;
const CUSTOM_MAX_RECORDS = 1;
const TAIL_RECORD_COUNT = 2;
const DIRECTORY_MARKER_CONTENT = 'directory marker';

const workspaceHarness = createVirtualFsHarness('hooks-log-reader');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

const makeRecord = (overrides: Partial<HookRunLogRecord> = {}): HookRunLogRecord => ({
  version: 1,
  runId: 'tool.execute.before#1',
  pid: 1,
  workspace: '/workspace',
  event: HookEventName.ToolExecuteBefore,
  hook: '/hook1.sh',
  name: 'tool-execute-before',
  sessionID: 'ses_1',
  startedAt: 1000,
  finishedAt: 1050,
  durationMs: 50,
  status: HookRunState.SUCCESS,
  ...overrides,
});

interface SessionFixture {
  records: HookRunLogRecord[];
  recordA1: HookRunLogRecord;
  recordA2: HookRunLogRecord;
  recordB1: HookRunLogRecord;
  recordOther: HookRunLogRecord;
  recordNoSession: HookRunLogRecord;
}

const buildSessionFixture = (root: string): SessionFixture => {
  const recordA1 = makeRecord({ workspace: root, runId: 'tool.execute.before#1' });
  const recordA2 = makeRecord({ workspace: root, runId: 'tool.execute.before#2', startedAt: 2000, finishedAt: 2050 });
  const recordB1 = makeRecord({
    workspace: root,
    runId: 'chat.message#1',
    event: HookEventName.ChatMessage,
    hook: '/hook2.sh',
    name: 'chat-message',
    startedAt: 2500,
    finishedAt: 2550,
    status: HookRunState.FAILURE,
  });
  const recordOther = makeRecord({
    workspace: root,
    runId: 'tool.execute.before#3',
    sessionID: 'ses_2',
    startedAt: 3000,
    finishedAt: 3050,
    status: HookRunState.FAILURE,
  });
  const recordNoSession = makeRecord({
    workspace: root,
    runId: 'config#1',
    event: HookEventName.Config,
    hook: '/hook3.sh',
    name: 'config',
    sessionID: undefined,
    startedAt: 4000,
    finishedAt: 4050,
  });
  return {
    records: [recordA1, recordA2, recordB1, recordOther, recordNoSession],
    recordA1,
    recordA2,
    recordB1,
    recordOther,
    recordNoSession,
  };
};

describe('hooks-log-reader (status snapshot)', () => {
  test('readHookStatusSnapshot handles missing, invalid, symlinks, directories, and valid files', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'status-snapshot');
    const statusFile = path.join(root, 'status.json');

    // Missing
    expect(readHookStatusSnapshot(statusFile)).toEqual({ kind: 'missing' });

    // Directory (a seeded child makes the path a derived directory)
    workspace.write(path.join(root, 'status-dir', 'child.txt'), DIRECTORY_MARKER_CONTENT);
    expect(readHookStatusSnapshot(path.join(root, 'status-dir'))).toEqual({ kind: 'invalid' });

    // Corrupt JSON
    workspace.write(statusFile, '{bad');
    expect(readHookStatusSnapshot(statusFile)).toEqual({ kind: 'invalid' });

    // Invalid schema: version !== 1
    workspace.write(statusFile, JSON.stringify({ version: 2, hooks: {} }));
    expect(readHookStatusSnapshot(statusFile)).toEqual({ kind: 'invalid' });

    // Invalid schema: hooks is null or not an object
    workspace.write(statusFile, JSON.stringify({ version: 1, hooks: NULL_VALUE }));
    expect(readHookStatusSnapshot(statusFile)).toEqual({ kind: 'invalid' });
    workspace.write(statusFile, JSON.stringify({ version: 1, hooks: 'bad' }));
    expect(readHookStatusSnapshot(statusFile)).toEqual({ kind: 'invalid' });

    // Valid
    const validSnapshot: HookStatusSnapshot = {
      version: 1,
      pid: 1234,
      workspace: root,
      updatedAt: 1000,
      hooks: {},
    };
    workspace.write(statusFile, JSON.stringify(validSnapshot));
    expect(readHookStatusSnapshot(statusFile)).toEqual({ kind: 'ok', snapshot: validSnapshot });

    // Symlink
    workspace.symlink(statusFile, path.join(root, 'sym-status.json'));
    expect(readHookStatusSnapshot(path.join(root, 'sym-status.json'))).toEqual({ kind: 'invalid' });
  });
});

describe('hooks-log-reader (log records)', () => {
  test('readHookLogRecords handles missing, invalid, symlinks, and lines skipping', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'log-records');
    const logFile = path.join(root, 'logs.jsonl');

    // Missing
    expect(readHookLogRecords(logFile)).toEqual({ kind: 'missing' });

    // Directory
    const directoryPath = path.join(root, 'log-dir');
    workspace.write(path.join(directoryPath, 'child.txt'), DIRECTORY_MARKER_CONTENT);
    expect(readHookLogRecords(directoryPath)).toEqual({ kind: 'invalid' });

    // Malformed JSON and empty lines
    workspace.write(logFile, '{bad\n\n  \n');
    expect(readHookLogRecords(logFile)).toEqual({ kind: 'ok', records: [], truncated: false });

    // Valid records
    const record = makeRecord({ workspace: root });
    workspace.write(logFile, `${JSON.stringify(record)}\n`);
    expect(readHookLogRecords(logFile)).toEqual({ kind: 'ok', records: [record], truncated: false });

    // Symlink
    const symLog = path.join(root, 'sym-log.jsonl');
    workspace.symlink(logFile, symLog);
    expect(readHookLogRecords(symLog)).toEqual({ kind: 'invalid' });
  });
});

describe('hooks-log-reader (session retrieval)', () => {
  test('readSessionLatestLogs returns the latest record per event for a session', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'latest-per-event');
    const logFile = path.join(root, 'test-logs.jsonl');
    const fixture = buildSessionFixture(root);
    workspace.write(logFile, fixture.records.map((record) => JSON.stringify(record)).join('\n') + '\n');

    // readSessionLatestLogs returns latest record per event for ses_1
    const ses1Logs = readSessionLatestLogs(logFile, 'ses_1');
    expect(ses1Logs.size).toBe(EXPECTED_SES1_LATEST_COUNT);
    expect(ses1Logs.get(HookEventName.ToolExecuteBefore)).toEqual(fixture.recordA2);
    expect(ses1Logs.get(HookEventName.ChatMessage)).toEqual(fixture.recordB1);

    // ses_2 only has recordOther
    const ses2Logs = readSessionLatestLogs(logFile, 'ses_2');
    expect(ses2Logs.size).toBe(1);
    expect(ses2Logs.get(HookEventName.ToolExecuteBefore)).toEqual(fixture.recordOther);
  });

  test('readSessionHookLogs filters by session, event, and since, and returns all matching records', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'session-filters');
    const logFile = path.join(root, 'session-logs.jsonl');
    const fixture = buildSessionFixture(root);
    workspace.write(logFile, fixture.records.map((record) => JSON.stringify(record)).join('\n') + '\n');

    expect(readSessionHookLogs({ file: logFile, event: HookEventName.ToolExecuteBefore, since: 0, sessionID: 'ses_1' })).toEqual([
      fixture.recordA1,
      fixture.recordA2,
    ]);
    // since filter must be respected even when sessionID matches
    expect(readSessionHookLogs({ file: logFile, event: HookEventName.ToolExecuteBefore, since: SINCE_OFFSET_MS, sessionID: 'ses_1' })).toEqual([
      fixture.recordA2,
    ]);
    expect(readSessionHookLogs({ file: logFile, event: HookEventName.ToolExecuteBefore, since: 0, sessionID: 'ses_2' })).toEqual([
      fixture.recordOther,
    ]);
    expect(readSessionHookLogs({ file: logFile, event: HookEventName.Config })).toEqual([fixture.recordNoSession]);
    expect(readSessionHookLogs({ file: logFile, event: HookEventName.Config, since: FAR_FUTURE_TIMESTAMP_MS })).toEqual([]);
  });

  test('readSessionLatestLogs and readSessionHookLogs handle missing or invalid files', () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'missing-invalid');
    const logFile = path.join(root, 'missing.jsonl');

    expect(readSessionLatestLogs(logFile, 'ses_1')).toEqual(new Map());
    expect(readSessionLatestLogs(logFile, '')).toEqual(new Map());
    expect(readSessionHookLogs({ file: logFile, event: HookEventName.ToolExecuteBefore })).toEqual([]);
  });
});

describe('hooks-log-reader (caching)', () => {
  test('readHookLogRecords and readHookStatusSnapshot return cached results when mtime and size are unchanged', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'caching');
    const logFile = path.join(root, 'cached-log.jsonl');
    const record = makeRecord({ workspace: root, hook: '/hook.sh' });
    workspace.write(logFile, `${JSON.stringify(record)}\n`);

    const firstRead = readHookLogRecords(logFile);
    const secondRead = readHookLogRecords(logFile);
    expect(firstRead).toBe(secondRead);

    const statusFile = path.join(root, 'cached-status.json');
    workspace.write(statusFile, JSON.stringify({ version: 1, pid: 1, workspace: root, updatedAt: 100, hooks: {} }));
    const firstStatus = readHookStatusSnapshot(statusFile);
    const secondStatus = readHookStatusSnapshot(statusFile);
    expect(firstStatus).toBe(secondStatus);
  });
});

describe('hooks-log-reader (tail slice)', () => {
  test('readHookLogRecords returns empty and small non-truncated files unchanged', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'small-files');
    const logFile = path.join(root, 'tail-test.jsonl');

    // Empty file
    workspace.write(logFile, '');
    expect(readHookLogRecords(logFile)).toEqual({ kind: 'ok', records: [], truncated: false });

    // File smaller than MAX_LOG_TAIL_READ_BYTES
    const recordA = makeRecord({ workspace: root });
    const recordB = makeRecord({ workspace: root, runId: 'tool.execute.before#2', startedAt: 2000, finishedAt: 2050 });
    workspace.write(logFile, `${JSON.stringify(recordA)}\n${JSON.stringify(recordB)}\n`);
    expect(readHookLogRecords(logFile)).toEqual({ kind: 'ok', records: [recordA, recordB], truncated: false });
  });

  test('readHookLogRecords bounds reads to the max tail slice and drops a leading partial line', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'large-tail');
    const largeLogFile = path.join(root, 'large-tail.jsonl');
    const oldRecord = makeRecord({ workspace: root, runId: 'tool.execute.before#old', startedAt: 500, finishedAt: 550 });
    const oldLine = JSON.stringify(oldRecord) + '\n';
    const padding = oldLine.repeat(Math.ceil((PADDING_KILOBYTES * BYTES_PER_KILOBYTE) / oldLine.length));
    const splitLineFragment = '{"version":1,"event":"truncated-before-slice"';
    const trailingRecord1 = makeRecord({ workspace: root, runId: 'tool.execute.before#tail1', startedAt: 10_000, finishedAt: 10_050 });
    const trailingRecord2 = makeRecord({ workspace: root, runId: 'tool.execute.before#tail2', startedAt: 11_000, finishedAt: 11_050 });
    workspace.write(
      largeLogFile,
      padding + splitLineFragment + '\n' + JSON.stringify(trailingRecord1) + '\n' + JSON.stringify(trailingRecord2) + '\n',
    );

    const largeStat = fs.statSync(largeLogFile);
    expect(largeStat.size).toBeGreaterThan(MAX_LOG_TAIL_READ_BYTES);

    const largeResult = readHookLogRecords(largeLogFile);
    expect(largeResult.kind).toBe('ok');
    if (largeResult.kind !== 'ok') throw new Error('unreachable');
    expect(largeResult.truncated).toBe(true);
    expect(largeResult.records.slice(-TAIL_RECORD_COUNT)).toEqual([trailingRecord1, trailingRecord2]);
  });

  test('readHookLogRecords trims output to a custom maxRecords count', () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'custom-max');
    const customMaxFile = path.join(root, 'custom-max.jsonl');
    const recordA = makeRecord({ workspace: root });
    const recordB = makeRecord({ workspace: root, runId: 'tool.execute.before#2', startedAt: 2000, finishedAt: 2050 });
    workspace.write(customMaxFile, `${JSON.stringify(recordA)}\n${JSON.stringify(recordB)}\n`);

    const trimmedResult = readHookLogRecords(customMaxFile, CUSTOM_MAX_RECORDS);
    expect(trimmedResult.kind).toBe('ok');
    if (trimmedResult.kind !== 'ok') throw new Error('unreachable');
    expect(trimmedResult.records).toHaveLength(CUSTOM_MAX_RECORDS);
    expect(trimmedResult.records[0]).toEqual(recordB);
  });
});
