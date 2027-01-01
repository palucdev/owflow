import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createDefaultEnvironmentConfig, type EnvironmentConfig } from '../../utils/environment-config.js';
import { getUserTemporaryDirectory, workspaceKey } from '../hooks-persistence.js';

export const SESSION_FAILURE_STATE_VERSION = 1;

const STATE_FILE_PREFIX = 'owflow-hook-state';
const STATE_FILE_SUFFIX = '.json';
const SESSION_ID_MAX_LENGTH = 64;
const SESSION_ID_FALLBACK = 'session';
const SESSION_ID_DISALLOWED_CHARACTERS = /[^a-zA-Z0-9_-]/g;
const DIRECTORY_PERMISSIONS = 0o700;
const STATE_FILE_PERMISSIONS = 0o600;

export interface SessionFailureCounter {
  count: number;
  lastHint?: string;
}

export type SessionFailureCounters = Record<string, SessionFailureCounter>;

export interface SessionFailureStateDocument {
  version: number;
  sessionID: string;
  counters: SessionFailureCounters;
  updatedAt: number;
}

const trimBoundingHyphens = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && text.charAt(start) === '-') {
    start += 1;
  }
  while (end > start && text.charAt(end - 1) === '-') {
    end -= 1;
  }
  return text.slice(start, end);
};

export const sanitizeSessionFailureStateID = (sessionID: string): string => {
  const bounded = sessionID.replaceAll(SESSION_ID_DISALLOWED_CHARACTERS, '-').slice(0, SESSION_ID_MAX_LENGTH);
  const cleaned = trimBoundingHyphens(bounded);
  return cleaned.length > 0 ? cleaned : SESSION_ID_FALLBACK;
};

const buildStateFileName = (workspace: string, sessionID: string): string =>
  `${STATE_FILE_PREFIX}-${workspaceKey(workspace)}-${sanitizeSessionFailureStateID(sessionID)}${STATE_FILE_SUFFIX}`;

const resolveStateDirectory = (config: EnvironmentConfig): string => config.stateDirectory ?? getUserTemporaryDirectory(config);

export const resolveSessionFailureStateFile = (workspace: string, sessionID: string): string =>
  path.join(resolveStateDirectory(createDefaultEnvironmentConfig()), buildStateFileName(workspace, sessionID));

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const readPersistedCounter = (value: unknown): SessionFailureCounter | undefined => {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const { count, lastHint } = value;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    return undefined;
  }
  if (lastHint !== undefined && typeof lastHint !== 'string') {
    return undefined;
  }
  return lastHint === undefined ? { count } : { count, lastHint };
};

const readStateCounters = (file: string, sessionID: string): SessionFailureCounters => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      !isPlainObject(parsed) ||
      parsed.version !== SESSION_FAILURE_STATE_VERSION ||
      parsed.sessionID !== sessionID ||
      !isPlainObject(parsed.counters)
    ) {
      return {};
    }
    const validEntries = Object.entries(parsed.counters)
      .map((entry) => [entry[0], readPersistedCounter(entry[1])] as const)
      .filter((entry): entry is readonly [string, SessionFailureCounter] => entry[1] !== undefined);
    return Object.fromEntries(validEntries);
  } catch {
    // Corrupt or unreadable state counts as no persisted failures.
    return {};
  }
};

const isSymbolicLink = (file: string): boolean => {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

const removeQuietly = (file: string): void => {
  try {
    fs.unlinkSync(file);
  } catch {
    // Best-effort state persistence never affects hook execution.
  }
};

const writeStateFileAtomic = (file: string, document: SessionFailureStateDocument): void => {
  const temporaryFile = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIRECTORY_PERMISSIONS });
    if (isSymbolicLink(file)) {
      return;
    }
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0);
    const descriptor = fs.openSync(temporaryFile, flags, STATE_FILE_PERMISSIONS);
    try {
      fs.writeFileSync(descriptor, JSON.stringify(document), 'utf8');
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporaryFile, file);
  } catch {
    removeQuietly(temporaryFile);
  }
};

export interface SessionFailureStatePersistence {
  stateFile(sessionID: string): string;
  loadCounters(sessionID: string): SessionFailureCounters;
  saveCounters(sessionID: string, counters: SessionFailureCounters): void;
  deleteState(sessionID: string): void;
}

export interface SessionFailureStatePersistenceOptions {
  readonly workspace: string;
  readonly config?: EnvironmentConfig;
}

export const createSessionFailureStatePersistence = (options: SessionFailureStatePersistenceOptions): SessionFailureStatePersistence => {
  const directory = resolveStateDirectory(options.config ?? createDefaultEnvironmentConfig());
  const stateFile = (sessionID: string): string => path.join(directory, buildStateFileName(options.workspace, sessionID));
  return {
    stateFile,
    loadCounters: (sessionID: string): SessionFailureCounters => readStateCounters(stateFile(sessionID), sessionID),
    saveCounters: (sessionID: string, counters: SessionFailureCounters): void => {
      const document: SessionFailureStateDocument = {
        version: SESSION_FAILURE_STATE_VERSION,
        sessionID,
        counters,
        updatedAt: Date.now(),
      };
      writeStateFileAtomic(stateFile(sessionID), document);
    },
    deleteState: (sessionID: string): void => removeQuietly(stateFile(sessionID)),
  };
};
