import { spyOn } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

// Pure content builders carrying the bridge-files contract forward: every suite
// seeds the exact version-1 schemas the server tracker and the TUI store read.
export interface StatusSnapshotEntry {
  readonly event: string;
  readonly status: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly durationMs?: number;
  readonly reason?: string;
  readonly sessionID?: string;
  readonly exitCode?: number;
}

export const statusSnapshotContent = (entry: StatusSnapshotEntry): string => {
  const { event, ...entryFields } = entry;
  return JSON.stringify({ version: 1, pid: 1, workspace: '', updatedAt: entry.finishedAt ?? entry.startedAt, hooks: { [event]: entryFields } });
};

export const disableDocumentContent = (disables: Record<string, readonly string[]>): string => JSON.stringify({ version: 1, disables });

export const logRecordLine = (record: unknown): string => `${JSON.stringify(record)}\n`;

// Static in-memory fs mock: a flat Map<path, entry> with implicit directories
// (an ancestor of any seeded path exists and readdirSync derives children).
// Real filesystem I/O is only permitted in src/__tests__/integration/*.test.ts.
interface VirtualEntry {
  readonly kind: 'file' | 'symlink';
  content: string;
  mtimeMs: number;
}

interface VirtualDescriptor {
  readonly filePath: string;
  readonly flags: number;
}

type VirtualFiles = Map<string, VirtualEntry>;
type VirtualDescriptors = Map<number, VirtualDescriptor>;

export interface VirtualWorkspace {
  readonly temporaryDirectory: string;
  readonly hooksDirectory: string;
  readonly statusFile: string;
  readonly disableFile: string;
  readonly write: (file: string, content: string) => void;
  readonly symlink: (target: string, linkPath: string) => void;
}

const VIRTUAL_ROOT = '/virtual';
const VIRTUAL_MTIME_EPOCH_MS = 1_700_000_000_000;
const VIRTUAL_FD_SEED = 100;
const MAX_SYMLINK_HOPS = 8;

// Bun runs every test file in one process with shared module caches, so the
// clock never resets: strictly increasing mtimes plus per-suite path prefixes
// make cross-file (mtimeMs, size) cache collisions impossible.
const virtualClock = { mtimeMs: VIRTUAL_MTIME_EPOCH_MS, fd: VIRTUAL_FD_SEED };

const nextMtimeMs = (): number => {
  virtualClock.mtimeMs += 1;
  return virtualClock.mtimeMs;
};

const isNever = (): boolean => false;

const virtualError = (code: string, target: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: no such file or directory, ${target}`), { code, path: target });

const followEntry = (files: VirtualFiles, target: string): VirtualEntry | undefined => {
  let entry = files.get(target);
  let hops = MAX_SYMLINK_HOPS;
  while (entry?.kind === 'symlink' && hops > 0) {
    entry = files.get(entry.content);
    hops -= 1;
  }
  return entry?.kind === 'symlink' ? undefined : entry;
};

const isDirectoryPath = (files: VirtualFiles, target: string): boolean => {
  const prefix = `${target}${path.sep}`;
  for (const candidate of files.keys()) {
    if (candidate.startsWith(prefix)) {
      return true;
    }
  }
  return false;
};

const childNames = (files: VirtualFiles, directory: string): string[] => {
  const prefix = `${directory}${path.sep}`;
  const names = new Set<string>();
  for (const candidate of files.keys()) {
    if (!candidate.startsWith(prefix)) {
      continue;
    }
    const remainder = candidate.slice(prefix.length);
    const separatorIndex = remainder.indexOf(path.sep);
    names.add(separatorIndex === -1 ? remainder : remainder.slice(0, separatorIndex));
  }
  return [...names];
};

const makeStats = (entry: VirtualEntry) => ({
  isFile: () => entry.kind === 'file',
  isDirectory: isNever,
  isSymbolicLink: () => entry.kind === 'symlink',
  size: Buffer.byteLength(entry.content),
  mtimeMs: entry.mtimeMs,
});

const toText = (data: unknown): string => (typeof data === 'string' ? data : String(data));

const commitWrite = (files: VirtualFiles, write: { readonly key: string; readonly data: string; readonly flags: number }): void => {
  const existing = files.get(write.key);
  const content = existing === undefined || (write.flags & fs.constants.O_APPEND) === 0 ? write.data : `${existing.content}${write.data}`;
  files.set(write.key, { kind: 'file', content, mtimeMs: nextMtimeMs() });
};

const readFileImpl = (files: VirtualFiles): typeof fs.readFileSync =>
  ((target: fs.PathLike): string => {
    const key = String(target);
    const entry = followEntry(files, key);
    if (entry === undefined) {
      throw virtualError('ENOENT', key);
    }
    return entry.content;
  }) as unknown as typeof fs.readFileSync;

const statReaderImpl = (files: VirtualFiles, shouldFollowLinks: boolean): typeof fs.lstatSync =>
  ((target: fs.PathLike) => {
    const key = String(target);
    const entry = shouldFollowLinks ? followEntry(files, key) : files.get(key);
    if (entry !== undefined) {
      return makeStats(entry);
    }
    if (!isDirectoryPath(files, key)) {
      throw virtualError('ENOENT', key);
    }
    return { isFile: isNever, isDirectory: (): boolean => true, isSymbolicLink: isNever, size: 0, mtimeMs: VIRTUAL_MTIME_EPOCH_MS };
  }) as unknown as typeof fs.lstatSync;

const existsImpl = (files: VirtualFiles): typeof fs.existsSync =>
  ((target: fs.PathLike): boolean => files.has(String(target)) || isDirectoryPath(files, String(target))) as unknown as typeof fs.existsSync;

const readdirImpl = (files: VirtualFiles): typeof fs.readdirSync =>
  ((target: fs.PathLike, options?: { readonly withFileTypes?: boolean }): unknown => {
    const key = String(target);
    const names = childNames(files, key);
    if (names.length === 0 && !isDirectoryPath(files, key)) {
      throw virtualError('ENOENT', key);
    }
    if (options?.withFileTypes !== true) {
      return names;
    }
    return names.map((name) => {
      const childPath = path.join(key, name);
      const entry = files.get(childPath);
      return {
        name,
        isFile: () => entry?.kind === 'file',
        isDirectory: () => entry === undefined && isDirectoryPath(files, childPath),
        isSymbolicLink: () => entry?.kind === 'symlink',
      };
    });
  }) as unknown as typeof fs.readdirSync;

const realpathImpl = (): typeof fs.realpathSync => String as unknown as typeof fs.realpathSync;

const openImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.openSync =>
  ((target: fs.PathLike, flags: number): number => {
    const key = String(target);
    if (!files.has(key)) {
      if ((flags & fs.constants.O_CREAT) === 0) {
        throw virtualError('ENOENT', key);
      }
      files.set(key, { kind: 'file', content: '', mtimeMs: nextMtimeMs() });
    }
    virtualClock.fd += 1;
    descriptors.set(virtualClock.fd, { filePath: key, flags });
    return virtualClock.fd;
  }) as unknown as typeof fs.openSync;

const readSyncImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.readSync =>
  ((...readCall: readonly [number, Buffer, number?, number?, number?]): number => {
    const [descriptor, buffer, offset = 0, length = 0, position] = readCall;
    const target = descriptors.get(descriptor);
    const entry = target === undefined ? undefined : files.get(target.filePath);
    if (entry === undefined) {
      throw virtualError('EBADF', String(descriptor));
    }
    const from = typeof position === 'number' ? position : 0;
    return Buffer.from(entry.content).copy(buffer, offset, from, from + length);
  }) as unknown as typeof fs.readSync;

const writeFileImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.writeFileSync =>
  ((...writeCall: Parameters<typeof fs.writeFileSync>): void => {
    const [target, data] = writeCall;
    if (typeof target === 'number') {
      const descriptor = descriptors.get(target);
      if (descriptor === undefined) {
        throw virtualError('EBADF', String(target));
      }
      commitWrite(files, { key: descriptor.filePath, data: toText(data), flags: descriptor.flags });
      return;
    }
    commitWrite(files, { key: String(target), data: toText(data), flags: 0 });
  }) as unknown as typeof fs.writeFileSync;

const writeSyncImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.writeSync =>
  writeFileImpl(files, descriptors) as unknown as typeof fs.writeSync;

const closeImpl = (descriptors: VirtualDescriptors): typeof fs.closeSync =>
  ((descriptor: number) => descriptors.delete(descriptor)) as unknown as typeof fs.closeSync;

const renameImpl = (files: VirtualFiles): typeof fs.renameSync =>
  ((from: fs.PathLike, to: fs.PathLike): void => {
    const source = String(from);
    const entry = files.get(source);
    if (entry === undefined) {
      throw virtualError('ENOENT', source);
    }
    files.delete(source);
    files.set(String(to), entry);
  }) as unknown as typeof fs.renameSync;

const unlinkImpl = (files: VirtualFiles): typeof fs.unlinkSync =>
  ((target: fs.PathLike): void => {
    if (!files.delete(String(target))) {
      throw virtualError('ENOENT', String(target));
    }
  }) as unknown as typeof fs.unlinkSync;

const mkdirImpl = (): typeof fs.mkdirSync => String as unknown as typeof fs.mkdirSync;

const symlinkImpl = (files: VirtualFiles): typeof fs.symlinkSync =>
  ((target: fs.PathLike, linkPath: fs.PathLike): void => {
    files.set(String(linkPath), { kind: 'symlink', content: String(target), mtimeMs: nextMtimeMs() });
  }) as unknown as typeof fs.symlinkSync;

const buildWorkspace = (suiteName: string): VirtualWorkspace => {
  const root = path.join(VIRTUAL_ROOT, suiteName);
  return {
    temporaryDirectory: root,
    hooksDirectory: path.join(root, '.owflow', 'hooks'),
    statusFile: path.join(root, 'status.json'),
    disableFile: path.join(root, 'disabled.json'),
    write: (file: string, content: string): void => fs.writeFileSync(file, content),
    symlink: (target: string, linkPath: string): void => fs.symlinkSync(target, linkPath),
  };
};

export const installVirtualFs = (suiteName: string): VirtualWorkspace => {
  const files = new Map<string, VirtualEntry>();
  const descriptors = new Map<number, VirtualDescriptor>();
  spyOn(fs, 'readFileSync').mockImplementation(readFileImpl(files));
  spyOn(fs, 'lstatSync').mockImplementation(statReaderImpl(files, false));
  spyOn(fs, 'statSync').mockImplementation(statReaderImpl(files, true) as unknown as typeof fs.statSync);
  spyOn(fs, 'existsSync').mockImplementation(existsImpl(files));
  spyOn(fs, 'readdirSync').mockImplementation(readdirImpl(files));
  spyOn(fs, 'realpathSync').mockImplementation(realpathImpl());
  spyOn(fs, 'openSync').mockImplementation(openImpl(files, descriptors));
  spyOn(fs, 'readSync').mockImplementation(readSyncImpl(files, descriptors));
  spyOn(fs, 'writeFileSync').mockImplementation(writeFileImpl(files, descriptors));
  spyOn(fs, 'writeSync').mockImplementation(writeSyncImpl(files, descriptors));
  spyOn(fs, 'closeSync').mockImplementation(closeImpl(descriptors));
  spyOn(fs, 'renameSync').mockImplementation(renameImpl(files));
  spyOn(fs, 'unlinkSync').mockImplementation(unlinkImpl(files));
  spyOn(fs, 'mkdirSync').mockImplementation(mkdirImpl());
  spyOn(fs, 'symlinkSync').mockImplementation(symlinkImpl(files));
  return buildWorkspace(suiteName);
};

// Mirrors createWorkspaceHarness: the holder object keeps every assignment off
// top-level variables (unicorn/no-top-level-assignment-in-function) while
// setup/afterEach bracket each test with install and mock.restore().
export const createVirtualFsHarness = (suiteName: string) => {
  const active: { current?: VirtualWorkspace } = {};
  return {
    workspace: (): VirtualWorkspace => {
      const workspace = active.current;
      if (workspace === undefined) {
        throw new Error(`Virtual workspace '${suiteName}' is only available inside a running test`);
      }
      return workspace;
    },
    setup: (): void => {
      active.current = installVirtualFs(suiteName);
    },
  };
};
