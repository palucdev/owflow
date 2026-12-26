import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { readHookLogRecords } from '../../hooks/hooks-persistence.js';
import { HookEventName } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-escalation');
const FAILING_AFTER_SCRIPT = '#!/usr/bin/env bash\necho "Parsing error" >&2\nexit 1\n';
const FAILING_BEFORE_SCRIPT = '#!/usr/bin/env bash\necho "Safety check failed" >&2\nexit 1\n';

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
  readonly statusFile: string;
  readonly logFile: string;
  readonly stateDirectory: string;
}

interface HookFileOptions {
  readonly root: string;
  readonly name: string;
  readonly body: string;
}

const writeHookFile = (options: HookFileOptions): string => {
  const filePath = path.join(options.root, '.owflow', 'hooks', options.name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, options.body, { mode: EXECUTABLE_MODE });
  return filePath;
};

const makeWrapper = (root: string): WrapperHarness => {
  const ended: string[] = [];
  const wrapper = new HooksWrapper(root, {
    endSession: (sessionID) => {
      ended.push(sessionID);
    },
    statusFile: path.join(root, 'status.json'),
    logFile: path.join(root, 'logs.jsonl'),
    stateDirectory: path.join(root, 'state'),
  });
  return { wrapper, ended, statusFile: path.join(root, 'status.json'), logFile: path.join(root, 'logs.jsonl'), stateDirectory: path.join(root, 'state') };
};

const expectSoftBridge = (output: Record<string, unknown>, attempt: number): void => {
  expect(String(output.output)).toContain(`[Post-Tool Check Failed (attempt ${attempt}/3)]:`);
  expect(String(output.output)).toContain('Parsing error');
  expect(String(output.output)).toContain('Hint: Fix the reported issues to keep code quality standards.');
};

const primeSoftFailures = async (harness: WrapperHarness, sessionID: string): Promise<void> => {
  await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: { output: 'one' } });
  await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: { output: 'two' } });
};

const statusReason = (harness: WrapperHarness, event: string): string | undefined =>
  JSON.parse(fs.readFileSync(harness.statusFile, 'utf8')).hooks[event]?.reason;

const latestLogReason = (harness: WrapperHarness): string | undefined => {
  const result = readHookLogRecords(harness.logFile);
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('unreachable');
  return result.records.at(-1)?.reason;
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (tool.execute.after soft escalation)', () => {
  test('attempts 1-2 bridge soft failure blocks into output and the status reason', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-soft');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: FAILING_AFTER_SCRIPT });
    const harness = makeWrapper(root);
    const sessionID = 'ses_after';

    const first: Record<string, unknown> = { output: 'Tool executed' };
    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: first });
    expect(String(first.output)).toContain('Tool executed');
    expectSoftBridge(first, 1);
    expect(statusReason(harness, HookEventName.ToolExecuteAfter)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');

    const second: Record<string, unknown> = { output: 'Tool executed again' };
    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: second });
    expectSoftBridge(second, 2);
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });

  test('attempt 3 aborts with the critical error without mutating output', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-hard');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: FAILING_AFTER_SCRIPT });
    const harness = makeWrapper(root);
    const sessionID = 'ses_after_hard';

    await primeSoftFailures(harness, sessionID);
    const third: Record<string, unknown> = { output: 'Tool executed third time' };
    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: third })).rejects.toThrow(
      /CRITICAL: Parsing error failed 3 times.*Halting conversation/,
    );
    expect(third.output).toBe('Tool executed third time');
    expect(harness.ended).toEqual([sessionID]);
    expect(latestLogReason(harness)).toContain('CRITICAL: Parsing error failed 3 times');
    harness.wrapper.dispose();
  });

  test('a CRITICAL: stderr signal aborts immediately on attempt 1 without mutating output', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-critical');
    writeHookFile({
      root,
      name: 'tool-execute-after.sh',
      body: '#!/usr/bin/env bash\necho "CRITICAL: File foo.ts failed linting 3 times. Halting conversation." >&2\nexit 1\n',
    });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Tool executed' };

    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_crit' }, output })).rejects.toThrow(
      /Blocked: CRITICAL: File foo\.ts failed linting 3 times\. Halting conversation\./,
    );
    expect(output.output).toBe('Tool executed');
    expect(harness.ended).toEqual(['ses_crit']);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.before escalation)', () => {
  test('attempts 1-2 throw soft Blocked errors and attempt 3 aborts the session', async () => {
    const root = path.join(SCRATCH_ROOT, 'before-escalation');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeWrapper(root);
    const sessionID = 'ses_before';
    const run = () => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output: {} });

    await expect(run()).rejects.toThrow(/Blocked: Safety check failed \(attempt 1\/3\)/);
    await expect(run()).rejects.toThrow(/Blocked: Safety check failed \(attempt 2\/3\)/);
    expect(statusReason(harness, HookEventName.ToolExecuteBefore)).toContain('Blocked: Safety check failed (attempt 2/3). Hint:');
    expect(harness.ended).toEqual([]);

    await expect(run()).rejects.toThrow(/CRITICAL: Safety check failed 3 times.*Halting conversation/);
    expect(harness.ended).toEqual([sessionID]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (escalation counter resets)', () => {
  test('a successful run resets the counter for the next failure', async () => {
    const root = path.join(SCRATCH_ROOT, 'reset-on-success');
    const scriptPath = writeHookFile({ root, name: 'tool-execute-before.sh', body: '#!/usr/bin/env bash\nexit 1\n' });
    const harness = makeWrapper(root);
    const run = () => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_reset_ok' }, output: {} });

    await expect(run()).rejects.toThrow(/\(attempt 1\/3\)/);

    fs.writeFileSync(scriptPath, '#!/usr/bin/env bash\nexit 0\n', { mode: EXECUTABLE_MODE });
    await run();

    fs.writeFileSync(scriptPath, '#!/usr/bin/env bash\nexit 1\n', { mode: EXECUTABLE_MODE });
    await expect(run()).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });

  test('a chat.message turn re-arms the budget even when no chat-message script exists', async () => {
    const root = path.join(SCRATCH_ROOT, 'reset-on-chat-message');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: '#!/usr/bin/env bash\necho "gate failed" >&2\nexit 1\n' });
    const harness = makeWrapper(root);
    const sessionID = 'ses_reset_chat';
    const run = () => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output: {} });

    await expect(run()).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(run()).rejects.toThrow(/\(attempt 2\/3\)/);
    expect(fs.readdirSync(harness.stateDirectory)).toHaveLength(1);

    // One user instruction clears the persisted session failure state before the no-hooks early-return.
    await harness.wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID }, output: {} });
    expect(fs.readdirSync(harness.stateDirectory)).toHaveLength(0);

    await expect(run()).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (escalation key isolation)', () => {
  test('counters are isolated per session', async () => {
    const root = path.join(SCRATCH_ROOT, 'session-isolation');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeWrapper(root);
    const run = (sessionID: string) => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output: {} });

    await expect(run('ses_iso_a')).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(run('ses_iso_b')).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(run('ses_iso_a')).rejects.toThrow(/\(attempt 2\/3\)/);
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });

  test('counters are isolated per event and script key', async () => {
    const root = path.join(SCRATCH_ROOT, 'key-isolation');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: FAILING_AFTER_SCRIPT });
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeWrapper(root);
    const sessionID = 'ses_keys';

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: {} });
    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: {} });
    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output: {} })).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (hooks.json retry budget)', () => {
  test('retries 0 hard-fails the first tool failure', async () => {
    const root = path.join(SCRATCH_ROOT, 'retries-zero');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: FAILING_AFTER_SCRIPT });
    writeHookFile({ root, name: 'hooks.json', body: '{"retries": {"tool.execute.after": 0}}' });
    const harness = makeWrapper(root);

    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_zero' }, output: {} })).rejects.toThrow(
      /CRITICAL: Parsing error failed 1 time\. Halting conversation\./,
    );
    expect(harness.ended).toEqual(['ses_zero']);
    harness.wrapper.dispose();
  });

  test('retries 1 grants exactly one soft failure before the hard stop', async () => {
    const root = path.join(SCRATCH_ROOT, 'retries-one');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    writeHookFile({ root, name: 'hooks.json', body: '{"retries": {"tool.execute.before": 1}}' });
    const harness = makeWrapper(root);
    const run = () => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_one' }, output: {} });

    await expect(run()).rejects.toThrow(/\(attempt 1\/2\)/);
    await expect(run()).rejects.toThrow(/CRITICAL: Safety check failed 2 times\. Halting conversation\./);
    expect(harness.ended).toEqual(['ses_one']);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (owflow payload contract)', () => {
  test('each run receives its own attempt context with the stored last hint', async () => {
    const root = path.join(SCRATCH_ROOT, 'payload-contract');
    const captureFile = path.join(root, 'captured.json');
    writeHookFile({
      root,
      name: 'tool-execute-before.sh',
      body: `#!/usr/bin/env bash\ncat > ${JSON.stringify(captureFile)}\necho "lint failed. Hint: use bun run lint" >&2\nexit 1\n`,
    });
    const harness = makeWrapper(root);
    const run = () => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_payload' }, output: {} });

    await expect(run()).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(run()).rejects.toThrow(/\(attempt 2\/3\)/);

    const payload = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    expect(payload.event).toBe('tool.execute.before');
    expect(payload.owflow).toEqual({ attempt: 2, maxAttempts: 3, lastHint: 'use bun run lint' });
    harness.wrapper.dispose();
  });

  test('the first attempt omits lastHint and honors a custom budget', async () => {
    const root = path.join(SCRATCH_ROOT, 'payload-budget');
    const captureFile = path.join(root, 'captured.json');
    writeHookFile({
      root,
      name: 'tool-execute-before.sh',
      body: `#!/usr/bin/env bash\ncat > ${JSON.stringify(captureFile)}\necho "lint failed" >&2\nexit 1\n`,
    });
    writeHookFile({ root, name: 'hooks.json', body: '{"retries": {"tool.execute.before": 1}}' });
    const harness = makeWrapper(root);

    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_budget' }, output: {} })).rejects.toThrow(
      /\(attempt 1\/2\)/,
    );
    const payload = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
    expect(payload.owflow).toEqual({ attempt: 1, maxAttempts: 2 });
    expect('lastHint' in payload.owflow).toBe(false);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (non-tool gates stay fail-closed)', () => {
  test('shell.env and command.execute.before abort on their first failure with legacy errors', async () => {
    const root = path.join(SCRATCH_ROOT, 'legacy-gates');
    writeHookFile({ root, name: 'shell-env.sh', body: '#!/usr/bin/env bash\necho "shell env gate failed" >&2\nexit 1\n' });
    writeHookFile({ root, name: 'command-execute-before.sh', body: '#!/usr/bin/env bash\necho "cmd gate failed" >&2\nexit 1\n' });
    const harness = makeWrapper(root);

    await expect(harness.wrapper.runHook({ event: HookEventName.ShellEnv, input: { sessionID: 'ses_gate_env' }, output: {} })).rejects.toThrow(
      /Blocked: shell env gate failed\./,
    );
    await expect(harness.wrapper.runHook({ event: HookEventName.CommandExecuteBefore, input: { sessionID: 'ses_gate_cmd' }, output: {} })).rejects.toThrow(
      /Blocked: cmd gate failed\./,
    );
    expect(harness.ended).toEqual(['ses_gate_env', 'ses_gate_cmd']);
    harness.wrapper.dispose();
  });
});
