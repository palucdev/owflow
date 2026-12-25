## Test Organization

### bun:test and Mirrored Test Layout
Tests use `bun:test` exclusively and live under `src/__tests__/`, mirroring the tested module's directory path (e.g., `src/__tests__/hooks/internal/before-tool.test.ts` tests `src/hooks/internal/before-tool.ts`). Cross-cutting fixtures live in `src/__tests__/fixtures/<tool>/`.

### Integration Tests Beside the Mirror
When one module's tests must split across several files to respect the 250-line lint cap, the extra topic files live in `src/__tests__/integration/<module>-<topic>.test.ts` so the mirrored tree stays 1:1 — e.g. `src/__tests__/integration/hooks-wrapper-status.test.ts` and its siblings exercise `src/hooks/hooks-wrapper.ts` alongside the mirrored `src/__tests__/hooks/hooks-wrapper.test.ts`. The same lane receives whole-suite promotions and per-describe extractions when the subject genuinely needs the real disk: spawn-based suites whose bash must read script files from disk (`hooks-wrapper.test.ts`, `process-executor.test.ts`, `run-operations-spawn.test.ts`, `hook-run-executor-spawn.test.ts`), and read-only committed-file reads through production (`verify-template.test.ts`, `plugin-info.test.ts`'s `PLUGIN_VERSION` describe, the on-disk `commands-config` reader test).

### Test Build Isolation
`bun test src` is the runner. Tests and fixtures are excluded from the root tsconfig so `tsc` never emits them into `dist/`; a nested `src/__tests__/tsconfig.json` extends the root config with `noEmit` for editor/type-check parity, and `bun run type-check` runs that project as a second pass after the root project so the CLI gate covers tests too.

### 80% Coverage Gate
Coverage is enabled with a 0.8 threshold, text + lcov reporters, and `dist/**` plus `src/__tests__/**` ignored. Bun enforces the threshold per file — `bun test` exits 1 when any file's line or function coverage falls below it, even when all tests pass.

### Virtual FS for Non-Integration Suites
Real filesystem I/O — read or write — is permitted only in `src/__tests__/integration/*.test.ts`; `scripts/check-test-fs.js` (wired into `lint`) fails on real-I/O fingerprints (`os.tmpdir`, `mkdtempSync`, `.test-scratch`, `removeScratchDirectory`) elsewhere. Every other suite runs on the static in-memory mock from `src/__tests__/fixtures/virtual-fs.ts`: `createVirtualFsHarness('<suite-name>')` in `beforeEach` (or `installVirtualFs` for a constant workspace) paired with `mock.restore()` in `afterEach`. Seed with `workspace.write`/`workspace.symlink` or plain `fs.*` calls under the mock; a path "exists as a directory" when any child is seeded under it. Fault injection is a `spyOn(fs, '<op>')` throwing implementation asserted inside the fault window and restored in `finally` — bun spies do not stack, so the restore removes the whole mock and the suite-level `mock.restore()` plus the next `setup()` reinstalls it; nothing virtual may be touched after the restore.

### Cross-Suite Cache Safety
Bun runs every test file in one process with shared module caches, so reader caches keyed by `(mtimeMs, size)` (`hooks-log-reader`, `disable-tracker`) must never see stale hits across suites: pass a unique suite name to every harness (the name prefixes all virtual roots) and never reset the fixture's monotonic mtime clock — both are built into `virtual-fs.ts` and `virtual-fs-impls.ts`.

### Platform-Dependent Capabilities
Integration tests needing symlinks or a real bash interpreter probe them once via `src/__tests__/fixtures/hooks/platform-support.ts` (`isSymlinkCreationSupported`, `bashInterpreter`) and gate the affected cases with `test.skipIf` — never hardcode Unix-only interpreter paths like `/bin/bash` when spawning. After the virtual-fs migration its consumers are integration files only; non-integration suites never spawn, so their registry entries can carry an inert interpreter path.

### Spy Cleanup
Every `spyOn` is paired with `mockRestore()`, normally inside `try/finally`, so test pollution cannot leak between cases.
