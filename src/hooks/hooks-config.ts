import fs from 'node:fs';
import path from 'node:path';
import { HookEventName, type EventName, type HookRetryConfig, type RetryConfiguredEvent } from '../types/hook-types.js';

export const HOOKS_CONFIG_FILENAME = 'hooks.json';
export const DEFAULT_TOOL_RETRIES = 2;

export const EMPTY_HOOK_RETRY_CONFIG: HookRetryConfig = { retries: {} };

const RETRY_CONFIGURED_EVENTS: readonly RetryConfiguredEvent[] = [HookEventName.ToolExecuteBefore, HookEventName.ToolExecuteAfter];
const RETRY_EVENT_NAMES = new Set<string>(RETRY_CONFIGURED_EVENTS);

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isRetryConfiguredEvent = (event: string): event is RetryConfiguredEvent => RETRY_EVENT_NAMES.has(event);

const readConfigSource = (configPath: string): string => {
  try {
    return fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to read ${HOOKS_CONFIG_FILENAME}: ${detail}`, { cause: error });
  }
};

const parseJsonSource = (source: string): unknown => {
  try {
    return JSON.parse(source);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to parse ${HOOKS_CONFIG_FILENAME}: ${detail}`, { cause: error });
  }
};

const parseConfigDocument = (source: string): Record<string, unknown> => {
  const parsed = parseJsonSource(source);
  if (!isPlainObject(parsed)) {
    throw new Error(`${HOOKS_CONFIG_FILENAME} must contain a JSON object`);
  }
  return parsed;
};

const validateRetriesField = (configDocument: Record<string, unknown>): Record<string, unknown> => {
  for (const field of Object.keys(configDocument)) {
    if (field !== 'retries') {
      throw new Error(`${HOOKS_CONFIG_FILENAME} does not support field "${field}"`);
    }
  }
  const retries = configDocument.retries;
  if (retries === undefined) {
    throw new Error(`${HOOKS_CONFIG_FILENAME} requires a "retries" object`);
  }
  if (!isPlainObject(retries)) {
    throw new Error('"retries" must be an object keyed by tool event names');
  }
  return retries;
};

const validateRetryCount = (event: RetryConfiguredEvent, value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`retries for "${event}" must be an integer >= 0`);
  }
  return value;
};

const collectRetries = (retries: Record<string, unknown>): HookRetryConfig['retries'] => {
  const validated: Partial<Record<RetryConfiguredEvent, number>> = {};
  for (const [event, value] of Object.entries(retries)) {
    if (!isRetryConfiguredEvent(event)) {
      throw new Error(`event "${event}" does not support retry configuration`);
    }
    validated[event] = validateRetryCount(event, value);
  }
  return validated;
};

export const loadHookRetryConfig = (hooksDirectory: string): HookRetryConfig => {
  const configPath = path.join(hooksDirectory, HOOKS_CONFIG_FILENAME);
  if (!fs.existsSync(configPath)) {
    return EMPTY_HOOK_RETRY_CONFIG;
  }
  const configDocument = parseConfigDocument(readConfigSource(configPath));
  return { retries: collectRetries(validateRetriesField(configDocument)) };
};

export const resolveMaxAttempts = (config: HookRetryConfig, event: EventName): number => {
  const retries = isRetryConfiguredEvent(event) ? config.retries[event] : undefined;
  return (retries ?? DEFAULT_TOOL_RETRIES) + 1;
};
