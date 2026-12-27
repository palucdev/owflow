import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { readHookLogRecords } from '../../hooks/hooks-persistence.js';
import { HookEventName, type HookRunLogRecord } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-mutations');
const FIRST_SOFT_ATTEMPT = 1;
const SECOND_SOFT_ATTEMPT = 2;

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
  readonly statusFile: string;
  readonly logFile: string;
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
  return { wrapper, ended, statusFile: path.join(root, 'status.json'), logFile: path.join(root, 'logs.jsonl') };
};

const mutationScript = (body: string, exitCode = 0): string => `#!/usr/bin/env bash\ncat <<'JSON'\n${body}\nJSON\nexit ${exitCode}\n`;

const lastLogRecord = (harness: WrapperHarness): HookRunLogRecord => {
  const result = readHookLogRecords(harness.logFile);
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('unreachable');
  return result.records.at(-1)!;
};

const statusReason = (harness: WrapperHarness, event: string): string | undefined =>
  JSON.parse(fs.readFileSync(harness.statusFile, 'utf8')).hooks[event]?.reason;

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (tool.execute.after mutation on success)', () => {
  test('applies output, appends the tag, and skips the post-tool hint', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-success');
    writeHookFile({
      root,
      name: 'tool-execute-after.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"output":"patched tool result"},"hint":"Use the project lint config."}'),
    });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_ok' }, output });

    expect(output.output).toBe('patched tool result\n\n[tool-execute-after]: Hint: Use the project lint config.');
    expect(String(output.output)).not.toContain('[Post-Tool Hint]');
    expect(statusReason(harness, HookEventName.ToolExecuteAfter)).toBe('[tool-execute-after]: Hint: Use the project lint config.');
    const record = lastLogRecord(harness);
    expect(record.reason).toBe('[tool-execute-after]: Hint: Use the project lint config.');
    expect(record.stdout).toContain('"$owflow":1');
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.after soft mutation failures)', () => {
  test('applies mutations on attempts 1 and 2 without aborting', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-soft');
    writeHookFile({
      root,
      name: 'tool-execute-after.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"output":"Lint found unused imports."},"hint":"Remove unused imports before re-running."}', 1),
    });
    const harness = makeWrapper(root);

    for (const attempt of [FIRST_SOFT_ATTEMPT, SECOND_SOFT_ATTEMPT]) {
      const output: Record<string, unknown> = { output: 'Tool executed' };
      await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_soft' }, output });
      expect(String(output.output)).toContain('Lint found unused imports.');
      expect(String(output.output)).toContain(`[Post-Tool Check Failed (attempt ${attempt}/3)]:`);
      expect(String(output.output)).toContain('Hint: Remove unused imports before re-running.');
      expect(String(output.output)).toContain('[tool-execute-after]: Hint: Remove unused imports before re-running.');
    }
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });

  test('CRITICAL text inside the hint is treated as ordinary text', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-hint-critical');
    writeHookFile({
      root,
      name: 'tool-execute-after.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"output":"mutated"},"hint":"CRITICAL: this is only a hint"}', 1),
    });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_hint_crit' }, output });

    expect(String(output.output)).toContain('CRITICAL: this is only a hint');
    expect(String(output.output)).toContain('[tool-execute-after]: Hint: CRITICAL: this is only a hint');
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.after hard mutation failures)', () => {
  test('attempt 3 ignores the mutation and aborts', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-hard');
    writeHookFile({
      root,
      name: 'tool-execute-after.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"output":"should not apply"},"hint":"ignored hint"}', 1),
    });
    const harness = makeWrapper(root);
    const sessionID = 'ses_mut_hard';

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: { output: 'one' } });
    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output: { output: 'two' } });

    const output: Record<string, unknown> = { output: 'Original tool output' };
    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output })).rejects.toThrow(
      /CRITICAL: .*failed 3 times.*Halting conversation/,
    );
    expect(output.output).toBe('Original tool output');
    expect(harness.ended).toEqual([sessionID]);
    harness.wrapper.dispose();
  });

  test('a CRITICAL reason ignores the mutation and aborts immediately', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-critical');
    writeHookFile({
      root,
      name: 'tool-execute-after.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"output":"should not apply"},"hint":"ignored hint","reason":"CRITICAL: stop now"}', 1),
    });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_crit' }, output })).rejects.toThrow(
      /CRITICAL: stop now/,
    );
    expect(output.output).toBe('Original tool output');
    expect(harness.ended).toEqual(['ses_mut_crit']);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (mutation protocol errors on successful runs)', () => {
  test('an invalid envelope follows the tool failure policy without mutating', async () => {
    const root = path.join(SCRATCH_ROOT, 'invalid-protocol-ok');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":[],"hint":"x"}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_inv_ok' }, output });

    expect(String(output.output)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
    expect(String(output.output)).toContain('invalid mutation payload');
    expect(String(output.output)).not.toContain('[tool-execute-after]: Hint:');
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });

  test('an invalid per-event patch is a protocol failure without mutating', async () => {
    const root = path.join(SCRATCH_ROOT, 'invalid-patch-ok');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":{"stdout":"nope"},"hint":"bad patch"}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_bad_patch' }, output });

    expect(String(output.output)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
    expect(String(output.output)).toContain('invalid mutation payload');
    expect(String(output.output)).toContain('unsupported field "stdout"');
    expect(String(output.output)).toContain('Original tool output');
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (mutation protocol errors on failing runs)', () => {
  test('an invalid envelope on a soft failure stays soft and reports the protocol error', async () => {
    const root = path.join(SCRATCH_ROOT, 'invalid-protocol-soft');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":[],"hint":"x"}', 1) });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_inv_soft' }, output });

    expect(String(output.output)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
    expect(String(output.output)).toContain('invalid mutation payload');
    expect(String(output.output)).not.toContain('[tool-execute-after]: Hint:');
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});
