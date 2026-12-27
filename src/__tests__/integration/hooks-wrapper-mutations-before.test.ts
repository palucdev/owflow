import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { readHookLogRecords } from '../../hooks/hooks-persistence.js';
import { HookEventName, type HookRunLogRecord } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-mutations-before');
const FIRST_SOFT_ATTEMPT = 1;
const SECOND_SOFT_ATTEMPT = 2;

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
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
  return { wrapper, ended, logFile: path.join(root, 'logs.jsonl') };
};

const mutationScript = (body: string, exitCode = 0): string => `#!/usr/bin/env bash\ncat <<'JSON'\n${body}\nJSON\nexit ${exitCode}\n`;

const lastLogRecord = (harness: WrapperHarness): HookRunLogRecord => {
  const result = readHookLogRecords(harness.logFile);
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('unreachable');
  return result.records.at(-1)!;
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (tool.execute.before soft mutation failures)', () => {
  test('merges args on attempts 1 and 2 and includes the tag in the Blocked error', async () => {
    const root = path.join(SCRATCH_ROOT, 'before-soft');
    writeHookFile({
      root,
      name: 'tool-execute-before.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"args":{"timeout":5}},"hint":"Use the repository package manager."}', 1),
    });
    const harness = makeWrapper(root);

    for (const attempt of [FIRST_SOFT_ATTEMPT, SECOND_SOFT_ATTEMPT]) {
      const output: Record<string, unknown> = { args: { command: 'ls' } };
      await expect(
        harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_mut_before_soft' }, output }),
      ).rejects.toThrow(new RegExp(String.raw`\(attempt ${attempt}/3\).*\[tool-execute-before\]: Hint: Use the repository package manager\.`));
      expect(output.args).toEqual({ command: 'ls', timeout: 5 });
    }
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.before hard mutation failure)', () => {
  test('attempt 3 ignores the mutation and aborts', async () => {
    const root = path.join(SCRATCH_ROOT, 'before-hard');
    writeHookFile({
      root,
      name: 'tool-execute-before.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"args":{"timeout":5}},"hint":"ignored hint"}', 1),
    });
    const harness = makeWrapper(root);
    const sessionID = 'ses_mut_before_hard';
    const soft = () => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output: { args: {} } });

    await expect(soft()).rejects.toThrow(/attempt 1\/3/);
    await expect(soft()).rejects.toThrow(/attempt 2\/3/);

    const output: Record<string, unknown> = { args: { command: 'ls' } };
    await expect(harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output })).rejects.toThrow(
      /CRITICAL: .*failed 3 times.*Halting conversation/,
    );
    expect(output.args).toEqual({ command: 'ls' });
    expect(harness.ended).toEqual([sessionID]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.before mutation on success)', () => {
  test('merges args and records the tag as the run reason', async () => {
    const root = path.join(SCRATCH_ROOT, 'before-success');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: mutationScript('{"$owflow":1,"mutate":{"args":{"timeout":5}},"hint":"Scoped."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { args: { command: 'ls' } };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_mut_before_ok' }, output });

    expect(output.args).toEqual({ command: 'ls', timeout: 5 });
    expect(lastLogRecord(harness).reason).toBe('[tool-execute-before]: Hint: Scoped.');
    expect(harness.ended).toEqual([]);
    harness.wrapper.dispose();
  });
});
