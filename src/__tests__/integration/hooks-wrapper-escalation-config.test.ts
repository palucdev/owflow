import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { HookEventName } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-escalation-config');
const FAILING_AFTER_SCRIPT = '#!/usr/bin/env bash\necho "Parsing error" >&2\nexit 1\n';
const FAILING_BEFORE_SCRIPT = '#!/usr/bin/env bash\necho "Safety check failed" >&2\nexit 1\n';

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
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
  return { wrapper, ended };
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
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
