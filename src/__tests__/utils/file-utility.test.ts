import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import path from 'node:path';
import { loadMarkdownDirectory } from '../../utils/file-utility.js';
import { PLUGIN_ROOT } from '../../utils/plugin-info.js';
import { createVirtualFsHarness } from '../fixtures/virtual-fs.js';

const PARSED_FILE_COUNT = 2;
const GUIDE_FRONTMATTER = '---\ntitle: guide\n---\nguide body';
const EXTRA_FRONTMATTER = '---\ntitle: extra\n---\nextra body';
const GOOD_FRONTMATTER = '---\ntitle: good\n---\ngood body';
const DANGLING_TARGET = 'missing-source.md';

const workspaceHarness = createVirtualFsHarness('file-utility');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

test('loadMarkdownDirectory returns parsed markdown files and ignores non-markdown names', () => {
  const workspace = workspaceHarness.workspace();
  const directory = path.join(PLUGIN_ROOT, 'some-directory');
  workspace.write(path.join(directory, 'guide.md'), GUIDE_FRONTMATTER);
  workspace.write(path.join(directory, 'notes.txt'), 'ignored plain text');
  workspace.write(path.join(directory, 'extra.md'), EXTRA_FRONTMATTER);

  const parsed = loadMarkdownDirectory('some-directory');
  expect(parsed).toHaveLength(PARSED_FILE_COUNT);
  expect(parsed[0]!.data).toEqual({ title: 'guide' });
  expect(parsed[1]!.data).toEqual({ title: 'extra' });
});

test('loadMarkdownDirectory returns an empty list when the directory cannot be read', () => {
  expect(loadMarkdownDirectory('owflow-no-such-directory')).toEqual([]);
});

test('loadMarkdownDirectory skips unreadable markdown files and continues parsing the rest', () => {
  const workspace = workspaceHarness.workspace();
  const directory = path.join(PLUGIN_ROOT, 'mixed-directory');
  workspace.write(path.join(directory, 'good.md'), GOOD_FRONTMATTER);
  // A dangling symlink makes broken.md unreadable: reading it follows the
  // link onto a missing target and throws, which the loader skips.
  workspace.symlink(path.join(directory, DANGLING_TARGET), path.join(directory, 'broken.md'));

  const parsed = loadMarkdownDirectory('mixed-directory');
  expect(parsed).toHaveLength(1);
  expect(parsed[0]!.data).toEqual({ title: 'good' });
});
