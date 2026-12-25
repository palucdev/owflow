import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TOOL_RETRIES,
  EMPTY_HOOK_RETRY_CONFIG,
  HOOKS_CONFIG_FILENAME,
  loadHookRetryConfig,
  resolveMaxAttempts,
} from '../../hooks/hooks-config.js';
import { scanHooks } from '../../hooks/hooks-registry.js';
import { MAX_HOOK_FAILURES } from '../../hooks/runtime/failure-policy.js';
import { HookDigestMode, HookEventName, HostEventName } from '../../types/hook-types.js';
import { createVirtualFsHarness } from '../fixtures/virtual-fs.js';

const NULL_VALUE: null = JSON.parse('null');
const BEFORE_RETRIES_OVERRIDE = 5;

const workspaceHarness = createVirtualFsHarness('hooks-config');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

const configDirectory = (): string => workspaceHarness.workspace().hooksDirectory;

const configPath = (): string => path.join(configDirectory(), HOOKS_CONFIG_FILENAME);

const writeConfig = (content: string): void => {
  fs.writeFileSync(configPath(), content);
};

const resolveBash = (command: string): string | null => (command === 'bash' ? '/bin/bash' : NULL_VALUE);

test('loadHookRetryConfig returns the empty config when hooks.json is missing', () => {
  expect(loadHookRetryConfig(configDirectory())).toEqual({ retries: {} });
});

test('loadHookRetryConfig reads per-event retries including the hard-fail zero', () => {
  writeConfig(`{"retries": {"tool.execute.after": 0, "tool.execute.before": ${BEFORE_RETRIES_OVERRIDE}}}`);
  expect(loadHookRetryConfig(configDirectory())).toEqual({
    retries: { 'tool.execute.after': 0, 'tool.execute.before': BEFORE_RETRIES_OVERRIDE },
  });
});

test('loadHookRetryConfig accepts a partial config covering only one tool event', () => {
  writeConfig('{"retries": {"tool.execute.after": 1}}');
  expect(loadHookRetryConfig(configDirectory())).toEqual({ retries: { 'tool.execute.after': 1 } });
});

test('loadHookRetryConfig rejects unparseable JSON with a parse error', () => {
  writeConfig('{"retries":');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow(/failed to parse hooks\.json/);
});

test('loadHookRetryConfig rejects documents that are not JSON objects', () => {
  writeConfig('[]');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('hooks.json must contain a JSON object');
});

test('loadHookRetryConfig rejects unknown top-level fields and a missing retries object', () => {
  writeConfig('{"retries": {}, "strict": true}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('hooks.json does not support field "strict"');

  writeConfig('{}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('hooks.json requires a "retries" object');
});

test('loadHookRetryConfig rejects a retries field that is not an object', () => {
  writeConfig('{"retries": 3}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('"retries" must be an object keyed by tool event names');

  writeConfig('{"retries": []}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('"retries" must be an object keyed by tool event names');
});

test('loadHookRetryConfig rejects event keys outside the two tool events', () => {
  writeConfig('{"retries": {"chat.message": 1}}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('event "chat.message" does not support retry configuration');
});

test('loadHookRetryConfig rejects negative, fractional, and non-number retry values', () => {
  writeConfig('{"retries": {"tool.execute.after": -1}}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('retries for "tool.execute.after" must be an integer >= 0');

  writeConfig('{"retries": {"tool.execute.after": 1.5}}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('retries for "tool.execute.after" must be an integer >= 0');

  writeConfig('{"retries": {"tool.execute.after": "two"}}');
  expect(() => loadHookRetryConfig(configDirectory())).toThrow('retries for "tool.execute.after" must be an integer >= 0');
});

test('resolveMaxAttempts derives the attempt budget from configured retries', () => {
  expect(DEFAULT_TOOL_RETRIES + 1).toBe(MAX_HOOK_FAILURES);
  expect(resolveMaxAttempts(EMPTY_HOOK_RETRY_CONFIG, HookEventName.ToolExecuteAfter)).toBe(MAX_HOOK_FAILURES);
  expect(resolveMaxAttempts({ retries: { 'tool.execute.after': 0 } }, HookEventName.ToolExecuteAfter)).toBe(1);
  expect(resolveMaxAttempts({ retries: { 'tool.execute.after': BEFORE_RETRIES_OVERRIDE } }, HookEventName.ToolExecuteAfter)).toBe(
    BEFORE_RETRIES_OVERRIDE + 1,
  );
  expect(resolveMaxAttempts({ retries: { 'tool.execute.before': BEFORE_RETRIES_OVERRIDE } }, HookEventName.ToolExecuteAfter)).toBe(MAX_HOOK_FAILURES);
  expect(resolveMaxAttempts({ retries: { 'tool.execute.after': 0 } }, HostEventName.SessionIdle)).toBe(MAX_HOOK_FAILURES);
});

test('invalid hooks.json content fails the digest with the standard recovery hint', () => {
  writeConfig('{"retries": {"tool.execute.after": -1}}');
  expect(() => scanHooks(configDirectory())).toThrow(/1 invalid entry.*User hooks are bypassed until the hooks directory validates/s);
  const report = scanHooks(configDirectory(), { mode: HookDigestMode.Report });
  expect(report.failures).toEqual([{ path: configPath(), error: 'retries for "tool.execute.after" must be an integer >= 0' }]);
  expect(report.retryConfig).toEqual({ retries: {} });
});

test('config validation failures join script failures in the fail-fast digest', () => {
  writeConfig('{"retries": {"chat.message": 1}}');
  fs.writeFileSync(path.join(configDirectory(), 'unknown-event.sh'), '');
  expect(() => scanHooks(configDirectory())).toThrow(/2 invalid entries/);
  const report = scanHooks(configDirectory(), { mode: HookDigestMode.Report });
  expect(report.failures.map((failure) => failure.error)).toEqual([
    'event "chat.message" does not support retry configuration',
    'stem "unknown-event" derives to "unknown.event", which is not a dispatchable hook or a known host event',
  ]);
});

test('a capitalized Hooks.json file is never treated as the retry configuration', () => {
  fs.writeFileSync(path.join(configDirectory(), 'Hooks.json'), '{"retries": {"tool.execute.after": 0}}');
  fs.writeFileSync(path.join(configDirectory(), 'tool-execute-before.sh'), '');
  expect(() => scanHooks(configDirectory())).toThrow(/1 invalid entry.*extension "\.json" is not routable/s);

  const report = scanHooks(configDirectory(), { mode: HookDigestMode.Report, which: resolveBash });
  expect(report.entries).toHaveLength(1);
  expect(report.retryConfig).toEqual({ retries: {} });
});

test('a hooks.json directory entry fails the digest instead of loading as config', () => {
  fs.writeFileSync(path.join(configPath(), 'nested.txt'), 'x');
  expect(() => scanHooks(configDirectory())).toThrow(/"hooks\.json" must be a regular file, not a directory/);
});
