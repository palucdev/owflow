import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HookDisableTracker } from '../../../hooks/runtime/disable-tracker.js';
import { isSymlinkCreationSupported } from '../../fixtures/hooks/platform-support.js';
import { writeDisableFile } from '../../tui/bridge-files.js';

const STEM = 'tool-execute-before';
const OTHER_STEM = 'chat-message';
const SESSION_A = 'ses_A';
const SESSION_B = 'ses_B';
const GLOBAL_SCOPE = 'global';
const NULL_VALUE: null = JSON.parse('null');
const SECOND_REPARSE_CALL_COUNT = 2;
// Distinct stamped mtimes force the mtimeMs+size cache gate to observe every rewrite
// deterministically, even when two writes land in the same filesystem tick.
const STAMP_FIRST_MS = 1_700_000_000_000;
const STAMP_SECOND_MS = 1_700_000_001_000;
const STAMP_THIRD_MS = 1_700_000_002_000;

const scratch: { current: string } = { current: '' };

beforeEach(() => {
  scratch.current = fs.mkdtempSync(path.join(os.tmpdir(), 'owflow-disable-tracker-test-'));
});

afterEach(() => {
  fs.rmSync(scratch.current, { recursive: true, force: true });
});

interface StampedDisableWrite {
  readonly file: string;
  readonly disables: Record<string, readonly string[]>;
  readonly stampMs: number;
}

const writeDisableFileStamped = (write: StampedDisableWrite): void => {
  writeDisableFile(write.file, write.disables);
  fs.utimesSync(write.file, new Date(write.stampMs), new Date(write.stampMs));
};

describe('disable-tracker (fail-safe decode)', () => {
  test('should treat a missing disable file as nothing disabled', () => {
    const tracker = new HookDisableTracker({ file: path.join(scratch.current, 'absent-disabled.json') });
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
    expect(tracker.isDisabled({ stem: STEM })).toBe(false);
  });

  test('should treat a corrupt or version-mismatched disable file as nothing disabled', () => {
    const corruptFile = path.join(scratch.current, 'corrupt.json');
    fs.writeFileSync(corruptFile, '{bad');
    const corruptTracker = new HookDisableTracker({ file: corruptFile });
    expect(corruptTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);

    const mismatchedFile = path.join(scratch.current, 'version-mismatch.json');
    fs.writeFileSync(mismatchedFile, JSON.stringify({ version: 2, disables: { [STEM]: [SESSION_A] } }));
    const mismatchedTracker = new HookDisableTracker({ file: mismatchedFile });
    expect(mismatchedTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);

    const nonObjectFile = path.join(scratch.current, 'non-object.json');
    fs.writeFileSync(nonObjectFile, JSON.stringify({ version: 1, disables: NULL_VALUE }));
    const nonObjectTracker = new HookDisableTracker({ file: nonObjectFile });
    expect(nonObjectTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);

    const nonArrayFile = path.join(scratch.current, 'non-array.json');
    fs.writeFileSync(nonArrayFile, JSON.stringify({ version: 1, disables: { [STEM]: 'not-a-list' } }));
    const nonArrayTracker = new HookDisableTracker({ file: nonArrayFile });
    expect(nonArrayTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
  });

  test.skipIf(!isSymlinkCreationSupported)('should treat a symlinked disable file as nothing disabled', () => {
    const realFile = path.join(scratch.current, 'real-disabled.json');
    writeDisableFileStamped({ file: realFile, disables: { [STEM]: [SESSION_A] }, stampMs: STAMP_FIRST_MS });
    const linkFile = path.join(scratch.current, 'linked-disabled.json');
    fs.symlinkSync(realFile, linkFile);

    const tracker = new HookDisableTracker({ file: linkFile });
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
  });
});

describe('disable-tracker (stem and scope keying)', () => {
  test('should key disables by stem and session with global as a distinct non-wildcard scope', () => {
    const disableFile = path.join(scratch.current, 'keyed-disabled.json');
    writeDisableFileStamped({ file: disableFile, disables: { [STEM]: [SESSION_A] }, stampMs: STAMP_FIRST_MS });
    const tracker = new HookDisableTracker({ file: disableFile });

    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(true);
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_B })).toBe(false);
    expect(tracker.isDisabled({ stem: OTHER_STEM, sessionID: SESSION_A })).toBe(false);
    // No sessionID resolves the 'global' scope, which a session-slot entry never matches.
    expect(tracker.isDisabled({ stem: STEM })).toBe(false);

    writeDisableFileStamped({ file: disableFile, disables: { [STEM]: [GLOBAL_SCOPE] }, stampMs: STAMP_SECOND_MS });
    expect(tracker.isDisabled({ stem: STEM })).toBe(true);
    // A 'global'-scoped entry never disables a dispatch carrying a sessionID.
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
  });
});

describe('disable-tracker (mirror refresh and cache)', () => {
  test('should refresh the mirror on file change and clear on entry removal', () => {
    const disableFile = path.join(scratch.current, 'refresh-disabled.json');
    writeDisableFileStamped({ file: disableFile, disables: { [STEM]: [SESSION_A] }, stampMs: STAMP_FIRST_MS });
    const tracker = new HookDisableTracker({ file: disableFile });
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(true);

    const readSpy = spyOn(fs, 'readFileSync');
    try {
      writeDisableFileStamped({ file: disableFile, disables: {}, stampMs: STAMP_SECOND_MS });
      expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
      expect(readSpy).toHaveBeenCalledTimes(1);

      // Unchanged mtime+size keeps the stat-gated cache: no re-read on the second lookup.
      expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
      expect(readSpy).toHaveBeenCalledTimes(1);

      writeDisableFileStamped({ file: disableFile, disables: { [STEM]: [SESSION_A] }, stampMs: STAMP_THIRD_MS });
      expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(true);
      expect(readSpy).toHaveBeenCalledTimes(SECOND_REPARSE_CALL_COUNT);
    } finally {
      readSpy.mockRestore();
    }
  });
});
