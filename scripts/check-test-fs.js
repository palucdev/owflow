// Real-I/O fingerprint gate: non-integration suites run on the virtual fs
// (src/__tests__/fixtures/virtual-fs.ts), so reintroducing real-disk scratch
// machinery there is a defect. Direct `fs.*` calls cannot be banned — seeding
// under the mock is legitimate — but these fingerprints only ever indicate a
// real-disk harness. Wired into `lint` alongside eslint.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const TESTS_ROOT = 'src/__tests__';
const EXCLUDED_DIRECTORIES = new Set(['integration', 'fixtures']);
const FINGERPRINTS = ['os.tmpdir', 'mkdtempSync', '.test-scratch', 'removeScratchDirectory'];

const collectTestFiles = (directory) => {
  const collected = [];
  const entries = readdirSync(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRECTORIES.has(entry.name)) continue;
      collected.push(...collectTestFiles(entryPath));
      continue;
    }
    if (entry.name.endsWith('.test.ts')) collected.push(entryPath);
  }
  return collected;
};

const violations = [];
for (const testFile of collectTestFiles(TESTS_ROOT)) {
  const content = readFileSync(testFile, 'utf8');
  for (const fingerprint of FINGERPRINTS) {
    if (content.includes(fingerprint)) {
      violations.push(`${path.relative('.', testFile)}: contains "${fingerprint}"`);
    }
  }
}

if (violations.length > 0) {
  console.error('[check-test-fs] real-I/O fingerprints outside integration/ and fixtures/:');
  for (const violation of violations) {
    console.error(`  - ${violation}`);
  }
  console.error('[check-test-fs] non-integration suites must run on the virtual fs (src/__tests__/fixtures/virtual-fs.ts).');
  process.exitCode = 1;
} else {
  console.log('[check-test-fs] clean: no real-I/O fingerprints outside integration/ and fixtures/');
}
