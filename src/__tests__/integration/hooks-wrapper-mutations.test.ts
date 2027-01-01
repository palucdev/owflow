import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { readHookLogRecords } from '../../hooks/hooks-persistence.js';
import { HookEventName, type HookRunLogRecord } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-mutations');
const TUNED_TEMPERATURE = 0.2;
const FIRST_SOFT_ATTEMPT = 1;
const SECOND_SOFT_ATTEMPT = 2;

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
  readonly root: string;
}

const writeHookFile = (options: { readonly root: string; readonly name: string; readonly body: string }): string => {
  const filePath = path.join(options.root, '.owflow', 'hooks', options.name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, options.body, { mode: EXECUTABLE_MODE });
  return filePath;
};

const makeWrapper = (root: string): WrapperHarness => {
  const ended: string[] = [];
  return {
    ended,
    root,
    wrapper: new HooksWrapper(root, {
      endSession: (sessionID) => {
        ended.push(sessionID);
      },
      statusFile: path.join(root, 'status.json'),
      logFile: path.join(root, 'logs.jsonl'),
      stateDirectory: path.join(root, 'state'),
    }),
  };
};

const mutationScript = (body: string, exitCode = 0): string => `#!/usr/bin/env bash\ncat <<'JSON'\n${body}\nJSON\nexit ${exitCode}\n`;

const lastLogRecord = (harness: WrapperHarness): HookRunLogRecord => {
  const result = readHookLogRecords(path.join(harness.root, 'logs.jsonl'));
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw new Error('unreachable');
  return result.records.at(-1)!;
};

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (tool.execute.after mutations)', () => {
  test('applies the patch, appends the tag, and skips the post-tool hint', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-success');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":{"output":"patched tool result"},"hint":"Use the project lint config."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_ok' }, output });

    expect(String(output.output)).toContain('patched tool result');
    expect(String(output.output)).not.toContain('[Post-Tool Hint]');
    expect(lastLogRecord(harness).reason).toBe('[tool-execute-after]: Hint: Use the project lint config.');
    harness.wrapper.dispose();
  });

  test('CRITICAL text inside the hint is treated as ordinary text', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-hint-critical');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":{"output":"mutated"},"hint":"CRITICAL: this is only a hint"}', 1) });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_hint_crit' }, output });

    expect(String(output.output)).toContain('[tool-execute-after]: Hint: CRITICAL: this is only a hint');
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.after mutation gating)', () => {
  test('soft attempts 1-2 apply the mutation; attempt 3 ignores it and aborts', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-gating');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":{"output":"Lint found unused imports."},"hint":"Remove unused imports before re-running."}', 1) });
    const harness = makeWrapper(root);
    const sessionID = 'ses_mut_gate';
    const run = (output: Record<string, unknown>) => harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID }, output });

    for (const attempt of [FIRST_SOFT_ATTEMPT, SECOND_SOFT_ATTEMPT]) {
      const output: Record<string, unknown> = { output: 'Tool executed' };
      await run(output);
      expect(String(output.output)).toContain('Lint found unused imports.');
      expect(String(output.output)).toContain(`[Post-Tool Check Failed (attempt ${attempt}/3)]:`);
      expect(String(output.output)).toContain('[tool-execute-after]: Hint: Remove unused imports before re-running.');
    }

    const third: Record<string, unknown> = { output: 'Original tool output' };
    await expect(run(third)).rejects.toThrow(/CRITICAL: .*failed 3 times.*Halting conversation/);
    expect(third.output).toBe('Original tool output');
    expect(harness.ended).toEqual([sessionID]);
    harness.wrapper.dispose();
  });

  test('a CRITICAL reason ignores the mutation and aborts immediately', async () => {
    const root = path.join(SCRATCH_ROOT, 'after-critical');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":{"output":"should not apply"},"hint":"ignored hint","reason":"CRITICAL: stop now"}', 1) });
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

describe('hooks-wrapper (tool.execute.after mutation protocol errors)', () => {
  test('invalid envelopes follow the tool failure policy on ok and failing runs without mutating', async () => {
    for (const exitCode of [0, 1]) {
      const root = path.join(SCRATCH_ROOT, `invalid-envelope-${exitCode}`);
      writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":[],"hint":"x"}', exitCode) });
      const harness = makeWrapper(root);
      const output: Record<string, unknown> = { output: 'Original tool output' };

      await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: `ses_mut_inv_${exitCode}` }, output });

      expect(String(output.output)).toContain('[Post-Tool Check Failed (attempt 1/3)]:');
      expect(String(output.output)).toContain('invalid mutation payload');
      expect(String(output.output)).not.toContain('[tool-execute-after]: Hint:');
      harness.wrapper.dispose();
    }
  });

  test('an invalid per-event patch is a protocol failure without mutating', async () => {
    const root = path.join(SCRATCH_ROOT, 'invalid-patch-ok');
    writeHookFile({ root, name: 'tool-execute-after.sh', body: mutationScript('{"$owflow":1,"mutate":{"stdout":"nope"},"hint":"bad patch"}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { output: 'Original tool output' };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteAfter, input: { sessionID: 'ses_mut_bad_patch' }, output });

    expect(String(output.output)).toContain('invalid mutation payload');
    expect(String(output.output)).toContain('unsupported field "stdout"');
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (tool.execute.before mutations)', () => {
  test('merges args and records the tag as the run reason', async () => {
    const root = path.join(SCRATCH_ROOT, 'before-success');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: mutationScript('{"$owflow":1,"mutate":{"args":{"timeout":5}},"hint":"Scoped."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { args: { command: 'ls' } };

    await harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID: 'ses_mut_before_ok' }, output });

    expect(output.args).toEqual({ command: 'ls', timeout: 5 });
    expect(lastLogRecord(harness).reason).toBe('[tool-execute-before]: Hint: Scoped.');
    harness.wrapper.dispose();
  });

  test('soft attempts 1-2 merge args with the tag in the error; attempt 3 ignores and aborts', async () => {
    const root = path.join(SCRATCH_ROOT, 'before-gating');
    writeHookFile({ root, name: 'tool-execute-before.sh', body: mutationScript('{"$owflow":1,"mutate":{"args":{"timeout":5}},"hint":"Use the repository package manager."}', 1) });
    const harness = makeWrapper(root);
    const sessionID = 'ses_mut_before_gate';
    const run = (output: Record<string, unknown>) => harness.wrapper.runHook({ event: HookEventName.ToolExecuteBefore, input: { sessionID }, output });

    for (const attempt of [FIRST_SOFT_ATTEMPT, SECOND_SOFT_ATTEMPT]) {
      const output: Record<string, unknown> = { args: { command: 'ls' } };
      await expect(run(output)).rejects.toThrow(
        new RegExp(String.raw`\(attempt ${attempt}/3\).*\[tool-execute-before\]: Hint: Use the repository package manager\.`),
      );
      expect(output.args).toEqual({ command: 'ls', timeout: 5 });
    }

    const third: Record<string, unknown> = { args: { command: 'ls' } };
    await expect(run(third)).rejects.toThrow(/CRITICAL: .*failed 3 times.*Halting conversation/);
    expect(third.args).toEqual({ command: 'ls' });
    expect(harness.ended).toEqual([sessionID]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (chat mutations through the dispatcher)', () => {
  test('chat.message merges the message, replaces parts, and appends the tag part', async () => {
    const root = path.join(SCRATCH_ROOT, 'chat-message');
    writeHookFile({ root, name: 'chat-message.sh', body: mutationScript('{"$owflow":1,"mutate":{"message":{"agent":"build"},"parts":[{"type":"text","text":"rewritten"}]},"hint":"Keep it scoped."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { message: { id: 'msg-1', agent: 'main' }, parts: [{ type: 'text', text: 'original' }] };

    await harness.wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID: 'ses_mut_chat' }, output });

    expect(output.message).toEqual({ id: 'msg-1', agent: 'build' });
    expect(output.parts).toEqual([{ type: 'text', text: 'rewritten' }, { type: 'text', text: '[chat-message]: Hint: Keep it scoped.' }]);
    harness.wrapper.dispose();
  });

  test('chat.params assigns fields, unsets null fields, and merges options', async () => {
    const root = path.join(SCRATCH_ROOT, 'chat-params');
    writeHookFile({ root, name: 'chat-params.sh', body: mutationScript('{"$owflow":1,"mutate":{"temperature":0.2,"topP":null,"options":{"reasoning":"high"}},"hint":"Tuned."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { temperature: 1, topP: 1, options: { existing: true } };

    await harness.wrapper.runHook({ event: HookEventName.ChatParams, input: { sessionID: 'ses_mut_params' }, output });

    expect(output.temperature).toBeCloseTo(TUNED_TEMPERATURE);
    expect('topP' in output).toBe(false);
    expect(output.options).toEqual({ existing: true, reasoning: 'high' });
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (command and header mutations through the dispatcher)', () => {
  test('chat.headers merges headers', async () => {
    const root = path.join(SCRATCH_ROOT, 'chat-headers');
    writeHookFile({ root, name: 'chat-headers.sh', body: mutationScript('{"$owflow":1,"mutate":{"headers":{"x-owflow":"1"}},"hint":"Header added."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { headers: { existing: 'yes' } };

    await harness.wrapper.runHook({ event: HookEventName.ChatHeaders, input: { sessionID: 'ses_mut_headers' }, output });

    expect(output.headers).toEqual({ existing: 'yes', 'x-owflow': '1' });
    harness.wrapper.dispose();
  });

  test('command.execute.before replaces parts and appends the tag part', async () => {
    const root = path.join(SCRATCH_ROOT, 'command-execute-before');
    writeHookFile({ root, name: 'command-execute-before.sh', body: mutationScript('{"$owflow":1,"mutate":{"parts":[{"type":"text","text":"injected"}]},"hint":"Command scoped."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { parts: [{ type: 'text', text: 'original' }] };

    await harness.wrapper.runHook({ event: HookEventName.CommandExecuteBefore, input: { sessionID: 'ses_mut_command' }, output });

    expect(output.parts).toEqual([{ type: 'text', text: 'injected' }, { type: 'text', text: '[command-execute-before]: Hint: Command scoped.' }]);
    harness.wrapper.dispose();
  });
});

describe('hooks-wrapper (definition and environment mutations through the dispatcher)', () => {
  test('tool.definition assigns description and replaces parameters', async () => {
    const root = path.join(SCRATCH_ROOT, 'tool-definition');
    writeHookFile({ root, name: 'tool-definition.sh', body: mutationScript('{"$owflow":1,"mutate":{"description":"new description","parameters":{"type":"object"}},"hint":"Schema updated."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { description: 'old', parameters: { type: 'string' } };

    await harness.wrapper.runHook({ event: HookEventName.ToolDefinition, input: { sessionID: 'ses_mut_definition' }, output });

    expect(output.description).toBe('new description');
    expect(output.parameters).toEqual({ type: 'object' });
    harness.wrapper.dispose();
  });

  test('shell.env merges environment variables', async () => {
    const root = path.join(SCRATCH_ROOT, 'shell-env');
    writeHookFile({ root, name: 'shell-env.sh', body: mutationScript('{"$owflow":1,"mutate":{"env":{"CI":"1"}},"hint":"CI mode."}') });
    const harness = makeWrapper(root);
    const output: Record<string, unknown> = { env: { PATH: '/bin' } };

    await harness.wrapper.runHook({ event: HookEventName.ShellEnv, input: { sessionID: 'ses_mut_env' }, output });

    expect(output.env).toEqual({ PATH: '/bin', CI: '1' });
    harness.wrapper.dispose();
  });
});
