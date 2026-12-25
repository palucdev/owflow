import fs from 'node:fs';
import path from 'node:path';

// Per-op implementation table for the static in-memory fs mock. The public
// surface — content builders, installVirtualFs, createVirtualFsHarness — lives
// in virtual-fs.ts; this module only turns the shared map stores into the
// fs.* implementations the spies install. Real filesystem I/O is permitted
// only in src/__tests__/integration/*.test.ts.

interface VirtualEntry {
  readonly kind: 'file' | 'symlink';
  content: string;
  mtimeMs: number;
}

interface VirtualDescriptor {
  readonly filePath: string;
  readonly flags: number;
}

export type VirtualFiles = Map<string, VirtualEntry>;
export type VirtualDescriptors = Map<number, VirtualDescriptor>;

export interface VirtualStores {
  readonly files: VirtualFiles;
  readonly descriptors: VirtualDescriptors;
}

export const createVirtualStores = (): VirtualStores => ({ files: new Map(), descriptors: new Map() });

// fs.constants.O_NOFOLLOW is undefined on Windows (the production writers guard
// symlinks via lstat instead); the POSIX value keeps the mock's ELOOP branch
// exercisable on every platform. Only the mock ever interprets this bit — real
// filesystem opens never see it.
const POSIX_O_NOFOLLOW = 131_072;
export const VIRTUAL_O_NOFOLLOW: number = fs.constants.O_NOFOLLOW ?? POSIX_O_NOFOLLOW;

const VIRTUAL_MTIME_EPOCH_MS = 1_700_000_000_000;
const VIRTUAL_FD_SEED = 100;
const MKDTEMP_SUFFIX_LENGTH = 6;
const MAX_SYMLINK_HOPS = 8;

// Bun runs every test file in one process with shared module caches, so the
// clock never resets: strictly increasing mtimes plus per-suite path prefixes
// make cross-file (mtimeMs, size) cache collisions impossible.
const virtualClock = { mtimeMs: VIRTUAL_MTIME_EPOCH_MS, fd: VIRTUAL_FD_SEED, temp: 0 };

const nextMtimeMs = (): number => {
  virtualClock.mtimeMs += 1;
  return virtualClock.mtimeMs;
};

const isNever = (): boolean => false;

const virtualError = (code: string, target: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: no such file or directory, ${target}`), { code, path: target });

const loopError = (target: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`ELOOP: too many levels of symbolic links, ${target}`), { code: 'ELOOP', path: target });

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

const descendantKeys = (files: VirtualFiles, root: string): readonly string[] => {
  const prefix = `${root}${path.sep}`;
  return files
    .keys()
    .filter((candidate) => candidate.startsWith(prefix))
    .toArray();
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

export const readFileImpl = (files: VirtualFiles): typeof fs.readFileSync =>
  ((target: fs.PathLike): string => {
    const key = String(target);
    const entry = followEntry(files, key);
    if (entry === undefined) {
      throw virtualError('ENOENT', key);
    }
    return entry.content;
  }) as unknown as typeof fs.readFileSync;

export const statReaderImpl = (files: VirtualFiles, shouldFollowLinks: boolean): typeof fs.lstatSync =>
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

export const existsImpl = (files: VirtualFiles): typeof fs.existsSync =>
  ((target: fs.PathLike): boolean => files.has(String(target)) || isDirectoryPath(files, String(target))) as unknown as typeof fs.existsSync;

export const readdirImpl = (files: VirtualFiles): typeof fs.readdirSync =>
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

export const realpathImpl = (): typeof fs.realpathSync => String as unknown as typeof fs.realpathSync;

export const openImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.openSync =>
  ((target: fs.PathLike, flags: number): number => {
    const key = String(target);
    const entry = files.get(key);
    if (entry?.kind === 'symlink' && (flags & VIRTUAL_O_NOFOLLOW) !== 0) {
      throw loopError(key);
    }
    if (entry === undefined) {
      if ((flags & fs.constants.O_CREAT) === 0) {
        throw virtualError('ENOENT', key);
      }
      files.set(key, { kind: 'file', content: '', mtimeMs: nextMtimeMs() });
    }
    virtualClock.fd += 1;
    descriptors.set(virtualClock.fd, { filePath: key, flags });
    return virtualClock.fd;
  }) as unknown as typeof fs.openSync;

export const readSyncImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.readSync =>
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

export const writeFileImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.writeFileSync =>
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

export const writeSyncImpl = (files: VirtualFiles, descriptors: VirtualDescriptors): typeof fs.writeSync =>
  writeFileImpl(files, descriptors) as unknown as typeof fs.writeSync;

export const closeImpl = (descriptors: VirtualDescriptors): typeof fs.closeSync =>
  ((descriptor: number) => descriptors.delete(descriptor)) as unknown as typeof fs.closeSync;

export const renameImpl = (files: VirtualFiles): typeof fs.renameSync =>
  ((from: fs.PathLike, to: fs.PathLike): void => {
    const source = String(from);
    const entry = files.get(source);
    if (entry === undefined) {
      throw virtualError('ENOENT', source);
    }
    files.delete(source);
    files.set(String(to), entry);
  }) as unknown as typeof fs.renameSync;

export const unlinkImpl = (files: VirtualFiles): typeof fs.unlinkSync =>
  ((target: fs.PathLike): void => {
    if (!files.delete(String(target))) {
      throw virtualError('ENOENT', String(target));
    }
  }) as unknown as typeof fs.unlinkSync;

export const mkdirImpl = (): typeof fs.mkdirSync => String as unknown as typeof fs.mkdirSync;

export const symlinkImpl = (files: VirtualFiles): typeof fs.symlinkSync =>
  ((target: fs.PathLike, linkPath: fs.PathLike): void => {
    files.set(String(linkPath), { kind: 'symlink', content: String(target), mtimeMs: nextMtimeMs() });
  }) as unknown as typeof fs.symlinkSync;

const didRemoveDescendants = (files: VirtualFiles, root: string): boolean => {
  const prefix = `${root}${path.sep}`;
  let didRemove = false;
  for (const candidate of files.keys()) {
    if (!candidate.startsWith(prefix)) continue;
    files.delete(candidate);
    didRemove = true;
  }
  return didRemove;
};

export const rmImpl = (files: VirtualFiles): typeof fs.rmSync =>
  ((target: fs.PathLike, options?: { readonly recursive?: boolean; readonly force?: boolean }): void => {
    const key = String(target);
    const didDeleteEntry = files.delete(key);
    const didDeleteDescendants = options?.recursive === true && didRemoveDescendants(files, key);
    if (!didDeleteEntry && !didDeleteDescendants && options?.force !== true) {
      throw virtualError('ENOENT', key);
    }
  }) as unknown as typeof fs.rmSync;

const copyEntry = (entry: VirtualEntry): VirtualEntry => ({ kind: entry.kind, content: entry.content, mtimeMs: nextMtimeMs() });

const copyDescendant = (files: VirtualFiles, mapping: { readonly sourceKey: string; readonly destinationKey: string; readonly descendant: string }): void => {
  const descendantEntry = files.get(mapping.descendant);
  if (descendantEntry === undefined) {
    return;
  }
  const relativeKey = mapping.descendant.slice(`${mapping.sourceKey}${path.sep}`.length);
  files.set(path.join(mapping.destinationKey, relativeKey), copyEntry(descendantEntry));
};

export const cpImpl = (files: VirtualFiles): typeof fs.cpSync =>
  ((source: fs.PathLike, destination: fs.PathLike): void => {
    const sourceKey = String(source);
    const destinationKey = String(destination);
    const sourceEntry = files.get(sourceKey);
    const descendants = descendantKeys(files, sourceKey);
    if (sourceEntry === undefined && descendants.length === 0) {
      throw virtualError('ENOENT', sourceKey);
    }
    if (sourceEntry !== undefined) {
      files.set(destinationKey, copyEntry(sourceEntry));
    }
    for (const descendant of descendants) {
      copyDescendant(files, { sourceKey, destinationKey, descendant });
    }
  }) as unknown as typeof fs.cpSync;

export const mkdtempImpl = (): typeof fs.mkdtempSync =>
  ((prefix: fs.PathLike): string => {
    virtualClock.temp += 1;
    return `${String(prefix)}${String(virtualClock.temp).padStart(MKDTEMP_SUFFIX_LENGTH, '0')}`;
  }) as unknown as typeof fs.mkdtempSync;
