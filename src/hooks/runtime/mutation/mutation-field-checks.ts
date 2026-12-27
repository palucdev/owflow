import { MutationProtocolError } from './mutation-envelope.js';

export function failMutation(detail: string): never {
  throw new MutationProtocolError(detail);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
