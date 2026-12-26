import { OWFLOW_MUTATION_VERSION, type OwflowMutationEnvelope } from '../../../types/hook-mutation-types.js';

export class MutationProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MutationProtocolError';
  }
}

export type ParsedMutation =
  | { readonly kind: 'none' }
  | { readonly kind: 'mutation'; readonly envelope: OwflowMutationEnvelope };

const ENVELOPE_FIELD_NAMES = new Set<string>(['$owflow', 'mutate', 'hint', 'reason']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseProtocolCandidate = (rawStdout: string): Record<string, unknown> | undefined => {
  const trimmed = rawStdout.trim();
  if (!trimmed.startsWith('{')) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  return isPlainObject(parsed) && '$owflow' in parsed ? parsed : undefined;
};

const rejectUnknownEnvelopeFields = (parsed: Record<string, unknown>): void => {
  for (const field of Object.keys(parsed)) {
    if (!ENVELOPE_FIELD_NAMES.has(field)) {
      throw new MutationProtocolError(`unsupported field "${field}" in mutation envelope`);
    }
  }
};

const validateEnvelope = (parsed: Record<string, unknown>): OwflowMutationEnvelope => {
  if (parsed.$owflow !== OWFLOW_MUTATION_VERSION) {
    throw new MutationProtocolError(`unsupported $owflow version ${String(parsed.$owflow)} (expected ${OWFLOW_MUTATION_VERSION})`);
  }
  rejectUnknownEnvelopeFields(parsed);
  if (!isPlainObject(parsed.mutate)) {
    throw new MutationProtocolError('"mutate" must be a plain object');
  }
  const hint = parsed.hint;
  if (typeof hint !== 'string' || hint.trim().length === 0) {
    throw new MutationProtocolError('"hint" must be a non-empty string');
  }
  const reason = parsed.reason;
  if (reason !== undefined && typeof reason !== 'string') {
    throw new MutationProtocolError('"reason" must be a string');
  }
  return reason === undefined
    ? { $owflow: OWFLOW_MUTATION_VERSION, mutate: parsed.mutate, hint }
    : { $owflow: OWFLOW_MUTATION_VERSION, mutate: parsed.mutate, hint, reason };
};

export const parseMutationEnvelope = (rawStdout: string): ParsedMutation => {
  const parsed = parseProtocolCandidate(rawStdout);
  return parsed === undefined ? { kind: 'none' } : { kind: 'mutation', envelope: validateEnvelope(parsed) };
};
