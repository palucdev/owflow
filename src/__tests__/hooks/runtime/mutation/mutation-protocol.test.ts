import { describe, expect, test } from 'bun:test';
import { buildMutationNotice, isMutableHookEvent, MutationProtocolError, parseMutationEnvelope } from '../../../../hooks/runtime/mutation/mutation-protocol.js';
import { HookEventName, HostEventName } from '../../../../types/hook-types.js';

const envelope = (mutate: unknown, hint = 'do the thing'): string => JSON.stringify({ $owflow: 1, mutate, hint });

const BLANK_HINT_SPACES = 3;

const MUTABLE_EVENT_NAMES: readonly string[] = [
  'chat.message',
  'chat.params',
  'chat.headers',
  'command.execute.before',
  'tool.definition',
  'tool.execute.before',
  'tool.execute.after',
  'shell.env',
];
const EXPECTED_MUTABLE_EVENT_COUNT = 8;

const expectEnvelopeRejection = (payload: string, pattern: RegExp): void => {
  const parse = () => parseMutationEnvelope(payload);
  expect(parse).toThrow(MutationProtocolError);
  expect(parse).toThrow(pattern);
};

describe('mutation-protocol (parseMutationEnvelope)', () => {
  test('parses a valid envelope with $owflow, mutate, hint, and optional reason', () => {
    const payload = JSON.stringify({ $owflow: 1, mutate: { output: 'patched' }, hint: 'Use lint', reason: 'failed check' });
    expect(parseMutationEnvelope(payload)).toEqual({
      kind: 'mutation',
      envelope: { $owflow: 1, mutate: { output: 'patched' }, hint: 'Use lint', reason: 'failed check' },
    });
  });

  test('omits the reason field when the envelope does not provide one', () => {
    const parsed = parseMutationEnvelope(envelope({ title: 'kept' }, 'scoped'));
    expect(parsed).toEqual({ kind: 'mutation', envelope: { $owflow: 1, mutate: { title: 'kept' }, hint: 'scoped' } });
    expect(parsed.kind === 'mutation' && 'reason' in parsed.envelope).toBe(false);
  });

  test('trims surrounding whitespace before detecting the envelope candidate', () => {
    const wrapped = `\n  ${envelope({ env: { CI: 'on' } }, 'wrapped')}\n  `;
    expect(parseMutationEnvelope(wrapped)).toEqual({
      kind: 'mutation',
      envelope: { $owflow: 1, mutate: { env: { CI: 'on' } }, hint: 'wrapped' },
    });
  });

  test('ignores plain text, ordinary JSON, broken JSON, and empty stdout', () => {
    expect(parseMutationEnvelope('plain log line\n')).toEqual({ kind: 'none' });
    expect(parseMutationEnvelope(JSON.stringify({ message: 'ordinary json log' }))).toEqual({ kind: 'none' });
    expect(parseMutationEnvelope('not json {')).toEqual({ kind: 'none' });
    expect(parseMutationEnvelope('{"$owflow":1,"mutate":')).toEqual({ kind: 'none' });
    expect(parseMutationEnvelope('[{"$owflow":1}]')).toEqual({ kind: 'none' });
    expect(parseMutationEnvelope('')).toEqual({ kind: 'none' });
  });

  test('rejects a wrong protocol version', () => {
    expectEnvelopeRejection(JSON.stringify({ $owflow: 2, mutate: {}, hint: 'x' }), /unsupported \$owflow version 2 \(expected 1\)/);
    expectEnvelopeRejection(JSON.stringify({ $owflow: '2', mutate: {}, hint: 'x' }), /unsupported \$owflow version 2 \(expected 1\)/);
  });

  test('rejects missing or non-object mutate', () => {
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, hint: 'x' }), /"mutate" must be a plain object/);
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: [], hint: 'x' }), /"mutate" must be a plain object/);
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: 'x', hint: 'x' }), /"mutate" must be a plain object/);
  });

  test('rejects missing, blank, or non-string hint', () => {
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: {} }), /"hint" must be a non-empty string/);
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: {}, hint: ' '.repeat(BLANK_HINT_SPACES) }), /"hint" must be a non-empty string/);
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: {}, hint: 3 }), /"hint" must be a non-empty string/);
  });

  test('rejects unknown top-level fields and non-string reason', () => {
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: {}, hint: 'x', extra: true }), /unsupported field "extra" in mutation envelope/);
    expectEnvelopeRejection(JSON.stringify({ $owflow: 1, mutate: {}, hint: 'x', reason: 7 }), /"reason" must be a string/);
  });
});

describe('mutation-protocol (MutationProtocolError)', () => {
  test('carries the protocol error name and message', () => {
    const error = new MutationProtocolError('mutation detail');
    expect(error.name).toBe('MutationProtocolError');
    expect(error.message).toBe('mutation detail');
  });
});

describe('mutation-protocol (isMutableHookEvent)', () => {
  test('recognizes exactly the eight stable mutable hooks', () => {
    expect(MUTABLE_EVENT_NAMES).toHaveLength(EXPECTED_MUTABLE_EVENT_COUNT);
    for (const event of MUTABLE_EVENT_NAMES) {
      expect(isMutableHookEvent(event)).toBe(true);
    }
    expect(isMutableHookEvent(HookEventName.ToolExecuteAfter)).toBe(true);
  });

  test('rejects config, event, and dispose lifecycle names', () => {
    expect(isMutableHookEvent('config')).toBe(false);
    expect(isMutableHookEvent('event')).toBe(false);
    expect(isMutableHookEvent('dispose')).toBe(false);
    expect(isMutableHookEvent(HookEventName.Config)).toBe(false);
  });

  test('rejects host events and experimental names', () => {
    expect(isMutableHookEvent('session.idle')).toBe(false);
    expect(isMutableHookEvent(HostEventName.FileEdited)).toBe(false);
    expect(isMutableHookEvent(HookEventName.ExperimentalSessionCompacting)).toBe(false);
    expect(isMutableHookEvent(HookEventName.ExperimentalTextComplete)).toBe(false);
    expect(isMutableHookEvent('experimental.chat.messages.transform')).toBe(false);
  });
});

describe('mutation-protocol (buildMutationNotice)', () => {
  test('produces exactly [<hook-name>]: Hint: <text>', () => {
    expect(buildMutationNotice('tool-execute-after', 'Remove unused imports before re-running.')).toBe(
      '[tool-execute-after]: Hint: Remove unused imports before re-running.',
    );
  });

  test('trims surrounding whitespace from the hint text', () => {
    expect(buildMutationNotice('chat-message', '  trimmed  ')).toBe('[chat-message]: Hint: trimmed');
  });
});
