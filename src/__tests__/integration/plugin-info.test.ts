import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLUGIN_VERSION, readPluginVersion } from '../../utils/plugin-info.js';

// PLUGIN_VERSION bakes in at module import, before any test installs an fs
// mock — this suite reads the committed repository package.json through the
// real filesystem, which is why it lives under integration/.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.join(__dirname, '../../..');

describe('plugin-info (repository integrity)', () => {
  describe('PLUGIN_VERSION', () => {
    test('should match the version in the repository package.json', () => {
      const packageJson = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')) as { version: string };

      expect(PLUGIN_VERSION).toBe(packageJson.version);
    });

    test('should resolve from the default plugin root', () => {
      expect(readPluginVersion()).toBe(PLUGIN_VERSION);
    });
  });
});
