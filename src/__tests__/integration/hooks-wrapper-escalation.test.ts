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
// The second soft attempt of the default three-attempt escalation budget.
const SECOND_SOFT_ATTEMPT = 2;

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
  readonly root: string;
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
  return { wrapper, ended, root };
};

const statusReason = (harness: WrapperHarness, event: string): string | undefined =>
  JSON.parse(fs.readFileSync(path.join(harness.root, 'status.json'), 'utf8')).hooks[event]?.reason;

const latestLogReason = (harness: WrapperHarness): string | undefined => {
  const result = readHookLogRecords(path.join(harness.root, 'logs.jsonl'));
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('unreachable');
  return result.records.at(-1)?.reason;
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (tool.execute.after escalation)', () => {
  test('attempts 1-2 bridge soft blocks; attempt 3 aborts with the critical error', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-escalation');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: FAILING_AFTER_SCRIPT });
    const harness = makeWrapper(root);
    const sessionID = 'ses_after';
    const run = (output: Record<string, unknown>) => harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output });

    const first: Record<string, unknown> = { output: 'Tool executed' };
    await run(first);
    expect(String(first.output)).toContain('Tool executed');
    expect(String(first.output)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
    expect(statusReason(harness, HookEventName.ToolExecuteAfter)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');

    const second: Record<string, unknown> = { output: 'Tool executed again' };
    await run(second);
    expect(String(second.output)).toContain(`[Post-Tool Check Failed (attempt ${SECOND_SOFT_ATTEMPT}/3)]:`);
    expect(harness.ended).toEqual([]);

    const third: Record<string, unknown> = { output: 'Tool executed third time' };
    await expect(run(third)).rejects.toThrow(/CRITICAL: Parsing error failed 3 times.*Halting conversation/);
    expect(third.output).toBe('Tool executed third time');
    expect(harness.ended).toEqual([sessionID]);
    expect(latestLogReason(harness)).toContain('CRITICAL:');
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
    expect(statusReason(harness, HookEventName.ToolExecuteBefore)).toContain('(attempt 2/3)');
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
    expect(fs.readdirSync(path.join(harness.root, 'state'))).toHaveLength(1);

    // One user instruction clears the persisted session failure state before the no-hooks early-return.
    await harness.wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID }, output: {} });
    expect(fs.readdirSync(path.join(harness.root, 'state'))).toHaveLength(0);

    await expect(run()).rejects.toThrow(/\(attempt 1\/3\)/);
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (escalation key isolation)', () => {
  test('counters are isolated per session and per event/script key', async () => {
    const root = path.join(SCRATCH_ROOT, 'key-isolation');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: FAILING_AFTER_SCRIPT });
    writeHookFile({ root, name: 'tool-execute-before.sh', body: FAILING_BEFORE_SCRIPT });
    const harness = makeWrapper(root);
    const run = (event: HookEventName.ToolExecuteBefore | HookEventName.ToolExecuteAfter, sessionID: string) =>
      harness.wrapper.runHook({ event, input: { sessionID }, output: {} });

    await expect(run(HookEventName.ToolExecuteBefore, 'ses_iso_a')).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(run(HookEventName.ToolExecuteBefore, 'ses_iso_b')).rejects.toThrow(/\(attempt 1\/3\)/);
    await expect(run(HookEventName.ToolExecuteBefore, 'ses_iso_a')).rejects.toThrow(/\(attempt 2\/3\)/);

    await run(HookEventName.ToolExecuteAfter, 'ses_iso_a');
    await run(HookEventName.ToolExecuteAfter, 'ses_iso_a');
    await expect(run(HookEventName.ToolExecuteBefore, 'ses_iso_a')).rejects.toThrow(/CRITICAL: .*failed 3 times/);
    expect(harness.ended).toEqual(['ses_iso_a']);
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
    await expect(
      harness.wrapper.runHook({ event: HookEventName.CommandExecuteBefore, input: { sessionID: 'ses_gate_cmd' }, output: {} }),
    ).rejects.toThrow(/Blocked: cmd gate failed\./);
    expect(harness.ended).toEqual(['ses_gate_env', 'ses_gate_cmd']);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (post-tool success recording)', () => {
  test('a successful post-tool run bridges the hint while status and log stay reason-free', async () => {
    const root = path.join(SCRATCH_ROOT, 'hint-recording');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: '#!/usr/bin/env bash\necho "ESLint clean."\nexit 0\n' });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Tool executed' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_hint_ok' }, output });

    expect(String(output.output)).toContain('[Post-Tool Hint]:\nESLint clean.');
    expect(statusReason(harness, HookEventName.ToolExecuteAfter)).toBeUndefined();
    expect(latestLogReason(harness)).toBeUndefined();
    harness.wrapper.dispose();
  });
});
