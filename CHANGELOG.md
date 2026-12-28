# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.9.0] - 2026-12-28

### Added

- **Configurable soft-retry escalation loop for tool hooks** — `tool.execute.before` / `tool.execute.after` user-hook failures no longer abort the session on first failure. A session-scoped failure counter keyed by `(event, script, sessionID)` allows the configured number of soft attempts while descriptive, actionable hints are delivered into the agent's context (`Blocked: <reason> (attempt N/M). Hint: ...` for pre-tool blocks, `[Post-Tool Check Failed (attempt N/M)]` appended to the tool output for post-tool checks), letting the agent self-correct. Escalation to a hard session abort (`client.session.abort`) fires only when the retry budget is exhausted or a `CRITICAL:` signal is present. A clean run re-arms the budget, and every user instruction (`chat.message` turn) resets all of the session's tool-hook escalation counters and last hints — even when no `chat-message` script exists. Non-tool gate hooks keep their fail-closed first-failure semantics byte-identically.
- **`CRITICAL:` hard-stop signal** — a case-exact `CRITICAL:` marker in a hook's stdout, stderr, or JSON `reason` field bypasses the retry grace period and aborts the session on attempt 1. Inside a mutation envelope's `hint` field the marker is ordinary text (only stderr and the envelope's `reason` field count there).
- **Post-tool hint bridge** — a successful `tool.execute.after` hook's plain-text stdout is appended to the tool result as `[Post-Tool Hint]:\n<stdout>`, injecting feedback into the agent's context without interrupting the turn. Empty stdout is a no-op; a mutation notice takes over the output patch and suppresses the plain hint.
- **Mutation protocol (`$owflow: 1`)** — the 8 stable mutable hooks (`chat.message`, `chat.params`, `chat.headers`, `command.execute.before`, `tool.definition`, `tool.execute.before`, `tool.execute.after`, `shell.env`) can print a `{ "$owflow": 1, "mutate": {...}, "hint": "..." }` envelope on stdout to patch their output in place (message fields, generation parameters, headers, command parts, tool descriptions, tool args, tool result title/output/metadata, shell env). Strict per-event field validation; every applied mutation is tagged `[<hook-name>]: Hint: <text>`; envelopes are accepted on success and soft failures and rejected on hard failures; protocol errors become hook failures under the same soft-retry policy.
- **`HookFailureTracker` wiring** — the previously unwired object-entry tracker (`src/hooks/runtime/hook-failure-tracker.ts`) now backs the escalation loop, the destructive guard, and the payload attempt context; extended with `lastHint` storage, `clearSession` scoping, and injected persistence.
- **Plugin-owned per-session failure state** — escalation counters and last hints persist in `os.tmpdir()/opencode-<uid>/owflow-hook-state-<workspace-hash>-<sanitized-sessionID>.json` (versioned shape, lazy hydration, atomic `0o600` write-through, best-effort degradation to in-memory counting on any fs error), so counting survives a plugin restart mid-session while scripts stay stateless. New `OWFLOW_HOOKS_STATE_DIR` override for tests/debug. Deleting a session (host `session.deleted` event) clears its counters and removes its state file best-effort in the catch-all `event` handler — outside the run serializer, with or without a `session-deleted` script, crash-logged (`session_deleted_cleanup`) on unexpected errors and never blocking the event dispatch; OS tmp reaping remains the backstop.
- **`hooks.json` retry configuration** — `.owflow/hooks/hooks.json` customizes the soft-retry budget per tool event: `{"retries": {"tool.execute.after": 0}}`. Value = soft retries allowed (hard fail on attempt N+1, `maxAttempts = N + 1`); default `2` (3 total attempts — byte-identical to the fixed behavior when no config exists); `0` = the first failure is hard. Keys limited to the two tool events; strict fail-fast validation joins the startup digest with the standard recovery hint; the destructive guard is excluded. The file is the only non-script entry admitted by the strict digest.
- **Payload `owflow` injection** — the stdin payload is now built per hook entry and carries an `owflow: { attempt, maxAttempts, lastHint? }` block for the two tool events, replacing all script-private attempt state.
- **Structured failure formatting** — `buildProcessFailureError` parses JSON `reason` fields, preserves custom `Hint:` text, strips duplicate `Blocked:` prefixes and stale `(attempt N/3)` suffixes, and reports the configured `(attempt N/M)` budget.
- **Destructive-command guard escalation** — the built-in guard now hints instead of bare-blocking: attempts 1–2 throw `Blocked: destructive command not permitted ... (attempt N/3). Hint: ...`; attempt 3 aborts the session with a `CRITICAL:` halt message. The guard's budget is fixed at 3 attempts on a dedicated in-memory tracker — immune to `chat.message` resets and `hooks.json` — and only a safe bash command resets it. Whitelist and non-bash pass-through semantics unchanged.
- **Stateless repo hook scripts** — `scripts/tool-execute-before.js` and `scripts/tool-execute-after.js` drop their `/tmp` state files and consume the payload `owflow` block (`[ESLint Verification (Attempt N/M)]` reports); attempt numbering and escalation are fully plugin-driven, and the reset-on-user-instruction works end-to-end in this repo's own dogfooding.

### Changed

- **Failure-handling scope** — hard session aborts on user-hook failure are now limited to budget exhaustion, `CRITICAL:` signals, missing interpreters/spawn failures, and non-tool gate events; soft tool-hook failures keep the session alive with hints. Fail-closed semantics for non-tool gate hooks, the abort cooldown, the circuit breaker, and disable-tracker suppression are unchanged.
- **Experimental events de-hooked** — the 5 experimental events (`experimental.chat.messages.transform`, `experimental.chat.system.transform`, `experimental.session.compacting`, `experimental.compaction.autocontinue`, `experimental.text.complete`) moved to the excluded-name set and are no longer user-hookable; `experimental.session.compacting` stays internal-only (post-compaction state reminder). User-hook names: 48 → 43 (11 stable lifecycle + 32 host); excluded names: 5 → 10.
- **Repo scripts stateless** — the ESLint lint-counting granularity is now per `(event, script, session)` with any-clean-run reset, replacing the old per-file clearing (accepted deviation).
- Documentation (README, AGENTS.md, `.owflow/docs/project/user-hooks.md`, `.owflow/docs/INDEX.md`) updated to the full contract: escalation matrix, mutation protocol reference, session failure-state mechanism, `hooks.json` reference, and the payload `owflow` field contract.

## [0.8.0] - 2026-12-08

### Changed

- **Active hooks sidebar rows redesigned as two-line rows with link buttons** — each hook renders an unclickable name/status line (status orb, hook name, status label) plus a second line carrying `Show logs` (opens the detail popup the old clickable row opened) and `Disable`/`Enable` (the old checkbox toggle). Buttons are styled as link buttons: no background fill, active-accent text, hover brightens only the label color. The trailing `›` row hint and row-hover highlight are gone with the clickable row.
- **Docs updated to the button UX** — README (TUI section, long panel paragraph, env table), AGENTS.md visibility bullet, `.owflow/docs/INDEX.md`, and `.owflow/docs/project/user-hooks.md` now describe the two-line button rows and inert-buttons mode under `OWFLOW_HOOKS_DISABLED=1`.

### Added

- **Per-row disable checkbox in the Active hooks TUI panel** — each Active hooks sidebar row now carries a `[x]`/`[ ]` checkbox that temporarily disables that user hook for the current session at runtime, with no restart. Unchecking writes a TUI-owned sibling disable file (`owflow-hooks-disabled-<workspace-hash>.json`, atomic temp+rename, `0o600`); the dispatcher re-reads it through an mtime+size-gated in-memory tracker before every dispatch (one `lstatSync` per dispatch) and suppresses the run with an observable `Disabled` no-op instead of spawning.
  - Guard ordering: the disable check runs before the circuit breaker and is total — a throwing tracker or corrupt/missing/symlinked disable file fails toward running hooks exactly as before (fail-closed semantics preserved).
  - Echo: suppressed dispatches record a `HookRunState.DISABLED` status entry (immediate snapshot flush, riding the existing 200 ms TUI poll) and a JSONL log record once per status transition; the detail dialog renders `Status: Disabled`, and DISABLED runs keep appending to the popup records.
  - Session scoping: disables key by hook stem × session slot, with `global` as a distinct scope — a session row suppresses only that session's dispatches. Re-enabling via the same checkbox removes the entry and dispatches resume.
  - UX: the checkbox sits between the hook name and status, seeds its glyph from the disable file at slot render, flips optimistically (surviving the next stale poll tick), shows a hollow status orb with the muted `Disabled` label, and its clicks never open the row's log popup (`stopPropagation`). Under `OWFLOW_HOOKS_DISABLED=1` the checkbox renders inert.
  - New `OWFLOW_HOOKS_DISABLE_FILE` env override (path override for tests and manual debugging, beside `OWFLOW_HOOKS_STATUS_FILE`) plus a `HooksWrapperOptions.disableFile` DI option.
  - New modules: `src/hooks/runtime/disable-tracker.ts` (server-side tracker), `src/tui/disable-file-store.ts` (atomic writer + slot-render read-back), and the shared schema decode `src/hooks/runtime/disable-document.ts`; 33 feature tests across unit and integration suites, coverage ≥ 0.8 per file.
- **README feature documentation** — the TUI section, status list, and environment-variable table now document the checkbox, `Disabled`, the disable-file override, and the split-process override caveat; tmpdir default paths corrected to `opencode-<uid>/`.

### Fixed

- **Disabled presentation persists across re-renders** — a slot render seeds the full Disabled presentation from the disable file (hollow orb, muted `Disabled` label, `Enable` button), and a guard keeps stale pre-disable run truth (e.g. a latched `Success`) from clobbering it on poll ticks; re-enable still restores the stashed pre-disable label. Covered by a new persistence regression test.
- **Dispatcher-side disable diagnosed for running hosts** — the "disable entries ignored by the dispatcher" symptom traced to the host serving a stale cache-installed plugin build (`opencode plugin --global --force` does not refresh an already-configured entry), not to the suppression logic; the disable path itself is test-verified including a new mid-instance disable-arrival regression test (entry written after wrapper construction suppresses the next dispatch).

## [0.7.2] - 2026-12-04

### Changed

- **Full-codebase refactor under strict ESLint enforcement (28 → 41 source modules)** — the entire `src/` tree was reworked to comply with the 0.7.1 flat-config rules (size/complexity caps, DI-mandated environment access, strict equality), staged as phase 0 (env seam + kebab-case scaffolding), phase 1 (utils/types), phase 2 (hooks, with lint-config hardening), then per-area passes over the TUI, utils, tools, and scripts/configuration, and a finalisation pass. No behavior change: registered tool names, hook contracts, and the `.`/`./tui` entrypoints are unchanged.
  - New `src/utils/environment-config.ts` — typed, injectable environment configuration (`EnvironmentConfig` with `createTestEnvironmentConfig` overrides) as the single sanctioned `process.env` read point, backing the flat-config ban on direct environment access.
  - Hooks dispatch decomposed into `src/hooks/wrapper/` (`payload-builder.ts`, `hook-run-executor.ts`, `event-run-serializer.ts`, `run-operations.ts`), orchestrating focused `src/hooks/runtime/` subsystems (`circuit-breaker.ts`, `failure-policy.ts`, `hook-failure-tracker.ts`, `process-executor.ts`, `status-recorder.ts`, `stream-reader.ts`).
  - TUI rendering split into `src/tui/` (`hooks-polling.ts`, `hooks-sidebar.ts` + row renderer, `hooks-dialogs.ts` + body/record support modules, `hooks-presenter.ts`, `primitives.ts`).
  - Hook log reading isolated in `hooks-log-reader.ts` (bounded tail-slice reads with mtime/size caching).
  - Tool files renamed kebab-case (`file-util.ts` → `file-utility.ts`, etc.); registered tool names unchanged.
- **Two-pass type-check gate** — `bun run type-check` now runs `bun tsc` (sources, strict, emitting ESM + `.d.ts` to `dist/`) followed by `bun tsc -p src/__tests__/tsconfig.json` (tests, `noEmit`), so the CLI gate covers tests as well as sources.
- Project documentation (`.owflow/docs/project/*`) refreshed to the decomposed layout.

## [0.7.1] - 2026-11-13

### Added

- **ESLint configuration (`eslint.config.mjs`)** — Added strict Flat Config setup for TypeScript/JavaScript with `typescript-eslint`, `@eslint/js`, `eslint-plugin-sonarjs`, `eslint-plugin-unicorn`, and `eslint-plugin-security`. Configured rules enforcing architectural constraints, code quality, and maintainability:
  - Architecture: Forbidden direct `process.env` access via `no-restricted-syntax` to mandate dependency injection.
  - Maintainability & complexity: `max-params` (2), `max-lines-per-function` (50), `max-lines` (250), `complexity` (10), `max-depth` (4), `max-statements` (20), `max-classes-per-file` (1).
  - Code hygiene: `id-length` (min 2, exception `_`), strict equality (`eqeqeq: always`), and `@typescript-eslint/no-magic-numbers` (ignoring 0, 1, -1).
- **ESLint npm scripts** — Added `"lint"` (`eslint .`), `"lint:fix"` (`eslint . --fix`), and `"lint:file"` (`eslint`) scripts to `package.json`.
- **Config protection hook (`.owflow/hooks/tool-execute-before.sh`)** — Lifecycle guard hook blocking tool calls (`edit`, `write`, `bash`) from modifying or deleting `eslint.config.mjs`.
- **Automated per-file linting hook (`.owflow/hooks/tool-execute-after.sh`)** — Post-execution hook that automatically lints modified source files (`.ts`, `.tsx`, `.js`, etc.) using Bun/ESLint with stateful attempt tracking (`/tmp/owflow-lint-state-*.json`), prompting fixes on attempts 1–2 and halting with a critical escalation to the user on attempt 3.

## [0.7.0] - 2026-11-13

### Added

- **User hooks wrapper (`.owflow/hooks/`)** — host projects can drop `.sh` (`bash`) and `.ps1` (`pwsh`/`powershell.exe`) subprocess scripts into `.owflow/hooks/` and have owflow dispatch them through its lifecycle handlers (guard-first on `tool.execute.before`), with no plugin code required. The kebab-case filename stem maps mechanically to the dotted event name (`tool-execute-before.sh` → `tool.execute.before`).
- **PowerShell execution flags** — Subprocess execution for `.ps1` hooks automatically injects `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File`, preventing profile load latency, interactive prompt deadlocks, and execution policy blocks.
- **Event-named host event hooks** — `.owflow/hooks/` also accepts filenames that derive to a v1 host event (`session-idle.sh` → `session.idle`). The single `event` handler fans out to the matching observer, so the script fires only for that event type without parsing the envelope; accepted names are pinned to the v1 `Event` union (32 events), and v2-only `session.next.*` names stay rejected.
- **Subprocess stdin JSON payload** — structured stdin payload containing event, session, and context passed to hook subprocesses. Host class instances inside context are stripped to identity keys (`id`, `sessionID`, `messageID`, `partID`, `callID`, `providerID`, `type`, `name`, `tool`).
- **Fail-closed gate semantics and error guidance** — Lifecycle gate events translate non-zero exits, timeouts, and missing interpreters to a `Blocked:` error with an actionable `Hint:`. Active lifecycle gate events abort the current session to halt execution, while reactive host events fail closed without session aborts to avoid recursive loops. Bounded error summaries restrict first-line error messages to 200 characters with links to the TUI log viewer.
- **Live hook runtime status in the TUI** (new `./tui` entry) — an always-on **Active hooks** right-hand sidebar panel displays each loaded hook with a colored status orb (`•`): grey (`Idle`), yellow (`In progress`), green (`Success`), and red (`Error`). The dispatcher writes a single atomically overwritten JSON snapshot per workspace (`owflow-hooks-<workspace-hash>.json`, mode `0o600`, 50 ms trailing flush, overrideable via `OWFLOW_HOOKS_STATUS_FILE`). Silent successful catch-all `event` runs clear their pending state without recording a terminal outcome, while event-named and `config`/`dispose` hooks record silent successes too.
- **Isolated per-hook runtime logs and click-to-open TUI popups** — Settled runs append bounded records to isolated per-hook JSONL files (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`, mode `0o600`, 4 MB single-file `.1` rotation, overrideable via `OWFLOW_HOOK_LOGS_FILE`), preventing high-frequency hooks from evicting lower-frequency hook logs. A workspace-scoped symlink (`owflow-hooks-latest-<workspace-hash>.jsonl`) links to the most recently written hook log file. Clicking a hook row in the TUI opens a run-detail popup for the current session's latest run with a **View logs** button for captured stderr/stdout.
- **Session-scoped non-truncated hook logs with lazy-loaded scrolling** — Hook outputs in active sessions are preserved in full without stream truncation (non-session runs remain capped at 16 KB per stream), and displayed in the TUI logs popup with incremental lazy-loading as the user scrolls. Multiple runs within a session are grouped and viewable across the session lifecycle.
- **Bounded tail log reader with mtime caching** — `readHookLogRecords` bounds reads to the trailing 256 KB slice (`MAX_LOG_TAIL_READ_BYTES`) via file descriptors (`O_RDONLY | O_NOFOLLOW`), discarding leading partial lines and caching parsed records by file modification time and size to eliminate synchronous full-file I/O on the UI thread.
- **Subprocess lifecycle and bypass controls** — `OWFLOW_HOOKS_DISABLED=1` bypasses user hooks while keeping built-in hooks active; optional `OWFLOW_HOOK_TIMEOUT_MS` terminates hung hook subprocesses and maps them to `failed`; in-flight child processes are tracked and terminated on plugin `dispose()`.
- **Prettier code formatting** — Added Prettier configuration (`.prettierrc`, `.prettierignore`) and a `bun run prettify` script.

### Changed

- **Universal gate hooks (breaking change)** — Simplified user hooks subsystem to universal gate hooks. Removed the `observe` class, `HookClass` type, and `skipped-no-interpreter` status. All 16 lifecycle events and 32 host events now fail closed on non-`ok` (`blocked` / `failed`) outcomes and when interpreters are missing.
- **Modular runtime decomposition** — Decomposed hooks runtime into specialized modules under `src/hooks/runtime/` (`circuit-breaker.ts`, `failure-policy.ts`, `process-executor.ts`, `status-recorder.ts`), orchestrated by `HooksWrapper` (`src/hooks/hooks-wrapper.ts`).
- **Fail-closed `config` hook** — `config` hook failures and gate rejections now propagate and reject plugin initialization instead of being swallowed with warnings.
- **Fail-closed host event hooks with loop protection** — Host event hooks (`session.idle`, etc.) and the catch-all `event` hook fail closed (`Blocked:` error and failure recorded in TUI/logs) without aborting active sessions, avoiding recursive state loops. Includes a 30s circuit breaker (tripping after 4 rapid failures with <= 500ms gaps), in-flight event deduplication, and a 2s per-session abort cooldown on gate hooks.
- **Debounced and atomic status persistence** — Transient `PENDING` status transitions are debounced by 50ms via `.unref()` timers to eliminate disk thrashing during rapid executions, while terminal states (`SUCCESS`/`FAILURE`) and plugin shutdown flush immediately using atomic temporary file renames.
- **Four-column startup banner** — Startup banners use 4 columns (`path`, `event`, `interpreter`, `status`), removing the redundant `class` column. Gated to log once on startup and suppressed during configuration hot reloads.
- **Subagent model inheritance cleanup** — Pruned redundant `model: inherit` declarations across all 23 internal subagents in `src/agents/*.md`, relying on standard OpenCode model inheritance defaults.
- `package.json`: dual `exports` map (`"."` server entry and `"./tui"` TUI entry with emitted `.d.ts` declarations), repository metadata, and updated `engines` (`node >= 22`, `bun >= 1.3.0`).
- Hook model centralized: event names are `HookEvent` enum values, all hook types/contracts live in `src/types/hook-types.ts`, and `.owflow` directory names live in `src/utils/workflow-paths.ts` and are referenced across the plugin.
- Server hook wiring moved out of `src/index.ts` into `src/hooks/hooks-wrapper.ts`; `agentBySession` is bounded to 256 sessions.
- Documentation: README "User Hooks" and "Environment Variables" sections, `.owflow/docs/project/user-hooks.md` reference page (INDEX-registered), and an AGENTS.md Hooks section covering the dispatch layer and persistence architecture.

### Fixed

- **Subagent visibility in OpenCode (`hidden` boolean parsing)** — Fixed boolean evaluation for `hidden: true` in `agents-config.ts` and `subtask: true` in `commands-config.ts` so native YAML booleans from markdown frontmatter are properly recognized instead of comparing against string `'true'`.
- **Log deduplication data loss in session runs** — Replaced categorical deduplication in `appendLog` with bounded `runId:status` tracking (1,000 entries), ensuring consecutive tool calls and identical runs in a session are all preserved in the JSONL audit trail and accurately reflected in TUI run counters.
- **Multi-workspace symlink collision** — Scoped the latest log symlink to `owflow-hooks-latest-<workspace-hash>.jsonl`, preventing race conditions and file handle hijacking when running multiple OpenCode workspaces concurrently.
- **Concurrent status file collisions** — Generated cryptographically unique temporary filenames (`<file>.<pid>.<uuid>.tmp`) during atomic status snapshot writes, preventing file truncation and rename collisions when async dispatches flush status simultaneously.
- **TOCTOU symlink race in log appending** — Switched `appendWithRotation` to use `fs.openSync` with `O_NOFOLLOW` and append via file descriptor, preventing symlink redirection attacks in shared temporary directories.
- **Terminal output leakage into OpenCode TUI** — Eliminated console/stderr dumping of hook errors, test traces, and hot-reload banners by routing runtime failures to persistent crash logs (`owflow-hooks-crash.log`) and gating config banners.
- **TUI sidebar memory leak** — Registered Solid `onCleanup` hooks to unregister and garbage-collect sidebar handles upon unmount, preventing handle accumulation across render cycles.
- **Unbounded memory retention in session maps** — Added LRU capacity caps to in-memory maps for circuit breakers, session abort controllers, and TUI session epochs.
- **Path traversal in `verify_template`** — Hardened template verification against directory traversal by validating safe basename boundaries against the templates directory.

### Notes

- **Strict digest** — `.owflow/hooks/` may contain only `.sh` and `.ps1` hook scripts, one file per hook name: any other entry (directory, symlink, `.md` readme, dotfile, or unsupported extension) or duplicate stem fails validation, bypassing user hooks while the built-in destructive-command guard remains active, until resolved or bypassed via `OWFLOW_HOOKS_DISABLED=1`. Notes and fixtures belong elsewhere.
- **Baseline trust** — scripts are the host project's own code, executed with the user's full privileges and inherited environment (the git-hooks/husky convention); `OWFLOW_HOOKS_DISABLED=1` and opt-in `OWFLOW_HOOK_TIMEOUT_MS` are the operator controls.
- **Restart to reload** — hooks are digested once at plugin startup (there is no file watcher). Registration is fail-fast; a broken gate hook blocks the operation when it fires and is never silently skipped.
- **Transitive dependency audit** — `bun audit` reports 4 high-severity advisories on transitive dependencies (`toml@4.2.0` and `zod@4.1.8` pulled in by `@opencode-ai/plugin@^1.18.4`); neither package is imported or reachable by owflow's own code, and resolution is tracked upstream in `@opencode-ai/plugin`.
- Zero new runtime dependencies; the execution core is platform-agnostic behind an internal `HooksWrapper` dispatch seam, prepared for the staged OpenCode v2 port.

## [0.6.1] - 2026-10-08

### Added

- `diagrams-mermaid` theming: ready-to-paste `github-dark` (default) and `github-light` Mermaid theme directives with exact palettes, copied from the Pretty-mermaid-skills theme-gallery SVGs (palette variables plus the SVG's derived node-fill, node-stroke, and group tints).

### Changed

- `diagrams-mermaid` is now file-first: diagrams are written into the target artifact file (chat-only only on explicit opt-in and marked `Not persisted`), all labels must be traceable to context, and Mermaid C4 support was removed in favor of flowchart-plus-subgraph architecture views.
- Integration sites (`dev-spec`, `research-design`, `flow-init`) pass the target file explicitly and use the flowchart architecture-view guidance.
- `docs/commands.md`: `/owflow:diagrams-mermaid` description updated to the new skill contract.
- All Mermaid diagrams in the repository were regenerated; legacy Mermaid C4 diagrams became flowchart-plus-subgraph architecture views, and duplicated diagrams were replaced with pointer references to their canonical artifacts.

## [0.6.0] - 2026-10-05

### Added

- Standalone performance subskills: `performance-analyze`, `performance-spec`, `performance-plan`, `performance-implement`, `performance-verify`, and `performance-finalize`, plus the `goal-performance` autonomous wrapper — the performance workflow now mirrors the development/research subskill family.
- Performance state vocabulary re-keyed to nine descriptive step slugs (`codebase-analysed`, `bottlenecks-identified`, `spec-written`, `spec-audited`, `plan-created`, `implementation-done`, `options-chosen`, `verification-done`, `task-completed`), migrated template-first.
- Performance bootstrap subsection in the shared Gate Contract; relocated `performance-optimization-guide.md` into `performance-analyze/references/`.

### Changed

- `owflow:performance` rewritten as a routing-only dispatcher (437 → 267 lines) that hands off to the subskills one step per invocation.
- Documentation surface (AGENTS.md, docs/, README, work command) synced to the split.

### Notes

- Pre-split performance tasks carrying `phase-N` state are not resumable; restart them via `/owflow:performance <description>`.

## [0.5.0] - 2026-10-05

### Added

- Standalone migration subskills: `migration-analyze`, `migration-target`, `migration-spec`, `migration-plan`, `migration-implement`, `migration-verify`, `migration-fix`, and `migration-finalize`, plus the `goal-migration` autonomous wrapper — the migration workflow now mirrors the development/research subskill family.
- Migration state vocabulary re-keyed to descriptive step slugs (`state-analysed`, `target-planned`, `strategy-specified`, `plan-created`, `migration-executed`, `options-chosen`, `verification-done`, `issues-resolved`, `docs-generated`, `task-completed`), with a `migration-binding-proof` fixture guarding the template.
- `fix-loop-contract` reference: verification issues run a max-3 fix-then-reverify loop, while data-integrity failures HALT and are never auto-fixed.
- Project documentation under `.owflow/docs/` (vision, roadmap, tech-stack, architecture, workflow-design standards).

### Changed

- `owflow:migration` rewritten as a routing-only dispatcher that hands off to the subskills one step per invocation; rollback planning is mandatory and every task group in the plan carries a rollback/checkpoint step, with `migration-target` owning the risk-lock boundary.
- Documentation surface (README, AGENTS.md, `docs/commands.md`, `docs/workflows.md`) synced to the split and step vocabulary.

## [0.4.3] - 2026-09-30

### Changed

- Commands are now generated dynamically from skills declaring `user-invocable: true`; 30 hand-maintained command wrappers were removed (dev-\*, research-\*, goal-\*, dispatchers, content skills), leaving only `work` and `reviews-*` as maintained command files.
- `commands-config` renders command templates from skill frontmatter and fails registration when a user-invocable skill is missing its `name`/`description` contract.
- `docs/commands.md` regenerated; AGENTS.md and README updated.

## [0.4.2] - 2026-09-29

### Added

- Standalone research subskills: `research-plan`, `research-gather`, `research-synthesize`, `research-brainstorm`, `research-converge`, `research-design`, `research-finalize`, `research-quick`, and `research-fork`, plus the `goal-research` autonomous wrapper.
- `research-fork` forking: a `fork_task` tool plus fork utilities that copy a task directory wholesale and trim state to the chosen fork point; `plugin-info` and `yaml-structure` utilities.
- Research state template expanded (entry point, decision areas, outputs) with fork/plugin-info tests and research verify-template fixtures.

### Changed

- `owflow:research` rewritten as a routing-only dispatcher that hands off one step per invocation; research agents (information-gatherer, research-planner, research-synthesizer, solution-\*) aligned to the subskill pipeline, with the Gate Contract and dispatcher-handoff references extended for subskill handoffs.

## [0.3.0] - 2026-09-25

### Added

- Development subskills: `dev-analyze`, `dev-tdd-red`, `dev-spec`, `dev-plan`, `dev-implement`, `dev-verify`, `dev-finalize`, and `dev-bugfix`, plus the `goal-development` autonomous wrapper and the shared Gate Contract.
- `agents-md-generator` and `rule-reviewer` skills and commands.
- Orchestrator framework references: delegation rules, dispatcher handoff, confirm-or-revise exception, and command namespacing.
- VS Code workspace settings for namespaced skill names.

### Changed

- `owflow:development` rewritten as a routing-only dispatcher; quick lanes folded into subskills (`quick-dev` → `dev-implement --quick`, `quick-plan` → `dev-plan --quick`, `quick-bugfix` → `dev-bugfix`).
- All skills and commands prefixed `owflow:`; migration, performance, research, and standards skills aligned to the subskill vocabulary; AGENTS.md condensed and README, `docs/commands.md`, `docs/workflows.md` updated.

### Removed

- `quick-bugfix` skill plus the `quick-dev`, `quick-plan`, and `quick-bugfix` command wrappers and their state templates.

### Fixed

- Dependency security patch.

## [0.2.0] - 2026-07-30

### Added

- Configuration modules (`agents-config`, `commands-config`, `skills-config`), `constants`, and `file-util`.
- Lifecycle hooks: destructive-command protection (`tool.execute.before`) and post-compaction state reminder, both covered by tests.
- Bun test setup (`bunfig.toml`) with unit tests for configuration, hooks, index, and template verification.

### Changed

- `index.ts` slimmed down by moving the plugin body into modules; template verification tests reorganized; package/tsconfig cleanup; README expanded.

## [0.1.10] - 2026-07-21

### Fixed

- Publishing errors: moved `@opencode-ai/plugin` to runtime dependencies, dropped the stale `module` field, and added simple installation logging.

## [0.1.9] - 2026-07-21

### Fixed

- ESM publishing: added the `exports` entry, `.js` import specifiers, `NodeNext` module resolution, and the `yaml` dependency.

## [0.1.8] - 2026-07-21

### Fixed

- Restored `npm run build` as the prepack step so publishing works under npm.

## [0.1.7] - 2026-07-21

### Changed

- Bumped `@opencode-ai/plugin` to 1.18.4.

## [0.1.6] - 2026-07-21

### Added

- Centralized orchestrator-state templates under `src/templates/` and the `verify_template` tool for programmatic template validation.
- Quick commands (`quick-dev`, `quick-plan`, `quick-bugfix`) now anchor artifacts in lightweight task directories with `task.yml`/`summary.md`.

### Changed

- Build scripts routed via bun; performance and research skill wording updated.

### Removed

- The `product-design` skill, its server, and its references.

## [0.1.5] - 2026-05-14

### Added

- `diagrams-mermaid` skill (Mermaid diagrams for planning, communication, and architecture views) and `html-renderer` skill (self-contained share-ready HTML from markdown plans), with commands and reference assets.
- Mermaid/HTML spec support wired into the development, flow-init, migration, performance, and research skills.

## [0.1.4] - 2026-05-11

### Changed

- OpenCode compatibility: removed Claude/Claude Code-specific phrasing and renamed `claude-md-template.md` to `agents-md-template.md`.
- Expanded migration strategies/types references; cleaned up quick-plan, docs-manager, and e2e-verifier flows.

## [0.1.3] - 2026-05-11

### Fixed

- `PLUGIN_ROOT` now resolves to `dist/` (where skills/commands/agents markdown is copied), fixing template loading.
- Named-export plugin loading; the plugin now default-exports `OwflowPlugin`.

## [0.1.2] - 2026-05-10

### Added

- Installation guide in the README.
- `copy-markdowns` build script shipping skills/commands/agents markdown into `dist/`.

### Fixed

- OpenCode runtime problems; `gray-matter` moved to runtime dependencies and the build wired to `prepack`.

## [0.1.1] - 2026-05-10

### Changed

- npm publishing preparation: fixed the `main` path, added `types`, and enabled build-on-publish (`prepublishOnly`).

## [0.1.0] - 2026-05-10

### Added

- Initial release, forked from the Maister Claude Code plugin for OpenCode: development, migration, performance, research, and product-design workflows; 24 specialized agents; `flow-init` project documentation and standards generation; standards discovery/update; review commands; and the `quick-dev`, `quick-plan`, and `quick-bugfix` lanes.
