# User Hooks

## Overview

owflow exposes OpenCode's lifecycle events to the host project as git-style script hooks. Every regular file in `<project>/.owflow/hooks/` — plus the optional `hooks.json` retry configuration — is validated at plugin initialization and dispatched through owflow's hook handlers — built-in guards first, then the project's scripts.

- `src/hooks/hooks-registry.ts` — discovery and validation
- `src/hooks/hooks-config.ts` — `hooks.json` retry-configuration loader and validation
- `src/hooks/hooks-diagnostics.ts` — reporting
- `src/hooks/hooks-persistence.ts` — status/log persistence
- `src/hooks/hooks-log-reader.ts` — runtime log readers
- `src/hooks/hooks-wrapper.ts` — subprocess execution and lifecycle dispatch, decomposed into:
  - `src/hooks/wrapper/` — run orchestration (`payload-builder.ts`, `hook-run-executor.ts`, `run-outcome.ts`, `tool-failure-escalation.ts`, `tool-output-bridge.ts`, `event-run-serializer.ts`, `run-operations.ts`)
  - `src/hooks/runtime/` — focused subsystems (`circuit-breaker.ts`, `critical-signal.ts`, `disable-document.ts`, `disable-tracker.ts`, `process-executor.ts`, `status-recorder.ts`, `failure-policy.ts`, `hook-failure-tracker.ts`, `session-failure-state.ts`, `stream-reader.ts`), plus the mutation protocol under `runtime/mutation/` (`mutation-envelope.ts`, `mutation-notice.ts`, `mutation-field-checks.ts`, `mutation-appliers.ts`)
- `src/tui.ts` → `src/tui/` — interactive surface (sidebar, dialogs, polling)

This repository dogfoods the channel with three hook scripts of its own:

- `session-idle.sh`
- `tool-execute-before.sh` — protects `eslint.config.mjs` from edits (delegates to the stateless `scripts/tool-execute-before.js`)
- `tool-execute-after.sh` — auto-lints modified source files (delegates to the stateless `scripts/tool-execute-after.js`)

## Discovery and Naming

- One directory level only: `.owflow/hooks/` (no recursion). A missing or empty directory is a valid no-op.
- The filename stem must be lowercase kebab-case (`[a-z0-9]+(-[a-z0-9]+)*`) and maps mechanically to a dotted event name: `tool-execute-before.sh` → `tool.execute.before`.
- A stem may also name a v1 **host event** (`HOST_EVENT_NAMES`, 32 events), firing when the single `event` hook receives that type (`session-idle.sh` → `session.idle`).
- Each hook name may appear **exactly once**, in one format (`.sh` via `bash`, or `.ps1` via `pwsh`/`powershell.exe`). PowerShell invocations automatically include `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File` to prevent profile load latency, interactive hangs, and execution policy rejections. Any non-regular file, unroutable extension, ill-formed stem, duplicate stem, or unknown/excluded event fails the strict startup digest loudly with a recovery `Hint:`.
- **`hooks.json` is the only admitted non-script entry** (exact, case-sensitive name; every other non-`.sh`/`.ps1` file — `other.json`, `Hooks.json`, a readme — still fails the digest). Its validation failures join the digest's failure list and fail fast with the standard recovery hint, exactly like a broken script. See [Retry Configuration](#retry-configuration-hooksjson).
- User-hook names: **43 total** (11 stable lifecycle + 32 host). **Excluded names: 10** — the 5 reserved OpenCode plugin surfaces (`permission.ask`, `tool`, `auth`, `provider`, `experimental.provider.small_model`) plus the 5 experimental events (`experimental.chat.messages.transform`, `experimental.chat.system.transform`, `experimental.session.compacting`, `experimental.compaction.autocontinue`, `experimental.text.complete`); `experimental-*.sh`/`.ps1` scripts fail startup validation. owflow's own post-compaction reminder still uses `experimental.session.compacting` internally.
- **Digest Modes (`HookDigestMode`)**:
  - `FailFast` (runtime default): Enforces strict startup integrity (`initializeHooksWrapper`). If validation fails during startup, user hooks are bypassed while the built-in destructive-command guard remains active, preventing ambiguous or malformed hook configurations from silently running.
  - `Report` (diagnostic mode): Non-throwing scan used by inspection surfaces like the TUI sidebar (`buildActiveHooksView`) and test suites, returning all collected failures alongside valid entries without interrupting the UI process.

## Hooks Contract

All 11 stable lifecycle events and 32 host events are fail-closed gate hooks, with one carve-out: the two tool events escalate through a configurable soft-retry budget before any session abort.

- **Input (`stdin`)**: JSON object `{ event, session?: { sessionID }, owflow?, context }`. Host class instances inside `context` are stripped to identity keys (`id`, `sessionID`, `messageID`, `partID`, `callID`, `providerID`, `type`, `name`, `tool`); `context` merges the hook's input and output objects. The `owflow` block is present only for the two tool events — see [The `owflow` payload field](#the-owflow-payload-field) below.
- **Success (`exit 0`)**: Operation continues; `stdout` and `stderr` are captured into a per-hook workspace JSONL runtime log (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`, 4 MB rotation). A successful `tool.execute.after` run's plain stdout is additionally bridged into agent context (see [Post-Tool Hint Bridge](#post-tool-hint-bridge)); a mutation envelope patches the run's output in place (see [Mutation Protocol](#mutation-protocol)). Session hook logs are captured in full without truncation and lazy-loaded by scrolling in the TUI logs popup (non-session runs remain capped at 16 KB per stream). Silent successful runs of the catch-all `event` hook are treated as no-ops so hot bus events do not flood logs or TUI status.
- **Failure (`exit != 0`, signal, or timeout)**:
  - **Tool hooks** (`tool.execute.before`, `tool.execute.after`): soft-retry escalation — see [Tool Hook Failure Escalation](#tool-hook-failure-escalation). Missing interpreters and spawn failures stay hard (immediate abort) even for tool hooks.
  - **Other Lifecycle Gate Hooks** (`DISPATCHABLE_EVENTS` excluding `event` and the tool events, e.g. `chat.message`, `command.execute.before`, `shell.env`): Fail closed with `Blocked: <stderr || stdout || exit reason>. Hint: ...` and abort the active session (`client.session.abort`), with per-session abort deduplication (2s cooldown, cleared on `chat.message`).
  - **Reactive Host Events & Catch-All `event`** (`HOST_EVENT_NAMES` such as `session.idle`, `session.status`, `file.edited`, and `event`): Record failure status in the TUI sidebar and JSONL log and reject with `Blocked: ...`, but **never** call `client.session.abort` (preventing `session.idle` re-emission feedback loops). Duplicate triggers of a reactive host event while that event is already in-flight are dropped.
- **Loop Protection (Circuit Breaker)**: If a hook fails 4 consecutive times with inter-run gaps `<= 500ms`, the dispatcher trips a circuit breaker for that `(event, hook, sessionID)` tuple and suppresses subprocess spawns for 30 seconds (`src/hooks/runtime/circuit-breaker.ts`).

## Tool Hook Failure Escalation

`tool.execute.before` and `tool.execute.after` failures are counted per `(event, script, sessionID)` by a plugin-owned `HookFailureTracker`. Soft attempts deliver descriptive, actionable hints into the agent's context so it can self-correct; a hard session abort fires only when the configured budget is exhausted or a `CRITICAL:` signal is present.

- **Budget**: `maxAttempts = retries + 1`, default `retries = 2` → **3 total attempts**. Configurable per tool event via [`hooks.json`](#retry-configuration-hooksjson).
- **Soft `tool.execute.before` failure** (attempt N < M): throws `Blocked: <reason> (attempt N/M). Hint: <hint>` — the tool call is rejected, the session stays alive, OpenCode delivers the error to the agent.
- **Soft `tool.execute.after` failure** (attempt N < M): the run continues — `[Post-Tool Check Failed (attempt N/M)]:\n<reason>\nHint: Fix the reported issues to keep code quality standards.` is appended to the tool output, the remaining hook entries in the loop still run, and the tool result is delivered.
- **Hard failure** (attempt N = M): `client.session.abort` + `Blocked: CRITICAL: <reason> failed M times. Halting conversation. Hint: <hint>`. With `retries: 0` (M = 1) every failure is hard — pre-escalation fail-closed behavior for that event's user hooks.
- **`CRITICAL:` signal** (`src/hooks/runtime/critical-signal.ts`): a case-exact `CRITICAL:` substring in the hook's stdout, stderr, or JSON `reason` field bypasses the grace period and aborts on attempt 1. For mutation-envelope runs only stderr and the envelope's `reason` field count — `CRITICAL:` inside the envelope's `hint` is ordinary text.
- **Reset on user instruction**: every `chat.message` turn (a genuine user message — OpenCode fires the event per user turn only) clears the session's tool-hook escalation counters and last hints, even when no `chat-message` script exists. The agent's own turns do not reset anything.
- **Clean-run reset**: a successful run re-arms that `(event, script, session)` counter.
- **Structured formatting**: JSON `reason` fields are parsed, custom `Hint:` text is preserved, duplicate `Blocked:` prefixes and stale `(attempt N/3)` suffixes are stripped, and the configured `(attempt N/M)` budget is reported.

### `CRITICAL:` Signaling Matrix

| Signal placement | Classification | Effect |
| ---------------- | -------------- | ------ |
| Plain-text stdout of a failing hook (non-mutation run) | Immediate hard error | Session aborted on attempt 1 |
| `stderr` (any run, incl. mutation envelopes) | Immediate hard error | Session aborted on attempt 1 |
| JSON `reason` field of a failing hook | Immediate hard error | Session aborted on attempt 1 |
| Mutation envelope `reason` field | Immediate hard error | Session aborted on attempt 1; the mutation is not applied |
| Mutation envelope `hint` field | Ordinary text | No hard-stop effect |
| Lowercase `critical:` anywhere | Ordinary text | No hard-stop effect (case-exact match only) |

Soft outcomes for comparison: a **soft advisory hint** (`[Post-Tool Hint]:` on success), a **soft verification warning** (`[Post-Tool Check Failed (attempt N/M)]` on a soft post-tool failure), a **soft tool block** (`Blocked: ... (attempt N/M). Hint: ...` on a soft pre-tool failure), a **persistent-failure halt** (budget exhausted → `CRITICAL:` abort), and the **immediate hard error** above.

## Post-Tool Hint Bridge

A successful `tool.execute.after` hook's non-empty plain-text stdout is appended to the tool result as `[Post-Tool Hint]:\n<stdout>` (`src/hooks/wrapper/tool-output-bridge.ts`) — feedback (lint summaries, verification notes, warnings) reaches the agent's context without interrupting the turn. Empty stdout is a no-op; non-string `output.output` is replaced, not crashed on. A mutation envelope takes over the output patch and suppresses the plain hint; a failing post-tool run produces the `[Post-Tool Check Failed (attempt N/M)]` block instead.

## Mutation Protocol

The 8 stable mutable events can patch their own output in place by printing a single JSON envelope on stdout (`src/types/hook-mutation-types.ts`, `src/hooks/runtime/mutation/`):

```json
{
  "$owflow": 1,
  "mutate": { "...": "per-event patch fields" },
  "hint": "one-line explanation shown to the agent",
  "reason": "optional failure-reason text"
}
```

Mutable events: `chat.message`, `chat.params`, `chat.headers`, `command.execute.before`, `tool.definition`, `tool.execute.before`, `tool.execute.after`, `shell.env`.

### Envelope rules (strict validation, `mutation-envelope.ts`)

- Candidate detection: trimmed stdout starts with `{`, parses as JSON, contains `$owflow`. Ordinary text, ordinary JSON, and broken JSON are ignored (`kind: 'none'`) — never an error.
- `$owflow` must be exactly `1` (protocol version, `OWFLOW_MUTATION_VERSION`).
- `mutate` must be a plain object; unknown top-level envelope fields are rejected.
- `hint` must be a non-empty trimmed string; optional `reason` must be a string.
- An invalid envelope throws `MutationProtocolError` → the run becomes a hook failure under the same soft-retry/`CRITICAL:` policy, with `invalid mutation payload: <detail>` in the reason. A rejected patch field produces `unsupported field "..." in <event> mutation`.

### Protocol semantics (`run-outcome.ts`, `mutation-appliers.ts`)

- Envelopes are **accepted on success and soft failures** (attempt < `maxAttempts`, not critical); on **hard failures** (final attempt, `CRITICAL:`) the envelope is ignored entirely.
- Every applied mutation is tagged `[<hook-name>]: Hint: <trimmed hint>` (`mutation-notice.ts`; hook name = script stem, e.g. `tool-execute-after`). On success the tag becomes the run's recorded status/log reason, and for `tool.execute.after` it is appended to the tool output (replacing the plain post-tool hint). On a soft `tool.execute.before` failure the merged `args` reach the live tool call and the thrown `Blocked:` error carries `... [tool-execute-before]: Hint: <text>`.
- Failure reason precedence: `stderr` → envelope `reason` → envelope `hint` → `hook failed`. A protocol error on a failing run keeps the failure soft with the protocol detail appended.
- Identity preservation: `args`, `env`, `metadata`, `headers`, `options`, and `message` are merged onto the existing target objects (`toBe`-identical), and `parts` contents are replaced in place.

### Per-event mutable fields

| Event | Mutable fields | Semantics |
| ----- | -------------- | --------- |
| `chat.message` | `message` (`agent`, `model` {`providerID`,`modelID`}, `system`, `tools`), `parts` | Merge message fields (identity fields like `id`/`sessionID` are rejected as unsupported); replace `parts` contents in place; the notice is appended as a trailing text part. |
| `chat.params` | `temperature`, `topP`, `topK`, `maxOutputTokens`, `options` | Assign numbers (`null` unsets the field); shallow-merge `options`. |
| `chat.headers` | `headers` | Shallow-merge a string record onto the existing headers. |
| `command.execute.before` | `parts` | Replace `parts` contents in place; notice appended as a part. |
| `tool.definition` | `description`, `parameters` | Assign string `description`; replace the `parameters` object. |
| `tool.execute.before` | `args` | Shallow-merge onto the existing args — the live tool call receives the patch. |
| `tool.execute.after` | `title`, `output`, `metadata` | Assign strings `title`/`output`; shallow-merge `metadata`. |
| `shell.env` | `env` | Shallow-merge a string record onto the existing env. |

Unsupported events → `event "..." does not support mutations`; a missing output object → protocol error.

### Protocol rules for script authors

- `hint` is required — it is the agent-facing explanation; keep it to one actionable line.
- Print diagnostics to `stderr` (captured into the runtime logs); keep stdout for the protocol envelope.
- Exit `0` alongside the envelope on success; exit `1` with the envelope still printed to apply the mutation on a soft-retry failure (the agent gets both the patch and the failure hint).
- Do not emit an envelope on a `CRITICAL:` condition — hard failures ignore it; print the `CRITICAL:` reason to stderr instead.

## Session Failure State

Escalation counters and last hints are **plugin-owned and persisted per session** (`src/hooks/runtime/session-failure-state.ts`) — scripts never keep private state (deviation D4 from the upstream PR):

- **Location**: `os.tmpdir()/opencode-<uid>/owflow-hook-state-<workspace-hash>-<sanitized-sessionID>.json` (sessionID sanitized to `[a-zA-Z0-9_-]`, bounded to 64 characters), alongside the status/disable/log files. `OWFLOW_HOOKS_STATE_DIR` overrides the directory (tests/debug).
- **Shape**: `{ version: 1, sessionID, counters: { "<event>::<scriptPath>": { count, lastHint? } }, updatedAt }`. SessionID-less (`::global`) entries are never persisted.
- **Lazy creation**: the file is hydrated into the tracker on a session's first counter touch, so counters survive a plugin restart mid-session.
- **Atomic write-through**: every counter mutation rewrites the session's file via temp-file + rename (`0o600`, symlink-rejecting `O_NOFOLLOW` writes) — the `StatusRecorder` pattern.
- **Deletion & reset**: `clearSession` (the `chat.message` reset) deletes the file; a host `session.deleted` event clears the deleted session's counters and removes its file via the same `clearSession` — best-effort bookkeeping in the catch-all `event` handler, outside the run serializer (fires with or without a `session-deleted.sh` script, is idempotent, and any unexpected error is crash-logged as `session_deleted_cleanup` without blocking the event dispatch; the sessionID comes from the dedicated `sessionDeletedSessionID` extractor since the envelope carries `info.id`, which `sessionIDFrom` cannot resolve); when a session's counters drain (clean run empties the last counter) the file is removed; OS tmp reaping is the backstop for abandoned files (e.g. when user hooks are disabled and no wrapper exists).
- **Best-effort degradation**: a corrupt or unreadable file counts as no persisted failures, and any fs error during read/write degrades to in-memory-only counting — persistence never throws into hook execution and never fails a hook run.

## Retry Configuration (`hooks.json`)

`.owflow/hooks/hooks.json` customizes the soft-retry budget per tool event (`src/hooks/hooks-config.ts`):

```json
{
  "retries": {
    "tool.execute.after": 1,
    "tool.execute.before": 0
  }
}
```

- **Schema**: top-level `retries` object (required, the only top-level field); keys limited to the two tool events (`event "..." does not support retry configuration` otherwise); values integers `>= 0` (`retries for "..." must be an integer >= 0` otherwise). Unparseable JSON, a non-object document, or a missing `retries` field are digest failures.
- **Semantics**: `retries: N` allows N soft failures, hard fail on attempt N+1 (`maxAttempts = N + 1`). Default `2` (3 total attempts — byte-identical to the fixed behavior when no config exists). `0` = the first failure is hard (pre-escalation fail-closed for that event's user hooks).
- **Validation is fail-fast**: an invalid file fails the startup digest with the standard recovery hint — user hooks are bypassed until fixed (built-in guard stays active). The file must be a regular file, exact name `hooks.json` (case-sensitive).
- **Scope**: tool events only; the built-in destructive-command guard is excluded (its budget is fixed at 3 attempts and immune to this config).

## The `owflow` Payload Field

The stdin payload is built **per hook entry**, and for the two tool events it carries the plugin-owned attempt context (`src/hooks/wrapper/payload-builder.ts`, `tool-failure-escalation.ts`):

```json
{
  "event": "tool.execute.after",
  "session": { "sessionID": "..." },
  "owflow": { "attempt": 2, "maxAttempts": 3, "lastHint": "Fix the reported issues ..." },
  "context": { "...": "merged input + output, identity-stripped" }
}
```

- `attempt` — the 1-based attempt number for this `(event, script, session)` counter (peeked before the failure is committed; `1` on the first attempt).
- `maxAttempts` — the configured budget for the event (default `3`, from `hooks.json`).
- `lastHint` — the agent-facing hint text stored by the previous failed attempt of this counter; **omitted on the first attempt**. Use it to escalate wording across attempts (e.g. repeat the previous hint with stronger guidance).
- The block is absent for every other event. Scripts stay stateless: this repo's `scripts/tool-execute-before.js` echoes the payload attempt label in its block decision and `scripts/tool-execute-after.js` numbers its `[ESLint Verification (Attempt N/M)]` report from it — no `/tmp` state files anywhere.

## Destructive-Command Guard (built-in)

The built-in `tool.execute.before` guard (`src/hooks/internal/before-tool.ts`) runs before every user hook on that event and counts on a **dedicated in-memory tracker** — never the wrapper's persistent tracker — so its budget is fixed at 3 attempts, immune to `chat.message` resets and `hooks.json`:

- Attempts 1–2: `Blocked: destructive command not permitted for agent "<X>" (attempt N/3). Hint: Destructive commands like git reset --hard, git stash, and rm -rf are prohibited. Inspect files or ask the user instead.`
- Attempt 3: `client.session.abort` + `Blocked: destructive command attempted 3 times for agent "<X>". CRITICAL: Halting conversation to prevent repository corruption. Hint: Ask the user for manual intervention.`
- A safe (non-destructive) bash command resets the guard's counter; whitelisted agents and non-bash tools pass through without counter interaction.

## Persistence & Runtime Architecture

- **Per-Hook Log Isolation**: Runtime logs are partitioned into flat per-hook files (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`), preventing high-frequency hooks from evicting lower-frequency hooks. A workspace-scoped symlink (`owflow-hooks-latest-<workspace-hash>.jsonl`) links to the most recently written hook log file.
- **Audit Log Deduplication**: `StatusRecorder` tracks written `(runId:status)` pairs in a bounded Set (1,000 entries). Consecutive runs in the same session each produce distinct audit log lines, while duplicate writes of the same run state are prevented. Status entries and JSONL records carry the final agent-facing reason — the mutation notice on successful envelope runs, the escalation block or `Blocked:` error on failures.
- **Bounded Tail Log Reader**: `readHookLogRecords` (`src/hooks/hooks-log-reader.ts`) bounds file reads to the trailing 256 KB slice (`MAX_LOG_TAIL_READ_BYTES`) via file descriptors (`O_RDONLY | O_NOFOLLOW`), discarding leading partial lines and caching parsed records by file `mtimeMs` and `size`.
- **Atomic & Debounced Status Snapshots**: `StatusRecorder` writes the TUI snapshot (`owflow-hooks-<workspace-hash>.json`) via atomic temporary file rename (`<file>.<pid>.tmp`). Transient `PENDING` states are debounced with a trailing 50ms `.unref()` timer to eliminate disk thrash, while terminal states (`SUCCESS`/`FAILURE`) and plugin shutdown (`dispose()`) flush immediately.

## Controls & Visibility

- `OWFLOW_HOOKS_DISABLED=1`: bypasses user hooks (built-in destructive-command guard and compaction reminder stay active).
- `OWFLOW_HOOK_TIMEOUT_MS=<ms>`: per-hook execution timeout (default `120000`; `0` disables). A timed-out tool hook is soft-retried within its budget; other gates abort.
- `OWFLOW_HOOKS_STATUS_FILE=<path>`: override path for status snapshot JSON (tests/debug).
- `OWFLOW_HOOK_LOGS_FILE=<path>`: override path for hook runtime JSONL log file (tests/debug).
- `OWFLOW_HOOKS_DISABLE_FILE=<path>`: override path for the per-session disable JSON (tests/debug).
- `OWFLOW_HOOKS_STATE_DIR=<dir>`: override directory for the per-session failure-state files (tests/debug).
- TUI **Active hooks** sidebar (`src/tui.ts`, polling via `src/tui/hooks-polling.ts`): polls `owflow-hooks-<hash>.json` every 200 ms for live status orbs (`Idle`, `In progress`, `Success`, `Error`, `Disabled`) and opens session run details + captured `stderr`/`stdout` on click with lazy-loaded scrolling.
- Per-hook two-line rows: the name/status line is unclickable; the second line carries `Show logs` (opens the detail popup) and `Disable`/`Enable` link buttons (no background fill, active-accent text). Disabling flips the row to `Disabled` - the hollow-orb presentation persists across re-renders and poll ticks while the disable entry exists; clicking again re-enables it and resets the row to `Idle` until the hook's next dispatch. Toggles append or remove a scope entry in `owflow-hooks-disabled-<hash>.json` (`src/tui/disable-file-store.ts`); suppression takes effect at the next dispatch, applies to the slot's session (`global` scope when the slot renders without a session ID), and suppressed dispatches echo as `Disabled` runs in the sidebar and log — session-scoped by design.
- Under `OWFLOW_HOOKS_DISABLED=1` the panel coexists in inert-buttons mode: rows still render their buttons, but nothing is clickable (no toggling, no popups, no polling) — the env switch stays the operator bypass.
