import fs from 'node:fs';
import path from 'node:path';
import { parseDisableDocument, type DisableDocument } from '../hooks/runtime/disable-document.js';

export interface DisableEntryOptions {
  readonly file: string;
  readonly stem: string;
  readonly scope: string;
}

export interface DisabledStemsOptions {
  readonly file: string;
  readonly scope: string;
}

const DIRECTORY_PERMISSIONS = 0o700;
const DISABLE_FILE_PERMISSIONS = 0o600;

const readDisableDocument = (file: string): DisableDocument | undefined => {
  try {
    const stat = fs.lstatSync(file);
    return stat.isSymbolicLink() || !stat.isFile() ? undefined : parseDisableDocument(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

const writeDisableDocument = (file: string, disables: Record<string, readonly string[]>): void => {
  const nonce = crypto.randomUUID();
  const temporaryFile = `${file}.${process.pid}.${nonce}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIRECTORY_PERMISSIONS });
    try {
      if (fs.lstatSync(file).isSymbolicLink()) {
        return;
      }
    } catch (error: unknown) {
      const errorRecord = error as { code?: string } | undefined;
      if (errorRecord?.code !== 'ENOENT') {
        return;
      }
    }
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0);
    const fileDescriptor = fs.openSync(temporaryFile, flags, DISABLE_FILE_PERMISSIONS);
    try {
      fs.writeFileSync(fileDescriptor, JSON.stringify({ version: 1, disables }), { encoding: 'utf8' });
    } finally {
      fs.closeSync(fileDescriptor);
    }
    fs.renameSync(temporaryFile, file);
  } catch {
    try {
      fs.unlinkSync(temporaryFile);
    } catch {
      // the atomic swap can fail before the temp file exists
    }
    // Best-effort disable persistence never affects the TUI slot render.
  }
};

export const writeDisableEntry = (options: DisableEntryOptions): void => {
  const { file, stem, scope } = options;
  const document: DisableDocument = readDisableDocument(file) ?? { version: 1, disables: {} };
  const scopes = document.disables[stem] ?? [];
  if (scopes.includes(scope)) {
    return;
  }
  writeDisableDocument(file, { ...document.disables, [stem]: [...scopes, scope] });
};

export const removeDisableEntry = (options: DisableEntryOptions): void => {
  const { file, stem, scope } = options;
  const document = readDisableDocument(file);
  if (document === undefined) {
    return;
  }
  const scopes = document.disables[stem];
  if (scopes === undefined || !scopes.includes(scope)) {
    return;
  }
  const remaining = scopes.filter((existing) => existing !== scope);
  const disables = { ...document.disables };
  if (remaining.length === 0) {
    delete disables[stem];
  } else {
    disables[stem] = remaining;
  }
  writeDisableDocument(file, disables);
};

export const readDisabledStems = (options: DisabledStemsOptions): ReadonlySet<string> => {
  const document = readDisableDocument(options.file);
  if (document === undefined) {
    return new Set<string>();
  }
  const stems = new Set<string>();
  for (const [stem, scopes] of Object.entries(document.disables)) {
    if (scopes.includes(options.scope)) {
      stems.add(stem);
    }
  }
  return stems;
};
