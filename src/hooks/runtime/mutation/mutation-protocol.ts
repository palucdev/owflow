import { OWFLOW_MUTATION_VERSION, type MutableHookEvent, type OwflowMutationEnvelope } from '../../../types/hook-mutation-types.js';

export class MutationProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MutationProtocolError';
  }
}

export type ParsedMutation = { readonly kind: 'none' } | { readonly kind: 'mutation'; readonly envelope: OwflowMutationEnvelope };

const ENVELOPE_FIELD_NAMES = new Set<string>(['$owflow', 'mutate', 'hint', 'reason']);

const MUTABLE_EVENT_NAMES = new Set<string>([
  'chat.message',
  'chat.params',
  'chat.headers',
  'command.execute.before',
  'tool.definition',
  'tool.execute.before',
  'tool.execute.after',
  'shell.env',
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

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

export const isMutableHookEvent = (event: string): event is MutableHookEvent => MUTABLE_EVENT_NAMES.has(event);

export const buildMutationNotice = (hookName: string, hint: string): string => `[${hookName}]: Hint: ${hint.trim()}`;

export function failMutation(detail: string): never {
  throw new MutationProtocolError(detail);
}

export const assertPlainObject = (value: unknown, label: string): Record<string, unknown> => {
  if (!isPlainObject(value)) failMutation(`"${label}" must be a plain object`);
  return value;
};

export const assertString = (value: unknown, label: string): string => {
  if (typeof value !== 'string') failMutation(`"${label}" must be a string`);
  return value;
};

export const assertStringRecord = (value: unknown, label: string): Record<string, string> => {
  const record = assertPlainObject(value, label);
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== 'string') failMutation(`"${label}.${key}" must be a string`);
  }
  return record as Record<string, string>;
};

export interface AllowedKeysSpec {
  readonly allowed: readonly string[];
  readonly label: string;
}

export const assertAllowedKeys = (record: Record<string, unknown>, spec: AllowedKeysSpec): void => {
  for (const key of Object.keys(record)) {
    if (!spec.allowed.includes(key)) failMutation(`unsupported field "${key}" in ${spec.label}`);
  }
};

export const ensureObject = (value: unknown): Record<string, unknown> => (isPlainObject(value) ? value : {});

export const ensureArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const replaceArrayContents = (target: unknown[], replacement: unknown[]): void => {
  target.splice(0, target.length, ...replacement);
};

export const appendNoticePart = (output: Record<string, unknown>, notice: string): void => {
  const parts = ensureArray(output.parts);
  parts.push({ type: 'text', text: notice });
  output.parts = parts;
};
