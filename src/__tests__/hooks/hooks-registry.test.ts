import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { scanHooks } from '../../hooks/hooks-registry.js';
import {
  DISPATCHABLE_EVENTS,
  EXCLUDED_EVENT_NAMES,
  HOOK_EVENT_NAMES,
  HOST_EVENT_NAMES,
  HookDigestMode,
  HookEventName,
  HostEventName,
} from '../../types/hook-types.js';
import { createVirtualFsHarness } from '../fixtures/virtual-fs.js';

const EXPECTED_DISPATCHABLE_EVENTS = 16;
const EXPECTED_HOST_EVENTS = 32;
const EXPECTED_HOOK_EVENTS = 48;
const EXPECTED_INVALID_ENTRY_COUNT = 7;
const NULL_VALUE: null = JSON.parse('null');

const workspaceHarness = createVirtualFsHarness('hooks-registry');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

const resolveBash = (command: string): string | null => (command === 'bash' ? '/bin/bash' : NULL_VALUE);

test('event tables pin 16 lifecycle events, 32 host events, and 5 excluded names', () => {
  expect(DISPATCHABLE_EVENTS).toHaveLength(EXPECTED_DISPATCHABLE_EVENTS);
  expect(HOST_EVENT_NAMES).toHaveLength(EXPECTED_HOST_EVENTS);
  expect(HOOK_EVENT_NAMES).toHaveLength(EXPECTED_HOOK_EVENTS);
  expect(EXCLUDED_EVENT_NAMES).toEqual(['permission.ask', 'tool', 'auth', 'provider', 'experimental.provider.small_model']);
});

test('scanHooks validates directory existence and directory type', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'anchor-validation');
  const missing = path.join(root, 'absent');
  expect(scanHooks(missing)).toEqual({ entries: [], failures: [], retryConfig: { retries: {} } });

  const notDirectory = path.join(root, 'file-anchor');
  fs.writeFileSync(notDirectory, 'x');
  expect(() => scanHooks(notDirectory)).toThrow(/1 invalid entry.*the hooks anchor exists but is not a directory/s);
  expect(scanHooks(notDirectory, { mode: HookDigestMode.Report }).failures).toHaveLength(1);
});

test('scanHooks discovers valid hook scripts and resolves interpreters', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'discovery');
  const hooksDirectory = path.join(root, '.owflow', 'hooks');
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'session-idle.ps1'), '');

  const valid = scanHooks(hooksDirectory, { which: resolveBash });
  expect(valid.failures).toEqual([]);
  expect(valid.entries).toEqual([
    {
      path: path.join(hooksDirectory, 'session-idle.ps1'),
      event: HostEventName.SessionIdle,
      interpreter: { expected: 'pwsh', available: false },
      status: 'will-fail-closed',
    },
    {
      path: path.join(hooksDirectory, 'tool-execute-before.sh'),
      event: HookEventName.ToolExecuteBefore,
      interpreter: { expected: 'bash', available: true, resolved: '/bin/bash' },
      status: 'registered',
    },
  ]);
});

test('scanHooks correctly maps hyphenated host events like installation.update-available', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'hyphenated');
  const hooksDirectory = path.join(root, '.owflow', 'hooks');
  fs.writeFileSync(path.join(hooksDirectory, 'installation-update-available.sh'), '');

  const valid = scanHooks(hooksDirectory, { which: resolveBash });
  expect(valid.failures).toEqual([]);
  expect(valid.entries).toEqual([
    {
      path: path.join(hooksDirectory, 'installation-update-available.sh'),
      event: HostEventName.InstallationUpdateAvailable,
      interpreter: { expected: 'bash', available: true, resolved: '/bin/bash' },
      status: 'registered',
    },
  ]);
});

test('scanHooks flags invalid files, extensions, stems, excluded/unknown events, and duplicates', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'invalid-entries');
  const hooksDirectory = path.join(root, '.owflow', 'hooks');
  fs.writeFileSync(path.join(hooksDirectory, 'session-idle.ps1'), '');

  // A seeded child makes subdir a derived directory entry that fails the
  // regular-file check.
  fs.writeFileSync(path.join(hooksDirectory, 'subdir', 'nested.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'invalid.txt'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'Bad_Name.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'permission-ask.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'unknown-event.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.ps1'), '');

  expect(() => scanHooks(hooksDirectory)).toThrow(/7 invalid entries/);
  expect(() => scanHooks(hooksDirectory)).toThrow(
    /User hooks are bypassed until the hooks directory validates; the built-in destructive-command guard remains active/,
  );
  const report = scanHooks(hooksDirectory, { mode: HookDigestMode.Report });
  expect(report.entries.map((entry) => entry.event)).toEqual([HostEventName.SessionIdle]);
  expect(report.failures).toHaveLength(EXPECTED_INVALID_ENTRY_COUNT);
});

test('scanHooks silently ignores OS and editor noise (.DS_Store, README.md, thumbs.db, editor swap files)', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'os-noise');
  const hooksDirectory = path.join(root, '.owflow', 'hooks');
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, '.DS_Store'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'README.md'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'Thumbs.db'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'desktop.ini'), '');
  fs.writeFileSync(path.join(hooksDirectory, '.gitkeep'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'tool.sh~'), '');
  fs.writeFileSync(path.join(hooksDirectory, '.tool.sh.swp'), '');

  const scan = scanHooks(hooksDirectory, { which: resolveBash });
  expect(scan.failures).toEqual([]);
  expect(scan.entries).toHaveLength(1);
  expect(scan.entries[0]!.event).toBe(HookEventName.ToolExecuteBefore);
});

test('scanHooks admits hooks.json as the retry configuration file without registering a hook entry', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'config-admission');
  const hooksDirectory = path.join(root, '.owflow', 'hooks');
  fs.writeFileSync(path.join(hooksDirectory, 'hooks.json'), '{"retries": {"tool.execute.after": 1, "tool.execute.before": 0}}');
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');

  const scan = scanHooks(hooksDirectory, { which: resolveBash });
  expect(scan.failures).toEqual([]);
  expect(scan.entries).toHaveLength(1);
  expect(scan.entries[0]!.event).toBe(HookEventName.ToolExecuteBefore);
  expect(scan.retryConfig).toEqual({ retries: { 'tool.execute.after': 1, 'tool.execute.before': 0 } });
});

test('scanHooks still rejects non-config json files as unroutable and keeps default retries', () => {
  const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'config-impostors');
  const hooksDirectory = path.join(root, '.owflow', 'hooks');
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');
  fs.writeFileSync(path.join(hooksDirectory, 'other.json'), '{"retries": {"tool.execute.after": 9}}');
  fs.writeFileSync(path.join(hooksDirectory, 'Hooks.json'), '{"retries": {"tool.execute.after": 9}}');

  expect(() => scanHooks(hooksDirectory)).toThrow(/2 invalid entries/);
  const report = scanHooks(hooksDirectory, { mode: HookDigestMode.Report, which: resolveBash });
  expect(report.entries).toHaveLength(1);
  expect(report.failures.map((failure) => failure.error)).toEqual([
    'extension ".json" is not routable (expected .sh or .ps1)',
    'extension ".json" is not routable (expected .sh or .ps1)',
  ]);
  expect(report.retryConfig).toEqual({ retries: {} });
});
