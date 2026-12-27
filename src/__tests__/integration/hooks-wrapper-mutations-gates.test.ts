import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { HookEventName } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const SCRATCH_ROOT = path.join(process.cwd(), '.test-scratch', 'hooks-wrapper-mutations-gates');
const TUNED_TEMPERATURE = 0.2;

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

const makeWrapper = (root: string): HooksWrapper =>
  new HooksWrapper(root, {
    statusFile: path.join(root, 'status.json'),
    logFile: path.join(root, 'logs.jsonl'),
    stateDirectory: path.join(root, 'state'),
  });

const mutationScript = (body: string): string => `#!/usr/bin/env bash\ncat <<'JSON'\n${body}\nJSON\nexit 0\n`;

fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
fs.mkdirSync(SCRATCH_ROOT, { recursive: true });

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

describe('hooks-wrapper (chat mutations through the dispatcher)', () => {
  test('chat.message merges the message, replaces parts, and appends the tag part', async () => {
    const root = path.join(SCRATCH_ROOT, 'chat-message');
    writeHookFile({
      root,
      name: 'chat-message.sh',
      body: mutationScript(
        '{"$owflow":1,"mutate":{"message":{"agent":"build"},"parts":[{"type":"text","text":"rewritten"}]},"hint":"Keep it scoped."}',
      ),
    });
    const wrapper = makeWrapper(root);
    const output: Record<string, unknown> = { message: { id: 'msg-1', agent: 'main' }, parts: [{ type: 'text', text: 'original' }] };

    await wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID: 'ses_mut_chat' }, output });

    expect(output.message).toEqual({ id: 'msg-1', agent: 'build' });
    expect(output.parts).toEqual([
      { type: 'text', text: 'rewritten' },
      { type: 'text', text: '[chat-message]: Hint: Keep it scoped.' },
    ]);
    wrapper.dispose();
  });

  test('chat.params assigns fields, unsets null fields, and merges options', async () => {
    const root = path.join(SCRATCH_ROOT, 'chat-params');
    writeHookFile({
      root,
      name: 'chat-params.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"temperature":0.2,"topP":null,"options":{"reasoning":"high"}},"hint":"Tuned."}'),
    });
    const wrapper = makeWrapper(root);
    const output: Record<string, unknown> = { temperature: 1, topP: 1, options: { existing: true } };

    await wrapper.runHook({ event: HookEventName.ChatParams, input: { sessionID: 'ses_mut_params' }, output });

    expect(output.temperature).toBeCloseTo(TUNED_TEMPERATURE);
    expect('topP' in output).toBe(false);
    expect(output.options).toEqual({ existing: true, reasoning: 'high' });
    wrapper.dispose();
  });
});

describe('hooks-wrapper (command and header mutations through the dispatcher)', () => {
  test('chat.headers merges headers', async () => {
    const root = path.join(SCRATCH_ROOT, 'chat-headers');
    writeHookFile({
      root,
      name: 'chat-headers.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"headers":{"x-owflow":"1"}},"hint":"Header added."}'),
    });
    const wrapper = makeWrapper(root);
    const output: Record<string, unknown> = { headers: { existing: 'yes' } };

    await wrapper.runHook({ event: HookEventName.ChatHeaders, input: { sessionID: 'ses_mut_headers' }, output });

    expect(output.headers).toEqual({ existing: 'yes', 'x-owflow': '1' });
    wrapper.dispose();
  });

  test('command.execute.before replaces parts and appends the tag part', async () => {
    const root = path.join(SCRATCH_ROOT, 'command-execute-before');
    writeHookFile({
      root,
      name: 'command-execute-before.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"parts":[{"type":"text","text":"injected"}]},"hint":"Command scoped."}'),
    });
    const wrapper = makeWrapper(root);
    const output: Record<string, unknown> = { parts: [{ type: 'text', text: 'original' }] };

    await wrapper.runHook({ event: HookEventName.CommandExecuteBefore, input: { sessionID: 'ses_mut_command' }, output });

    expect(output.parts).toEqual([
      { type: 'text', text: 'injected' },
      { type: 'text', text: '[command-execute-before]: Hint: Command scoped.' },
    ]);
    wrapper.dispose();
  });
});

describe('hooks-wrapper (definition and environment mutations through the dispatcher)', () => {
  test('tool.definition assigns description and replaces parameters', async () => {
    const root = path.join(SCRATCH_ROOT, 'tool-definition');
    writeHookFile({
      root,
      name: 'tool-definition.sh',
      body: mutationScript('{"$owflow":1,"mutate":{"description":"new description","parameters":{"type":"object"}},"hint":"Schema updated."}'),
    });
    const wrapper = makeWrapper(root);
    const output: Record<string, unknown> = { description: 'old', parameters: { type: 'string' } };

    await wrapper.runHook({ event: HookEventName.ToolDefinition, input: { sessionID: 'ses_mut_definition' }, output });

    expect(output.description).toBe('new description');
    expect(output.parameters).toEqual({ type: 'object' });
    wrapper.dispose();
  });

  test('shell.env merges environment variables', async () => {
    const root = path.join(SCRATCH_ROOT, 'shell-env');
    writeHookFile({ root, name: 'shell-env.sh', body: mutationScript('{"$owflow":1,"mutate":{"env":{"CI":"1"}},"hint":"CI mode."}') });
    const wrapper = makeWrapper(root);
    const output: Record<string, unknown> = { env: { PATH: '/bin' } };

    await wrapper.runHook({ event: HookEventName.ShellEnv, input: { sessionID: 'ses_mut_env' }, output });

    expect(output.env).toEqual({ PATH: '/bin', CI: '1' });
    wrapper.dispose();
  });
});
