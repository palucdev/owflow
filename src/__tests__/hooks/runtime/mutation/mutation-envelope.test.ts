import { describe, expect, test } from 'bun:test';
import { MutationProtocolError, parseMutationEnvelope } from '../../../../hooks/runtime/mutation/mutation-protocol.js';

const envelope = (mutate: unknown, hint = 'do the thing'): string => JSON.stringify({ $owflow: 1, mutate, hint });

const BLANK_HINT_SPACES = 3;

const expectEnvelopeRejection = (payload: string, pattern: RegExp): void => {
  const parse = () => parseMutationEnvelope(payload);
  expect(parse).toThrow(MutationProtocolError);
  expect(parse).toThrow(pattern);
};

describe('mutation-envelope (parseMutationEnvelope)', () => {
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

describe('mutation-envelope (MutationProtocolError)', () => {
  test('carries the protocol error name and message', () => {
    const error = new MutationProtocolError('mutation detail');
    expect(error.name).toBe('MutationProtocolError');
    expect(error.message).toBe('mutation detail');
  });
});
