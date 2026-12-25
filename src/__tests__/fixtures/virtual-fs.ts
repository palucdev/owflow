import { spyOn } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeImpl,
  cpImpl,
  createVirtualStores,
  existsImpl,
  mkdtempImpl,
  mkdirImpl,
  openImpl,
  readFileImpl,
  readSyncImpl,
  readdirImpl,
  realpathImpl,
  renameImpl,
  rmImpl,
  statReaderImpl,
  symlinkImpl,
  unlinkImpl,
  writeFileImpl,
  writeSyncImpl,
  type VirtualStores,
} from './virtual-fs-impls.js';

export { VIRTUAL_O_NOFOLLOW } from './virtual-fs-impls.js';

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
export interface VirtualWorkspace {
  readonly temporaryDirectory: string;
  readonly hooksDirectory: string;
  readonly statusFile: string;
  readonly disableFile: string;
  readonly write: (file: string, content: string) => void;
  readonly symlink: (target: string, linkPath: string) => void;
}

// The root must be device-qualified on win32 (C:\virtual or a UNC root):
// path.resolve in production code (forkTask) prepends the current drive to
// device-less rooted paths, which would then miss the exact-string keys of the
// virtual Map. POSIX keeps the /virtual root byte-identical.
const VIRTUAL_ROOT = path.join(path.parse(process.cwd()).root, 'virtual');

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

const installReaderSpies = (stores: VirtualStores): void => {
  spyOn(fs, 'readFileSync').mockImplementation(readFileImpl(stores.files));
  spyOn(fs, 'lstatSync').mockImplementation(statReaderImpl(stores.files, false));
  spyOn(fs, 'statSync').mockImplementation(statReaderImpl(stores.files, true) as unknown as typeof fs.statSync);
  spyOn(fs, 'existsSync').mockImplementation(existsImpl(stores.files));
  spyOn(fs, 'readdirSync').mockImplementation(readdirImpl(stores.files));
  spyOn(fs, 'realpathSync').mockImplementation(realpathImpl());
  // fs.realpathSync.native is an accessor property (spyOn cannot intercept it):
  // production workspaceKey() calls it on virtual roots, gets a harmless ENOENT
  // from the real fs, and falls back to the resolved path string.
};

const installWriterSpies = (stores: VirtualStores): void => {
  spyOn(fs, 'openSync').mockImplementation(openImpl(stores.files, stores.descriptors));
  spyOn(fs, 'readSync').mockImplementation(readSyncImpl(stores.files, stores.descriptors));
  spyOn(fs, 'writeFileSync').mockImplementation(writeFileImpl(stores.files, stores.descriptors));
  spyOn(fs, 'writeSync').mockImplementation(writeSyncImpl(stores.files, stores.descriptors));
  spyOn(fs, 'closeSync').mockImplementation(closeImpl(stores.descriptors));
  spyOn(fs, 'renameSync').mockImplementation(renameImpl(stores.files));
  spyOn(fs, 'unlinkSync').mockImplementation(unlinkImpl(stores.files));
  spyOn(fs, 'mkdirSync').mockImplementation(mkdirImpl());
  spyOn(fs, 'symlinkSync').mockImplementation(symlinkImpl(stores.files));
  spyOn(fs, 'rmSync').mockImplementation(rmImpl(stores.files));
  spyOn(fs, 'cpSync').mockImplementation(cpImpl(stores.files));
  spyOn(fs, 'mkdtempSync').mockImplementation(mkdtempImpl());
};

export const installVirtualFs = (suiteName: string): VirtualWorkspace => {
  const stores = createVirtualStores();
  installReaderSpies(stores);
  installWriterSpies(stores);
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
