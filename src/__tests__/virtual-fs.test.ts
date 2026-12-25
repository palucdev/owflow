import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { readHookStatusSnapshot } from '../hooks/hooks-log-reader.js';
import { HookRunState } from '../types/hook-types.js';
import { createVirtualFsHarness, statusSnapshotContent } from './fixtures/virtual-fs.js';

// Pins the mechanics of the static in-memory fs mock itself: every non-
// integration suite relies on these behaviors, so they are asserted here once
// instead of being re-proven per suite.
const STATUS_FILE_PERMISSIONS = 0o600;
const SNAPSHOT_STARTED_AT_FIRST = 1;
const SNAPSHOT_STARTED_AT_SECOND = 2;
const PINNED_EVENT = 'session.idle';

const harness = createVirtualFsHarness('virtual-fs-pin');

beforeEach(() => {
  harness.setup();
});

afterEach(() => {
  mock.restore();
});

const errorOf = (action: () => unknown): NodeJS.ErrnoException => {
  try {
    action();
  } catch (error) {
    return error as NodeJS.ErrnoException;
  }
  throw new Error('expected the action to throw');
};

describe('virtual-fs (missing-path error shape)', () => {
  test('missing reads, opens, and stats throw ENOENT carrying code and path', () => {
    const missing = path.join(harness.workspace().temporaryDirectory, 'missing.txt');

    const readError = errorOf(() => fs.readFileSync(missing, 'utf8'));
    expect(readError.code).toBe('ENOENT');
    expect(readError.path).toBe(missing);
    expect(errorOf(() => fs.openSync(missing, fs.constants.O_RDONLY)).code).toBe('ENOENT');
    expect(errorOf(() => fs.statSync(missing)).code).toBe('ENOENT');
    expect(errorOf(() => fs.lstatSync(missing)).code).toBe('ENOENT');
    expect(errorOf(() => fs.readdirSync(missing)).code).toBe('ENOENT');
  });
});

describe('virtual-fs (write visibility and reader caches)', () => {
  test('writes bump mtimeMs so keyed reader caches invalidate', () => {
    const workspace = harness.workspace();
    const statusFile = path.join(workspace.temporaryDirectory, 'cache.json');
    workspace.write(statusFile, statusSnapshotContent({ event: PINNED_EVENT, status: HookRunState.SUCCESS, startedAt: SNAPSHOT_STARTED_AT_FIRST }));
    const first = readHookStatusSnapshot(statusFile);
    const firstMtimeMs = fs.statSync(statusFile).mtimeMs;

    workspace.write(statusFile, statusSnapshotContent({ event: PINNED_EVENT, status: HookRunState.FAILURE, startedAt: SNAPSHOT_STARTED_AT_SECOND }));
    expect(fs.statSync(statusFile).mtimeMs).toBeGreaterThan(firstMtimeMs);

    const second = readHookStatusSnapshot(statusFile);
    expect(second).not.toBe(first);
    expect(second.kind).toBe('ok');
    if (second.kind !== 'ok') throw new Error('unreachable');
    expect(second.snapshot.hooks[PINNED_EVENT]?.status).toBe(HookRunState.FAILURE);
  });
});

describe('virtual-fs (fd-form atomic write)', () => {
  test('openSync + writeFileSync(fd) + closeSync + renameSync round-trips to the final path', () => {
    const workspace = harness.workspace();
    const finalFile = path.join(workspace.temporaryDirectory, 'atomic.json');
    const temporaryFile = `${finalFile}.${process.pid}.nonce.tmp`;
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0);

    const descriptor = fs.openSync(temporaryFile, flags, STATUS_FILE_PERMISSIONS);
    fs.writeFileSync(descriptor, '{"snapshot":true}', { encoding: 'utf8' });
    fs.closeSync(descriptor);
    fs.renameSync(temporaryFile, finalFile);

    expect(fs.readFileSync(finalFile, 'utf8')).toBe('{"snapshot":true}');
    expect(fs.existsSync(temporaryFile)).toBe(false);
  });
});

describe('virtual-fs (derived directories)', () => {
  test('readdirSync withFileTypes derives Dirent-likes from seeded children', () => {
    const workspace = harness.workspace();
    const root = workspace.temporaryDirectory;
    workspace.write(path.join(root, 'file-a.md'), 'a');
    workspace.write(path.join(root, 'nested', 'file-b.md'), 'b');

    const entries = fs.readdirSync(root, { withFileTypes: true });
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    expect(byName.get('file-a.md')?.isFile()).toBe(true);
    expect(byName.get('nested')?.isDirectory()).toBe(true);
    expect(byName.get('nested')?.isFile()).toBe(false);
    expect(fs.readdirSync(path.join(root, 'nested'))).toEqual(['file-b.md']);
  });
});

describe('virtual-fs (symlink entries)', () => {
  test('lstatSync reports the link while statSync and readFileSync follow it', () => {
    const workspace = harness.workspace();
    const target = path.join(workspace.temporaryDirectory, 'target.txt');
    const link = path.join(workspace.temporaryDirectory, 'link.txt');
    workspace.write(target, 'payload');
    workspace.symlink(target, link);

    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.statSync(link).isFile()).toBe(true);
    expect(fs.readFileSync(link, 'utf8')).toBe('payload');
  });
});

describe('virtual-fs (rmSync)', () => {
  test('rmSync removes single entries, recursive trees, and honors force', () => {
    const workspace = harness.workspace();
    const tree = path.join(workspace.temporaryDirectory, 'tree');
    workspace.write(path.join(tree, 'keep.txt'), 'x');
    workspace.write(path.join(tree, 'nested', 'deep.txt'), 'y');

    fs.rmSync(path.join(tree, 'keep.txt'));
    expect(fs.existsSync(path.join(tree, 'keep.txt'))).toBe(false);

    fs.rmSync(tree, { recursive: true });
    expect(fs.existsSync(path.join(tree, 'nested', 'deep.txt'))).toBe(false);
    expect(fs.existsSync(tree)).toBe(false);

    const missing = path.join(workspace.temporaryDirectory, 'absent');
    fs.rmSync(missing, { force: true });
    expect(errorOf(() => fs.rmSync(missing)).code).toBe('ENOENT');
  });
});

describe('virtual-fs (cpSync)', () => {
  test('cpSync deep-copies trees verbatim with fresh mtimes and leaves the source untouched', () => {
    const workspace = harness.workspace();
    const source = path.join(workspace.temporaryDirectory, 'source');
    const destination = path.join(workspace.temporaryDirectory, 'destination');
    workspace.write(path.join(source, 'state.yml'), 'state: v1');
    workspace.write(path.join(source, 'nested', 'deep.md'), 'deep');
    const sourceMtimeMs = fs.statSync(path.join(source, 'state.yml')).mtimeMs;

    fs.cpSync(source, destination, { recursive: true });

    expect(fs.existsSync(path.join(destination, 'nested'))).toBe(true);
    expect(fs.readFileSync(path.join(destination, 'state.yml'), 'utf8')).toBe('state: v1');
    expect(fs.readFileSync(path.join(destination, 'nested', 'deep.md'), 'utf8')).toBe('deep');
    expect(fs.statSync(path.join(destination, 'state.yml')).mtimeMs).toBeGreaterThan(sourceMtimeMs);
    expect(fs.readFileSync(path.join(source, 'state.yml'), 'utf8')).toBe('state: v1');
  });

  test('cpSync copies a lone file entry onto the destination key', () => {
    const workspace = harness.workspace();
    const lone = path.join(workspace.temporaryDirectory, 'lone.txt');
    const copied = path.join(workspace.temporaryDirectory, 'lone-copy.txt');
    workspace.write(lone, 'lone payload');

    fs.cpSync(lone, copied, { recursive: true });

    expect(fs.readFileSync(copied, 'utf8')).toBe('lone payload');
    expect(fs.readFileSync(lone, 'utf8')).toBe('lone payload');
  });
});

describe('virtual-fs (O_NOFOLLOW symlink open)', () => {
  test('openSync rejects a symlink entry with ELOOP carrying code and path', () => {
    const workspace = harness.workspace();
    const target = path.join(workspace.temporaryDirectory, 'real.txt');
    const link = path.join(workspace.temporaryDirectory, 'sym.txt');
    workspace.write(target, 'x');
    workspace.symlink(target, link);

    const loopError = errorOf(() => fs.openSync(link, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)));
    expect(loopError.code).toBe('ELOOP');
    expect(loopError.path).toBe(link);
  });
});

describe('virtual-fs (fault injection)', () => {
  test('a throwing spy replaces the op for the fault window and the next setup reinstalls the mock', () => {
    const workspace = harness.workspace();
    const layeredFile = path.join(workspace.temporaryDirectory, 'layered.txt');
    workspace.write(layeredFile, 'virtual content');

    const throwingSpy = spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('EACCES: permission denied');
    });
    try {
      // Inside the fault window the op throws while every other op stays virtual.
      expect(() => fs.readFileSync(layeredFile, 'utf8')).toThrow('EACCES');
      expect(fs.existsSync(layeredFile)).toBe(true);
    } finally {
      // bun spies do not stack: a spy-level mockRestore removes the whole
      // mock, so nothing virtual may be read after this point.
      throwingSpy.mockRestore();
    }

    // The suite-level recovery loop — afterEach mock.restore() plus the next
    // beforeEach setup() — reinstalls the virtual implementation.
    harness.setup();
    const restored = harness.workspace();
    const reseeded = path.join(restored.temporaryDirectory, 'reseeded.txt');
    restored.write(reseeded, 'back on the virtual disk');
    expect(fs.readFileSync(reseeded, 'utf8')).toBe('back on the virtual disk');
  });
});
