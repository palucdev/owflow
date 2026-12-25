import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import path from 'node:path';

import { readPluginVersion } from '../../utils/plugin-info.js';
import { createVirtualFsHarness } from '../fixtures/virtual-fs.js';

const workspaceHarness = createVirtualFsHarness('plugin-info');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

// Mirrors the real layout: package.json sits one level above the plugin root.
const makePluginRoot = (packageJson: string | undefined): string => {
  const temporaryDirectory = workspaceHarness.workspace().temporaryDirectory;
  if (packageJson !== undefined) {
    workspaceHarness.workspace().write(path.join(temporaryDirectory, 'package.json'), packageJson);
  }
  return path.join(temporaryDirectory, 'dist');
};

describe('readPluginVersion', () => {
  test('should read the version from package.json above the plugin root', () => {
    const root = makePluginRoot(JSON.stringify({ version: '1.2.3' }));
    expect(readPluginVersion(root)).toBe('1.2.3');
  });

  test("should return 'unknown' when package.json is missing", () => {
    const root = makePluginRoot(undefined);
    expect(readPluginVersion(root)).toBe('unknown');
  });

  test("should return 'unknown' when package.json is not valid JSON", () => {
    const root = makePluginRoot('not-json{');
    expect(readPluginVersion(root)).toBe('unknown');
  });

  test("should return 'unknown' when the version field is absent", () => {
    const root = makePluginRoot(JSON.stringify({ name: 'owflow' }));
    expect(readPluginVersion(root)).toBe('unknown');
  });

  test("should return 'unknown' when the version field is not a non-empty string", () => {
    const pluginRootWithNumericVersion = makePluginRoot(JSON.stringify({ version: 123 }));
    const pluginRootWithEmptyVersion = makePluginRoot(JSON.stringify({ version: '' }));

    expect(readPluginVersion(pluginRootWithNumericVersion)).toBe('unknown');
    expect(readPluginVersion(pluginRootWithEmptyVersion)).toBe('unknown');
  });
});
