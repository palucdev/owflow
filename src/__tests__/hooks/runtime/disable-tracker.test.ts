import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { HookDisableTracker } from '../../../hooks/runtime/disable-tracker.js';
import { createVirtualFsHarness, disableDocumentContent } from '../../fixtures/virtual-fs.js';

const STEM = 'tool-execute-before';
const OTHER_STEM = 'chat-message';
const SESSION_A = 'ses_A';
const SESSION_B = 'ses_B';
const GLOBAL_SCOPE = 'global';
const NULL_VALUE: null = JSON.parse('null');
const SECOND_REPARSE_CALL_COUNT = 2;

const workspaceHarness = createVirtualFsHarness('disable-tracker');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

describe('disable-tracker (fail-safe decode)', () => {
  test('should treat a missing disable file as nothing disabled', () => {
    const { temporaryDirectory } = workspaceHarness.workspace();
    const tracker = new HookDisableTracker({ file: path.join(temporaryDirectory, 'absent-disabled.json') });
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
    expect(tracker.isDisabled({ stem: STEM })).toBe(false);
  });

  test('should treat a corrupt or version-mismatched disable file as nothing disabled', () => {
    const { temporaryDirectory } = workspaceHarness.workspace();
    const corruptFile = path.join(temporaryDirectory, 'corrupt.json');
    fs.writeFileSync(corruptFile, '{bad');
    const corruptTracker = new HookDisableTracker({ file: corruptFile });
    expect(corruptTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);

    const mismatchedFile = path.join(temporaryDirectory, 'version-mismatch.json');
    fs.writeFileSync(mismatchedFile, JSON.stringify({ version: 2, disables: { [STEM]: [SESSION_A] } }));
    const mismatchedTracker = new HookDisableTracker({ file: mismatchedFile });
    expect(mismatchedTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);

    const nonObjectFile = path.join(temporaryDirectory, 'non-object.json');
    fs.writeFileSync(nonObjectFile, JSON.stringify({ version: 1, disables: NULL_VALUE }));
    const nonObjectTracker = new HookDisableTracker({ file: nonObjectFile });
    expect(nonObjectTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);

    const nonArrayFile = path.join(temporaryDirectory, 'non-array.json');
    fs.writeFileSync(nonArrayFile, JSON.stringify({ version: 1, disables: { [STEM]: 'not-a-list' } }));
    const nonArrayTracker = new HookDisableTracker({ file: nonArrayFile });
    expect(nonArrayTracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
  });

  test('should treat a symlinked disable file as nothing disabled', () => {
    const workspace = workspaceHarness.workspace();
    const realFile = path.join(workspace.temporaryDirectory, 'real-disabled.json');
    fs.writeFileSync(realFile, disableDocumentContent({ [STEM]: [SESSION_A] }));
    const linkFile = path.join(workspace.temporaryDirectory, 'linked-disabled.json');
    workspace.symlink(realFile, linkFile);

    const tracker = new HookDisableTracker({ file: linkFile });
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
  });
});

describe('disable-tracker (stem and scope keying)', () => {
  test('should key disables by stem and session with global as a distinct non-wildcard scope', () => {
    const { temporaryDirectory } = workspaceHarness.workspace();
    const disableFile = path.join(temporaryDirectory, 'keyed-disabled.json');
    fs.writeFileSync(disableFile, disableDocumentContent({ [STEM]: [SESSION_A] }));
    const tracker = new HookDisableTracker({ file: disableFile });

    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(true);
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_B })).toBe(false);
    expect(tracker.isDisabled({ stem: OTHER_STEM, sessionID: SESSION_A })).toBe(false);
    // No sessionID resolves the 'global' scope, which a session-slot entry never matches.
    expect(tracker.isDisabled({ stem: STEM })).toBe(false);

    // Every virtual write bumps mtimeMs monotonically, so the (mtimeMs, size) gate observes each rewrite.
    fs.writeFileSync(disableFile, disableDocumentContent({ [STEM]: [GLOBAL_SCOPE] }));
    expect(tracker.isDisabled({ stem: STEM })).toBe(true);
    // A 'global'-scoped entry never disables a dispatch carrying a sessionID.
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
  });
});

describe('disable-tracker (cache refresh and gate)', () => {
  test('should refresh the cache on file change and clear on entry removal', () => {
    const { temporaryDirectory } = workspaceHarness.workspace();
    const disableFile = path.join(temporaryDirectory, 'refresh-disabled.json');
    fs.writeFileSync(disableFile, disableDocumentContent({ [STEM]: [SESSION_A] }));
    const tracker = new HookDisableTracker({ file: disableFile });
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(true);

    // spyOn over the installed virtual spy returns that same spy, so the window
    // starts at mockClear; afterEach mock.restore() uninstalls it again.
    const readSpy = spyOn(fs, 'readFileSync');
    readSpy.mockClear();

    fs.writeFileSync(disableFile, disableDocumentContent({}));
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
    expect(readSpy).toHaveBeenCalledTimes(1);

    // Unchanged mtime+size keeps the stat-gated cache: no re-read on the second lookup.
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(false);
    expect(readSpy).toHaveBeenCalledTimes(1);

    fs.writeFileSync(disableFile, disableDocumentContent({ [STEM]: [SESSION_A] }));
    expect(tracker.isDisabled({ stem: STEM, sessionID: SESSION_A })).toBe(true);
    expect(readSpy).toHaveBeenCalledTimes(SECOND_REPARSE_CALL_COUNT);
  });
});
