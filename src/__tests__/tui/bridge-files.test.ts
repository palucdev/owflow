import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeDisableFile, writeStatusSnapshot } from './bridge-files.js';

const SNAPSHOT_STARTED_AT_MS = 100;

const scratch: { current: string } = { current: '' };

beforeEach(() => {
  scratch.current = fs.mkdtempSync(path.join(os.tmpdir(), 'owflow-bridge-files-test-'));
});

afterEach(() => {
  fs.rmSync(scratch.current, { recursive: true, force: true });
});

const readJsonFile = (filePath: string): Record<string, unknown> => JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;

test('should write the pinned disable-file schema for a stem and scope', () => {
  const disableFile = path.join(scratch.current, 'disabled.json');
  writeDisableFile(disableFile, { 'tool-execute-before': ['ses_x'] });
  expect(readJsonFile(disableFile)).toEqual({ version: 1, disables: { 'tool-execute-before': ['ses_x'] } });
});

test('should keep writing the version-1 status snapshot shape after the extraction', () => {
  const statusFile = path.join(scratch.current, 'status.json');
  writeStatusSnapshot(statusFile, { event: 'tool.execute.before', status: 'pending', startedAt: SNAPSHOT_STARTED_AT_MS });
  expect(readJsonFile(statusFile)).toEqual({
    version: 1,
    pid: 1,
    workspace: '',
    updatedAt: SNAPSHOT_STARTED_AT_MS,
    hooks: { 'tool.execute.before': { status: 'pending', startedAt: SNAPSHOT_STARTED_AT_MS } },
  });
});
