# User Hooks

## Overview

owflow exposes OpenCode's lifecycle events to the host project as git-style script hooks. Every regular file in `<project>/.owflow/hooks/` is validated at plugin initialization and dispatched through owflow's hook handlers — built-in guards first, then the project's scripts.

- `src/hooks/hooks-registry.ts` — discovery and validation
- `src/hooks/hooks-diagnostics.ts` — reporting
- `src/hooks/hooks-persistence.ts` — status/log persistence
- `src/hooks/hooks-log-reader.ts` — runtime log readers
- `src/hooks/hooks-wrapper.ts` — subprocess execution and lifecycle dispatch, decomposed into:
  - `src/hooks/wrapper/` — run orchestration (`payload-builder.ts`, `hook-run-executor.ts`, `event-run-serializer.ts`, `run-operations.ts`)
  - `src/hooks/runtime/` — focused subsystems (`circuit-breaker.ts`, `disable-document.ts`, `disable-tracker.ts`, `process-executor.ts`, `status-recorder.ts`, `failure-policy.ts`, `hook-failure-tracker.ts`, `stream-reader.ts`)
- `src/tui.ts` → `src/tui/` — interactive surface (sidebar, dialogs, polling)

This repository dogfoods the channel with three hook scripts of its own:

- `session-idle.sh`
- `tool-execute-before.sh` — protects `eslint.config.mjs` from edits
- `tool-execute-after.sh` — auto-lints modified source files

## Discovery and Naming

- One directory level only: `.owflow/hooks/` (no recursion). A missing or empty directory is a valid no-op.
- The filename stem must be lowercase kebab-case (`[a-z0-9]+(-[a-z0-9]+)*`) and maps mechanically to a dotted event name: `tool-execute-before.sh` → `tool.execute.before`.
- A stem may also name a v1 **host event** (`HOST_EVENT_NAMES`, 32 events), firing when the single `event` hook receives that type (`session-idle.sh` → `session.idle`).
- Each hook name may appear **exactly once**, in one format (`.sh` via `bash`, or `.ps1` via `pwsh`/`powershell.exe`). PowerShell invocations automatically include `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File` to prevent profile load latency, interactive hangs, and execution policy rejections. Any non-regular file, unroutable extension, ill-formed stem, duplicate stem, or unknown/excluded event fails the strict startup digest loudly with a recovery `Hint:`.
- **Digest Modes (`HookDigestMode`)**:
  - `FailFast` (runtime default): Enforces strict startup integrity (`initializeHooksWrapper`). If validation fails during startup, user hooks are bypassed while the built-in destructive-command guard remains active, preventing ambiguous or malformed hook configurations from silently running.
  - `Report` (diagnostic mode): Non-throwing scan used by inspection surfaces like the TUI sidebar (`buildActiveHooksView`) and test suites, returning all collected failures alongside valid entries without interrupting the UI process.

## Hooks Contract

All 16 lifecycle events and 32 host events are fail-closed hooks:

- **Input (`stdin`)**: JSON object `{ event, session?: { sessionID }, context }`. Host class instances inside `context` are stripped to identity keys (`id`, `sessionID`, `messageID`, `partID`, `callID`, `providerID`, `type`, `name`, `tool`).
- **Success (`exit 0`)**: Operation continues; `stdout` and `stderr` are captured into a per-hook workspace JSONL runtime log (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`, 4 MB rotation). Session hook logs are captured in full without truncation and lazy-loaded by scrolling in the TUI logs popup (non-session runs remain capped at 16 KB per stream). Silent successful runs of the catch-all `event` hook are treated as no-ops so hot bus events do not flood logs or TUI status.
- **Failure (`exit != 0`, signal, timeout, or missing interpreter)**:
  - **Lifecycle Gate Hooks** (`DISPATCHABLE_EVENTS` excluding `event`, e.g., `tool.execute.before`, `chat.message`, `command.execute.before`): Fail closed with `Blocked: <stderr || stdout || exit reason>. Hint: ...` and abort the active session (`client.session.abort`), with per-session abort deduplication (2s cooldown, cleared on `chat.message`).
  - **Reactive Host Events & Catch-All `event`** (`HOST_EVENT_NAMES` such as `session.idle`, `session.status`, `file.edited`, and `event`): Record failure status in the TUI sidebar and JSONL log and reject with `Blocked: ...`, but **never** call `client.session.abort` (preventing `session.idle` re-emission feedback loops). Duplicate triggers of a reactive host event while that event is already in-flight are dropped.
- **Loop Protection (Circuit Breaker)**: If a hook fails 4 consecutive times with inter-run gaps `<= 500ms`, the dispatcher trips a circuit breaker for that `(event, hook, sessionID)` tuple and suppresses subprocess spawns for 30 seconds (`src/hooks/runtime/circuit-breaker.ts`).

## Persistence & Runtime Architecture

- **Per-Hook Log Isolation**: Runtime logs are partitioned into flat per-hook files (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`), preventing high-frequency hooks from evicting lower-frequency hooks. A workspace-scoped symlink (`owflow-hooks-latest-<workspace-hash>.jsonl`) links to the most recently written hook log file.
- **Audit Log Deduplication**: `StatusRecorder` tracks written `(runId:status)` pairs in a bounded Set (1,000 entries). Consecutive runs in the same session each produce distinct audit log lines, while duplicate writes of the same run state are prevented.
- **Bounded Tail Log Reader**: `readHookLogRecords` (`src/hooks/hooks-log-reader.ts`) bounds file reads to the trailing 256 KB slice (`MAX_LOG_TAIL_READ_BYTES`) via file descriptors (`O_RDONLY | O_NOFOLLOW`), discarding leading partial lines and caching parsed records by file `mtimeMs` and `size`.
- **Atomic & Debounced Status Snapshots**: `StatusRecorder` writes the TUI snapshot (`owflow-hooks-<workspace-hash>.json`) via atomic temporary file rename (`<file>.<pid>.tmp`). Transient `PENDING` states are debounced with a trailing 50ms `.unref()` timer to eliminate disk thrashing, while terminal states (`SUCCESS`/`FAILURE`) and plugin shutdown (`dispose()`) flush immediately.

## Controls & Visibility

- `OWFLOW_HOOKS_DISABLED=1`: bypasses user hooks (built-in destructive-command guard and compaction reminder stay active).
- `OWFLOW_HOOK_TIMEOUT_MS=<ms>`: opt-in per-hook execution timeout.
- `OWFLOW_HOOKS_STATUS_FILE=<path>`: override path for status snapshot JSON (tests/debug).
- `OWFLOW_HOOK_LOGS_FILE=<path>`: override path for hook runtime JSONL log file (tests/debug).
- `OWFLOW_HOOKS_DISABLE_FILE=<path>`: override path for the per-session disable JSON (tests/debug).
- TUI **Active hooks** sidebar (`src/tui.ts`, polling via `src/tui/hooks-polling.ts`): polls `owflow-hooks-<hash>.json` every 200 ms for live status orbs (`Idle`, `In progress`, `Success`, `Error`, `Disabled`) and opens session run details + captured `stderr`/`stdout` on click with lazy-loaded scrolling.
- Per-hook two-line rows: the name/status line is unclickable; the second line carries `Show logs` (opens the detail popup) and `Disable`/`Enable` link buttons (no background fill, active-accent text). Disabling flips the row to `Disabled` - the hollow-orb presentation persists across re-renders and poll ticks while the disable entry exists; clicking again re-enables it and resets the row to `Idle` until the hook's next dispatch. Toggles append or remove a scope entry in `owflow-hooks-disabled-<hash>.json` (`src/tui/disable-file-store.ts`); suppression takes effect at the next dispatch, applies to the slot's session (`global` scope when the slot renders without a session ID), and suppressed dispatches echo as `Disabled` runs in the sidebar and log — session-scoped by design.
- Under `OWFLOW_HOOKS_DISABLED=1` the panel coexists in inert-buttons mode: rows still render their buttons, but nothing is clickable (no toggling, no popups, no polling) — the env switch stays the operator bypass.
