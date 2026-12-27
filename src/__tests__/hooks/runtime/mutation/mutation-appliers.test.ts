import { describe, expect, test } from 'bun:test';
import { applyHookMutation, type ApplyMutationInput } from '../../../../hooks/runtime/mutation/mutation-appliers.js';
import { MutationProtocolError } from '../../../../hooks/runtime/mutation/mutation-envelope.js';

const PATCHED_TEMPERATURE = 0.5;
const PATCHED_TIMEOUT_MS = 2;
const UNSET_VALUE: null = JSON.parse('null');
const NOTICE = '[chat-message]: Hint: keep it scoped';
const COMMAND_NOTICE = '[command-execute-before]: Hint: scoped';

const expectMutationRejection = (input: ApplyMutationInput, pattern: RegExp): void => {
  const attempt = () => applyHookMutation(input);
  expect(attempt).toThrow(MutationProtocolError);
  expect(attempt).toThrow(pattern);
};

describe('mutation-appliers (chat.message semantics)', () => {
  test('merges message fields, replaces parts in place, and appends the notice part', () => {
    const parts: unknown[] = [{ type: 'text', text: 'old' }];
    const output: Record<string, unknown> = { message: { id: 'msg-1', role: 'user', agent: 'main' }, parts };
    applyHookMutation({
      event: 'chat.message',
      output,
      patch: {
        message: { agent: 'build', model: { providerID: 'openai', modelID: 'gpt' }, system: 'be nice', tools: { bash: true } },
        parts: [{ type: 'text', text: 'new' }],
      },
      notice: NOTICE,
    });
    expect(output.message).toEqual({
      id: 'msg-1',
      role: 'user',
      agent: 'build',
      model: { providerID: 'openai', modelID: 'gpt' },
      system: 'be nice',
      tools: { bash: true },
    });
    expect(output.parts).toBe(parts);
    expect(output.parts).toEqual([
      { type: 'text', text: 'new' },
      { type: 'text', text: NOTICE },
    ]);
  });

  test('creates the message object and notice parts when the output lacks them', () => {
    const output: Record<string, unknown> = {};
    applyHookMutation({ event: 'chat.message', output, patch: { message: { agent: 'build' } }, notice: NOTICE });
    expect(output.message).toEqual({ agent: 'build' });
    expect(output.parts).toEqual([{ type: 'text', text: NOTICE }]);
  });

  test('leaves parts untouched when neither a parts patch nor a notice is given', () => {
    const output: Record<string, unknown> = { parts: [{ type: 'text', text: 'keep' }] };
    applyHookMutation({ event: 'chat.message', output, patch: { message: { agent: 'build' } } });
    expect(output.message).toEqual({ agent: 'build' });
    expect(output.parts).toEqual([{ type: 'text', text: 'keep' }]);
  });
});

describe('mutation-appliers (chat.message validation)', () => {
  test('rejects immutable identity fields', () => {
    expectMutationRejection(
      { event: 'chat.message', output: { message: { id: 'x' } }, patch: { message: { id: 'y' } } },
      /unsupported field "id" in message/,
    );
    expectMutationRejection(
      { event: 'chat.message', output: { message: {} }, patch: { message: { sessionID: 'y' } } },
      /unsupported field "sessionID" in message/,
    );
  });

  test('validates message and parts field types', () => {
    expectMutationRejection({ event: 'chat.message', output: {}, patch: { message: 'swap' } }, /"message" must be a plain object/);
    expectMutationRejection({ event: 'chat.message', output: {}, patch: { message: { agent: false } } }, /"message\.agent" must be a string/);
    expectMutationRejection({ event: 'chat.message', output: {}, patch: { message: { system: true } } }, /"message\.system" must be a string/);
    expectMutationRejection(
      { event: 'chat.message', output: {}, patch: { message: { model: 'openai' } } },
      /"message\.model" must be a plain object/,
    );
    expectMutationRejection(
      { event: 'chat.message', output: {}, patch: { message: { model: { providerID: 'openai', vendor: 'x' } } } },
      /unsupported field "vendor" in message\.model/,
    );
    expectMutationRejection(
      { event: 'chat.message', output: {}, patch: { message: { model: { providerID: 'openai' } } } },
      /"message\.model\.modelID" must be a string/,
    );
    expectMutationRejection(
      { event: 'chat.message', output: {}, patch: { message: { tools: ['bash'] } } },
      /"message\.tools" must be a plain object/,
    );
    expectMutationRejection(
      { event: 'chat.message', output: {}, patch: { message: { tools: { bash: 'yes' } } } },
      /"message\.tools\.bash" must be a boolean/,
    );
    expectMutationRejection({ event: 'chat.message', output: {}, patch: { parts: 'text' } }, /"parts" must be an array/);
  });
});

describe('mutation-appliers (chat.params and chat.headers)', () => {
  test('chat.params assigns fields, unsets null fields, and merges options without replacing the target', () => {
    const options = { profile: 'fast' };
    const output: Record<string, unknown> = { temperature: 1, topP: 1, options };
    applyHookMutation({
      event: 'chat.params',
      output,
      patch: { temperature: PATCHED_TEMPERATURE, topP: UNSET_VALUE, options: { cache: 'memory' } },
      notice: NOTICE,
    });
    expect(output.temperature).toBe(PATCHED_TEMPERATURE);
    expect('topP' in output).toBe(false);
    expect(output.options).toBe(options);
    expect(output.options).toEqual({ profile: 'fast', cache: 'memory' });
    expect('parts' in output).toBe(false);
  });

  test('chat.params rejects wrong field types and unknown fields', () => {
    expectMutationRejection({ event: 'chat.params', output: {}, patch: { temperature: 'hot' } }, /"temperature" must be a number or null/);
    expectMutationRejection({ event: 'chat.params', output: {}, patch: { maxOutputTokens: 'many' } }, /"maxOutputTokens" must be a number or null/);
    expectMutationRejection({ event: 'chat.params', output: {}, patch: { options: 'fast' } }, /"options" must be a plain object/);
    expectMutationRejection({ event: 'chat.params', output: {}, patch: { verbosity: 1 } }, /unsupported field "verbosity" in chat\.params mutation/);
  });

  test('chat.headers shallow-merges string headers onto the existing record', () => {
    const headers = { accept: 'json' };
    const output: Record<string, unknown> = { headers };
    applyHookMutation({ event: 'chat.headers', output, patch: { headers: { trace: 'debug' } } });
    expect(output.headers).toBe(headers);
    expect(output.headers).toEqual({ accept: 'json', trace: 'debug' });
  });

  test('chat.headers rejects non-string header values and unknown fields', () => {
    expectMutationRejection({ event: 'chat.headers', output: {}, patch: { headers: { trace: 1 } } }, /"headers\.trace" must be a string/);
    expectMutationRejection({ event: 'chat.headers', output: {}, patch: { headers: 'debug' } }, /"headers" must be a plain object/);
    expectMutationRejection({ event: 'chat.headers', output: {}, patch: { trace: 'debug' } }, /unsupported field "trace" in chat\.headers mutation/);
  });
});

describe('mutation-appliers (command.execute.before, tool.definition, tool.execute.before)', () => {
  test('command.execute.before creates parts with the replacement and appends the notice part', () => {
    const output: Record<string, unknown> = {};
    applyHookMutation({
      event: 'command.execute.before',
      output,
      patch: { parts: [{ type: 'text', text: 'new' }] },
      notice: COMMAND_NOTICE,
    });
    expect(output.parts).toEqual([
      { type: 'text', text: 'new' },
      { type: 'text', text: COMMAND_NOTICE },
    ]);
  });

  test('tool.definition assigns the description and replaces the parameters object', () => {
    const parameters = { type: 'string' };
    const output: Record<string, unknown> = { description: 'old', parameters: { type: 'object' } };
    applyHookMutation({ event: 'tool.definition', output, patch: { description: 'new', parameters } });
    expect(output.description).toBe('new');
    expect(output.parameters).toBe(parameters);
  });

  test('tool.definition validates field types', () => {
    expectMutationRejection({ event: 'tool.definition', output: {}, patch: { description: true } }, /"description" must be a string/);
    expectMutationRejection({ event: 'tool.definition', output: {}, patch: { parameters: 'schema' } }, /"parameters" must be a plain object/);
    expectMutationRejection(
      { event: 'tool.definition', output: {}, patch: { schema: {} } },
      /unsupported field "schema" in tool\.definition mutation/,
    );
  });

  test('tool.execute.before shallow-merges arguments without replacing the target object', () => {
    const toolArguments = { command: 'ls', timeout: 1 };
    const output: Record<string, unknown> = { args: toolArguments };
    applyHookMutation({
      event: 'tool.execute.before',
      output,
      patch: { args: { timeout: PATCHED_TIMEOUT_MS, cwd: '/tmp' } },
    });
    expect(output.args).toBe(toolArguments);
    expect(output.args).toEqual({ command: 'ls', timeout: PATCHED_TIMEOUT_MS, cwd: '/tmp' });
  });

  test('tool.execute.before validates the arguments patch shape', () => {
    expectMutationRejection({ event: 'tool.execute.before', output: {}, patch: { args: 'flat' } }, /"args" must be a plain object/);
    expectMutationRejection(
      { event: 'tool.execute.before', output: {}, patch: { argv: {} } },
      /unsupported field "argv" in tool\.execute\.before mutation/,
    );
  });
});

describe('mutation-appliers (tool.execute.after and shell.env)', () => {
  test('tool.execute.after assigns title/output and merges metadata without replacing the target', () => {
    const metadata = { duration: 1 };
    const output: Record<string, unknown> = { title: 'old', output: 'old result', metadata };
    applyHookMutation({
      event: 'tool.execute.after',
      output,
      patch: { title: 'new', output: 'patched result', metadata: { retries: 1 } },
    });
    expect(output.title).toBe('new');
    expect(output.output).toBe('patched result');
    expect(output.metadata).toBe(metadata);
    expect(output.metadata).toEqual({ duration: 1, retries: 1 });
  });

  test('tool.execute.after validates field types', () => {
    expectMutationRejection({ event: 'tool.execute.after', output: {}, patch: { title: false } }, /"title" must be a string/);
    expectMutationRejection({ event: 'tool.execute.after', output: {}, patch: { output: false } }, /"output" must be a string/);
    expectMutationRejection({ event: 'tool.execute.after', output: {}, patch: { metadata: 'tags' } }, /"metadata" must be a plain object/);
  });

  test('shell.env shallow-merges environment variables without replacing the target', () => {
    const environment = { PATH: '/bin', CI: '0' };
    const output: Record<string, unknown> = { env: environment };
    applyHookMutation({ event: 'shell.env', output, patch: { env: { CI: '1', DEBUG: 'true' } } });
    expect(output.env).toBe(environment);
    expect(output.env).toEqual({ PATH: '/bin', CI: '1', DEBUG: 'true' });
  });

  test('shell.env rejects non-string environment values', () => {
    expectMutationRejection({ event: 'shell.env', output: {}, patch: { env: { CI: 1 } } }, /"env\.CI" must be a string/);
    expectMutationRejection({ event: 'shell.env', output: {}, patch: { env: ['CI'] } }, /"env" must be a plain object/);
  });

  test('rejects unknown patch fields per event', () => {
    expectMutationRejection(
      { event: 'tool.execute.after', output: { output: '' }, patch: { stdout: 'x' } },
      /unsupported field "stdout" in tool\.execute\.after mutation/,
    );
    expectMutationRejection({ event: 'shell.env', output: {}, patch: { environment: {} } }, /unsupported field "environment" in shell\.env mutation/);
  });
});

describe('mutation-appliers (protocol guards)', () => {
  test('rejects mutation application for unsupported events', () => {
    expectMutationRejection({ event: 'config', output: {}, patch: {} }, /event "config" does not support mutations/);
    expectMutationRejection({ event: 'event', output: {}, patch: {} }, /event "event" does not support mutations/);
    expectMutationRejection({ event: 'session.idle', output: {}, patch: {} }, /event "session\.idle" does not support mutations/);
  });

  test('rejects a missing mutation target output', () => {
    expectMutationRejection({ event: 'chat.params', output: undefined, patch: {} }, /mutation target output is missing/);
  });

  test('rejects a non-object patch', () => {
    expectMutationRejection({ event: 'tool.execute.after', output: {}, patch: 'flat' }, /"mutate" must be a plain object/);
    expectMutationRejection({ event: 'tool.execute.after', output: {}, patch: ['list'] }, /"mutate" must be a plain object/);
  });
});
