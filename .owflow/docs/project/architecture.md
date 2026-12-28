# System Architecture

## Overview
owflow is an OpenCode plugin that registers an agentic SDLC system at runtime: it contributes skills, commands, and subagents to the host, plus hooks and tools that enforce workflow safety and state consistency. The "product" is a markdown-defined workflow engine — dispatcher skills route to standalone subskills that drive step-by-step task execution, delegate heavy work to isolated subagents, and persist progress in per-task YAML state files. As of 0.6.0, all four workflows (development, research, performance, migration) follow this decomposed shape.

## Architecture Pattern
**Pattern**: OpenCode plugin with runtime registration + markdown-defined workflow engine (state-machine orchestration).

The plugin entry point (`src/index.ts`, default-exported `OwflowPlugin`) never runs workflows itself. It performs three registration duties:

- **config mutation** — skills path, command palette, subagent definitions
- **lifecycle hooks** — compaction reminder, destructive-command guard, session attribution
- **custom tools** — `verify_template`, `fork_task`

Workflow logic lives entirely in `src/skills/**` markdown, interpreted by the host agent at invocation time, with `.owflow/tasks/**/orchestrator-state.yml` as the durable state.

Two modes share one state file per split workflow: an assisted dispatcher (`/owflow:development`, `/owflow:research`, `/owflow:performance`, `/owflow:migration`) hands off one subskill per invocation, and an autonomous wrapper (`/owflow:goal-development`, `/owflow:goal-research`, `/owflow:goal-performance`, `/owflow:goal-migration`) runs every step in one session; either can be mixed on the same task.

## System Structure

### Plugin Entry & Lifecycle
- **Location**: `src/index.ts`, `src/hooks/`
- **Purpose**: Wire all capabilities into the OpenCode config/hooks lifecycle
- **Key Files**:
  - `src/index.ts` — plugin factory (`OwflowPlugin`); registration only, never runs workflows
  - `src/hooks/internal/before-tool.ts` — blocks destructive bash commands for non-whitelisted agents
  - `src/hooks/internal/session-compaction.ts` — post-compaction state re-read reminder
  - `src/hooks/hooks-wrapper.ts` — dispatch facade over the wrapper/ and runtime/ subsystems
  - `src/hooks/wrapper/` — run orchestration:
    - `payload-builder.ts` — stdin JSON payload
    - `hook-run-executor.ts` — single-run driver
    - `event-run-serializer.ts` — one in-flight run per event
    - `run-operations.ts` — run state machine
  - `src/hooks/runtime/` — subprocess/persistence subsystems: `circuit-breaker.ts`, `process-executor.ts`, `status-recorder.ts`, `failure-policy.ts`, `hook-failure-tracker.ts`, `stream-reader.ts`
  - `src/hooks/hooks-registry.ts` — discovery and validation
  - `src/hooks/hooks-diagnostics.ts` — startup banner snapshot
  - `src/hooks/hooks-persistence.ts` — status/log persistence, path resolvers, log rotation
  - `src/hooks/hooks-log-reader.ts` — bounded tail log readers

### Configuration Layer
- **Location**: `src/configuration/`
- **Purpose**: Register agents, commands, and skills into the host config; synthesize command wrappers from skill frontmatter
- **Key Files**:
  - `agents-config.ts` — 23 subagents, model aliasing
  - `commands-config.ts` — 6 maintained + 46 synthesized commands, fail-fast frontmatter contract
  - `skills-config.ts` — adds the plugin skills path

### Workflow Engine (Skills)
- **Location**: `src/skills/` (51 skills: 46 user-invocable, 5 internal)
- **Purpose**: Markdown-defined dispatchers, standalone subskills, and wrappers implementing the four workflows; shared contracts in `orchestrator-framework/references/` (gate contract, delegation rules, dispatcher handoff, state schema)
- **Key Files**:
  - `development/SKILL.md`, `research/SKILL.md`, `migration/SKILL.md`, `performance/SKILL.md` — the four dispatchers
  - `goal-*/SKILL.md` — autonomous wrappers (all steps in one session)
  - `dev-*/`, `research-*/`, `migration-*/`, `performance-*/` — standalone subskills (one step per invocation)

### Subagents
- **Location**: `src/agents/` (23 definitions, all `mode: subagent`, `hidden: true`)
- **Purpose**: Isolated execution roles for analysis, planning, implementation, verification, and docs (e.g., `implementation-planner`, `task-group-implementer`, `code-reviewer`, `spec-auditor`, `docs-operator`)
- **Key Files**: one markdown file per agent — frontmatter `name`, `description`, `model`, `mode`

### Commands
- **Location**: `src/commands/` (6 maintained), generated at runtime (46 wrappers)
- **Purpose**: Slash-command surface; the 46 wrappers are synthesized from `SKILL.md` frontmatter via `renderCommandTemplate`, removing duplication
- **Key Files**:
  - `src/commands/*.md` — 6 maintained wrappers (`work`, `reviews-*`)
  - `src/configuration/commands-config.ts` — synthesis of the 46 runtime wrappers

### Tools
- **Location**: `src/tools/`
- **Purpose**: `verify_template` validates `orchestrator-state.yml` against a template's key structure; `fork_task` deep-copies a research task and trims state at a fork point (registered tool names stay snake_case; their files are kebab-case per lint policy)
- **Key Files**:
  - `src/tools/verify-template.ts` — `verify_template` tool entry
  - `src/tools/fork-task.ts` — `fork_task` tool entry
  - `src/utils/yaml-structure.ts` — key-structure comparison used by validation
  - `src/utils/fork-task.ts` — deep-copy and state-trim logic

### State & Templates
- **Location**: `src/templates/` (5 YAML templates: base + 4 workflows), `.owflow/tasks/` (runtime)
- **Purpose**: Versioned task-state shape; descriptive step slugs tracked in `orchestrator.completed_phases` with resume semantics
- **Step slugs per workflow**:
  - development — 13 (`codebase-analysed`, `tdd-red-proven`, `spec-written`, `implementation-done`, `e2e-run`, `task-completed`, …)
  - migration — 10
  - performance — 9 (`bottlenecks-identified`, `options-chosen`, `verification-done`, …)
  - research — 8 (`brief-written`, …)
- **Key Files**: `src/templates/orchestrator-state-*.yml`

### Build & Distribution
- **Location**: `src/` → `dist/` via `bun tsc` + `scripts/copy-markdowns.js`
- **Purpose**: Publish `dist/` (compiled JS + copied markdown assets) + README + LICENSE to npm
- **Key Files**: `package.json`, `tsconfig.json`, `bunfig.toml`, `scripts/copy-markdowns.js`

## Visual Architecture Context
**Type**: `flowchart` — system-level view: who uses owflow, what it registers into, and how it is distributed. Flowchart rather than `C4Context` so each relationship has its own edge and the label stays readable. Component internals stay in "System Structure" above.

```mermaid
%%{init: {
  "theme": "base",
  "themeVariables": {
    "darkMode": true,
    "background": "#0d1117",
    "primaryColor": "#14181e",
    "primaryTextColor": "#e6edf3",
    "primaryBorderColor": "#383d43",
    "lineColor": "#3d444d",
    "arrowheadColor": "#4493f8",
    "textColor": "#e6edf3",
    "tertiaryColor": "#181c22",
    "titleColor": "#e6edf3",
    "edgeLabelBackground": "#0d1117",
    "stateLabelColor": "#e6edf3",
    "noteBkgColor": "#181c22",
    "noteBorderColor": "#3d444d",
    "noteTextColor": "#e6edf3"
  }
}}%%
flowchart TB
  subgraph distribution["Distribution"]
    direction TB
    maintainer["Plugin Maintainer"]
    npm["npm Registry"]
    maintainer -->|"Publishes package"| npm
  end

  subgraph runtime["Runtime"]
    direction TB
    developer["Developer"]
    opencode["OpenCode Host"]
    owflow["owflow Plugin"]
    developer -->|"Invokes workflows"| opencode
    opencode -->|"Returns phase results"| developer
    opencode -->|"Loads plugin"| owflow
    owflow -->|"Registers skills, commands,<br/>hooks, and tools"| opencode
  end

  npm -->|"Distributes package"| developer
```

## Data Flow
1. OpenCode loads `dist/index.js` and calls the plugin factory.
2. The config hook registers the skills path, command palette, and 23 subagents; lifecycle hooks and tools are registered.
3. A user invokes a command (e.g., `/owflow:development "task"`); the synthesized wrapper instructs the agent to invoke the skill first.
4. The orchestrator skill creates or resumes a task under `.owflow/tasks/<type>/<date-name>/`, bootstrapping `orchestrator-state.yml` from a template.
5. Phases execute: the main agent performs interactive/contextual work and delegates isolated work to subagents via the Task tool; skills are invoked via the Skill tool.
6. Each phase gate records completion slugs in state and presents a results box with a results-acceptance question; subskills never auto-chain.
7. Artifacts (analysis, spec, plan, work log, verification reports) accumulate in the task directory; `verify_template` can validate the state shape.
8. At session compaction, the hook injects a reminder to re-read state so the workflow resumes correctly.

## Component Communication Flow
**Type**: `sequenceDiagram` — time-ordered view of one workflow invocation, showing dispatcher-to-subskill routing, skill vs. subagent delegation, and the step-gate loop. Complements the narrative "Data Flow" above.

```mermaid
%%{init: {
  "theme": "base",
  "themeVariables": {
    "darkMode": true,
    "background": "#0d1117",
    "primaryColor": "#14181e",
    "primaryTextColor": "#e6edf3",
    "primaryBorderColor": "#383d43",
    "lineColor": "#3d444d",
    "arrowheadColor": "#4493f8",
    "textColor": "#e6edf3",
    "tertiaryColor": "#181c22",
    "titleColor": "#e6edf3",
    "edgeLabelBackground": "#0d1117",
    "stateLabelColor": "#e6edf3",
    "noteBkgColor": "#181c22",
    "noteBorderColor": "#3d444d",
    "noteTextColor": "#e6edf3"
  }
}}%%
sequenceDiagram
  actor Dev as Developer
  participant Host as OpenCode Main Agent
  participant Skill as Dispatcher / Subskill
  participant State as orchestrator-state.yml
  participant Sub as Subagent (Task tool)

  Dev->>Host: /owflow:development or /owflow:goal-development
  Host->>Skill: Invoke dispatcher or wrapper skill
  Skill->>State: Read or bootstrap from template
  State-->>Skill: Step state (completed_phases)
  Note over Skill: Dispatcher hands off one subskill while the wrapper invokes each subskill back-to-back
  loop Each incomplete step
    Skill->>Host: Execute step (contextual / interactive work)
    Host->>Sub: Delegate isolated work (Task tool)
    Sub-->>Host: Structured report or artifacts
    Host->>State: Record step slug and artifacts
    Skill-->>Dev: Results box + results-acceptance question
  end
  Dev-->>Skill: Accept
  Skill-->>Dev: Suggested next command (never auto-chains)
  Note over Host,State: On session compaction, hook reminds agent to re-read state
```

## Hooks Mechanism

Two hook layers sit behind one host registration surface assembled in `src/index.ts`:

1. **Built-in lifecycle hooks** — TypeScript handlers the plugin factory registers directly on host hook points (`config`, `chat.message`, `tool.execute.before`, `experimental.session.compacting`, plus 7 passthrough events and the `event` catch-all). They enforce workflow safety and always run.
2. **User hooks** — host-project scripts (`.owflow/hooks/*.sh|*.ps1`, plus the optional `hooks.json` retry configuration) validated once at startup, then dispatched as subprocesses by `HooksWrapper`. They fail closed — with one carve-out: the two tool events escalate through a configurable soft-retry budget (default 3 total attempts) that delivers descriptive `(attempt N/M)` hints into agent context before any abort; `CRITICAL:` signals and budget exhaustion hard-abort via `client.session.abort`; the 8 mutable events can additionally patch their output in place through the `$owflow: 1` mutation envelope; reactive host events and the catch-all `event` record failures without aborting (no `session.idle` feedback loops).

`OWFLOW_HOOKS_DISABLED=1` bypasses layer 2 only. The full behavioral contract (naming, escalation, mutation protocol, session failure state, loop protection, controls) is the operator reference: @.owflow/docs/project/user-hooks.md. This section maps the mechanism to files; the next section renders the structural connections as a diagram.

One dispatch, end to end:

1. A host hook point fires; `HooksWrapper.runHook` groups the validated snapshot entries by event and resolves the sessionID from the payload (also clearing the per-session abort cooldown and the session's tool-hook escalation counters on `chat.message`).
2. `payload-builder.ts` serializes the stdin JSON **per hook entry**: `{ event, session?, owflow?, context }` with host class instances stripped to identity keys, circular references guarded, and — for the two tool events only — the `owflow: { attempt, maxAttempts, lastHint? }` attempt context peeked from the plugin-owned failure tracker.
3. `hook-run-executor.ts` runs each entry through the gate order: disabled → circuit breaker → interpreter availability → spawn.
4. `process-executor.ts` spawns the script (`bash` or `pwsh`/`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File`, workspace as cwd, `OWFLOW_HOOK_TIMEOUT_MS` timeout, default 120 s) while `stream-reader.ts` captures stdout/stderr (4 MB cap).
5. `run-outcome.ts` resolves the outcome before terminal recording: it parses a mutation envelope for mutable events, applies the patch when the retry budget allows (tagged `[<hook-name>]: Hint: <text>`), and classifies the run into ok / soft failure / hard failure / protocol error with the final agent-facing reason.
6. Every state transition is recorded with that reason: PENDING debounced, terminal status flushed immediately to the snapshot; one run-log JSONL line per `runId:status`.
7. Exit 0 continues the operation (a successful post-tool hook's stdout is bridged into the tool output as `[Post-Tool Hint]:`); a soft tool failure hints (thrown `Blocked: ... (attempt N/M)` pre-tool, `[Post-Tool Check Failed (attempt N/M)]` appended to the output post-tool); everything else throws the `Blocked:` error and, for lifecycle gates, aborts the session via `failure-policy.ts` (2 s per-session abort cooldown).

### Registration & Built-in Layer

| File | Responsibility |
| --- | --- |
| `src/index.ts` | Plugin factory; wires built-in + wrapper handlers into the `hooks` object; bounded `agentBySession` attribution map (256 sessions, oldest evicted); dispose fan-out. `createHooksWrapper` is the fail-fast boundary — a bad hooks directory bypasses user hooks while the built-in guard stays active |
| `src/hooks/internal/before-tool.ts` | Destructive bash guard on `tool.execute.before` (`git stash/clean/reset --hard/checkout . /push --force`, `rm -rf`); whitelists 5 subagents (`task-group-implementer`, `test-suite-runner`, `e2e-test-verifier`, `user-docs-generator`, `docs-operator`); 3-attempt escalation on a dedicated in-memory tracker (attempts 1–2 block with a hint, attempt 3 aborts with `CRITICAL:`; only a safe bash command resets it); unexpected guard errors fail open |
| `src/hooks/internal/session-compaction.ts` | Post-compaction injection of the "re-read orchestrator-state.yml" reminder into the rebuilt context |
| `src/types/hook-types.ts` | Event-name enums (dispatchable + host events), registry/log/snapshot types, `HookDigestMode` |
| `src/utils/workflow-paths.ts` | `.owflow/hooks/` path anchors shared by all entry points |

### Discovery (startup, once)

| File | Responsibility |
| --- | --- |
| `src/hooks/hooks-registry.ts` | `scanHooks`: single-level directory scan; kebab-case stem → dotted event mapping (incl. 32 v1 host events); one format per name; the optional `hooks.json` config admitted (exact name) and validated via `hooks-config.ts`; interpreter resolution (`bash`, `pwsh`/`powershell.exe`); FailFast (runtime, throws) vs Report (TUI/tests, collects failures) modes; deterministic event-then-path entry ordering |
| `src/hooks/hooks-diagnostics.ts` | Startup banner rows (`renderSnapshot`, `interpreterLabel`) — console reporting, not TUI rendering |

### Dispatch Pipeline

| File | Responsibility |
| --- | --- |
| `src/hooks/hooks-wrapper.ts` | `HooksWrapper` facade: owns the validated snapshot, the retry config, and the shared runtime trackers (incl. the persistent `HookFailureTracker`); event grouping; the `chat.message` escalation-counter reset; the `session.deleted` failure-state cleanup in the catch-all `event` handler (outside the run serializer, crash-logged as `session_deleted_cleanup`); host-handler factory (7 passthrough events + reactive host-event dispatch + catch-all `event`); crash-log isolation so a failing handler never crashes the host event bus |
| `src/hooks/wrapper/payload-builder.ts` | Per-entry stdin JSON payload; sessionID/event-type extraction from host envelopes; the dedicated `sessionDeletedSessionID` extractor (the `session.deleted` envelope carries `info.id`, which `sessionIDFrom` cannot resolve); identity-key stripping; circular-reference guard; the `owflow` attempt-context injection for the two tool events |
| `src/hooks/wrapper/event-run-serializer.ts` | One in-flight run per event key — duplicate reactive triggers dropped, overlapping runs queued serially |
| `src/hooks/wrapper/hook-run-executor.ts` | `executeHookRun` gate order and outcome handling; silent catch-all successes restore prior status; post-tool hint bridge on success |
| `src/hooks/wrapper/run-outcome.ts` | Pre-recording outcome resolution: mutation-envelope parse, `canApplyMutation` gate (ok or soft failure), ok / soft / hard / protocol-error classification, failure-reason precedence (stderr → envelope reason → envelope hint → `hook failed`) |
| `src/hooks/wrapper/tool-failure-escalation.ts` | The escalation loop for tool events: `maxAttempts` from `hooks-config.ts`, soft pre-tool `Blocked: ... (attempt N/M)` throws, soft post-tool `[Post-Tool Check Failed (attempt N/M)]` output blocks, hard `CRITICAL:` aborts, clean-run re-arm, and the per-entry `owflow` attempt context |
| `src/hooks/wrapper/tool-output-bridge.ts` | Successful post-tool plain-stdout bridge (`[Post-Tool Hint]:` appended to the tool output; empty stdout no-op) |
| `src/hooks/wrapper/run-operations.ts` | `HookRunOperations`: binds recorder/breaker/aborter/trackers per run; all status transitions and run-log appends |

### Process & Failure Posture

| File | Responsibility |
| --- | --- |
| `src/hooks/runtime/process-executor.ts` | Subprocess spawn with interpreter flags, timeout race (kill on expiry), active-process set for dispose, failure-reason formatting |
| `src/hooks/runtime/stream-reader.ts` | Bounded async stream capture (4 MB per stream) |
| `src/hooks/runtime/failure-policy.ts` | `SessionAbortController` (abort only for lifecycle gates; 2 s per-session cooldown) and all `Blocked: ... Hint:` error builders, incl. attempt-aware formatting (`(attempt N/M)` budgets, JSON `reason` parsing, `Blocked:`/stale-suffix stripping, `CRITICAL:` shaping) |
| `src/hooks/runtime/critical-signal.ts` | Case-exact `CRITICAL:` marker detection across stdout, stderr, and the JSON `reason` field |
| `src/hooks/runtime/circuit-breaker.ts` | Loop protection: 4 consecutive failures with ≤500 ms gaps trip a 30 s spawn cooldown per `(event, script, session)` |
| `src/hooks/runtime/hook-failure-tracker.ts` | Per-`(event, key, session)` escalation counters + last hints (the wrapper's instance is persistent; the destructive guard owns a dedicated in-memory one), re-exported via `failure-policy.ts` |
| `src/hooks/runtime/session-failure-state.ts` | Plugin-owned per-session failure state: `owflow-hook-state-<hash>-<sanitized-sessionID>.json` (versioned shape, lazy hydration, atomic `0o600` write-through, best-effort degradation, `clearSession` deletion on the `chat.message` reset, counter drain, and the host `session.deleted` cleanup) |
| `src/hooks/runtime/disable-tracker.ts` | Session/global disable lookup with mtime/size-gated in-memory cache; corrupt or symlinked input fails toward running |
| `src/hooks/runtime/disable-document.ts` | Version-pinned parse of the disable JSON (any deviation decodes to "nothing disabled") |
| `src/hooks/runtime/mutation/` | Mutation protocol: `mutation-envelope.ts` (strict `$owflow: 1` parse/validation), `mutation-notice.ts` (mutable-event set + `[<hook>]: Hint: <text>` tag), `mutation-field-checks.ts` (shared validators), `mutation-appliers.ts` (8 per-event patch appliers) |
| `src/hooks/hooks-config.ts` | `hooks.json` retry-configuration loader (default `2` soft retries; `0` = hard-fail; tool events only) and `resolveMaxAttempts` |

### Persistence Bridge (`/tmp/opencode-<uid>/`, workspace-hashed)

| File | Responsibility |
| --- | --- |
| `src/hooks/runtime/status-recorder.ts` | Atomic temp-file status snapshots (`owflow-hooks-<hash>.json`): 50 ms trailing debounce on PENDING, immediate flush on terminal states; per-hook JSONL appends with `runId:status` dedup (bounded 1,000 entries) and 16 KB non-session stream cap; latest-symlink maintenance |
| `src/hooks/hooks-persistence.ts` | Path resolvers (workspace key = sha256-prefix of the real path; env overrides), `appendWithRotation` (4 MB rotation, symlink-rejecting `O_NOFOLLOW` writes, 0600 perms), crash log, disable-file resolver |
| `src/hooks/hooks-log-reader.ts` | Bounded 256 KB tail-slice reads of the JSONL logs (mtime/size cached, leading partial lines dropped) plus session-scoped readers for the TUI |

### TUI Surface

| File | Responsibility |
| --- | --- |
| `src/tui.ts` | Registers the `sidebar_content` slot; seeds per-session initial states from logs; reads the disable document at render (control truth for the Disabled presentation); wires Show logs / Disable-Enable actions |
| `src/tui/hooks-presenter.ts` | Report-mode scan → sidebar view rows; status labels/colors; run-summary and logs formatters |
| `src/tui/hooks-polling.ts` | 200 ms stat-gated snapshot polling; prunes disposed handles |
| `src/tui/hooks-sidebar.ts`, `src/tui/hooks-sidebar-row.ts` | Row materialization: status orbs, labels, Show logs and Disable/Enable link buttons, session-status matching |
| `src/tui/hooks-dialogs.ts`, `hooks-dialogs-bodies.ts`, `hooks-dialogs-records.ts` | Log detail popup with lazy-loaded scrolling; idle/fallback record shaping |
| `src/tui/disable-file-store.ts` | Disable-entry read/append/remove against the bridge JSON |
| `src/tui/primitives.ts` | Solid runtime loader and sidebar theme tokens |

Operator controls: `OWFLOW_HOOKS_DISABLED=1` (bypass user hooks), `OWFLOW_HOOK_TIMEOUT_MS` (spawn timeout, default 120 s), `OWFLOW_HOOKS_STATUS_FILE`, `OWFLOW_HOOK_LOGS_FILE`, `OWFLOW_HOOKS_DISABLE_FILE`, `OWFLOW_HOOKS_STATE_DIR` (path/directory overrides for tests/debug).

## Hooks System Architecture
Structural connections between user hook execution (`src/hooks/`), the filesystem state bridge, and the interactive TUI surface (`src/tui/` and `src/tui.ts`):

```text
+-----------------------------------------------------------------------------------+
|                                HOST FILESYSTEM                                    |
|                                                                                   |
|                           .owflow/hooks/*.sh, *.ps1                               |
+---------------------------------------+-------------------------------------------+
                                        |
                                        v
+-----------------------------------------------------------------------------------+
|                        hooks-registry.ts (scanHooks)                              |
+-------------------+-------------------------------------------+-------------------+
                    |                                           |
                    | (FailFast mode)                           | (Report mode)
                    v                                           v
+---------------------------------------+   +---------------------------------------+
|     hooks-wrapper.ts & wrapper/*      |   |        tui/hooks-presenter.ts         |
|---------------------------------------|   |---------------------------------------|
| - payload-builder.ts (per-entry stdin)|   | - buildActiveHooksView()              |
| - hook-run-executor.ts (run driver)   |   | - statusLabelFor() / colorForStatus() |
| - run-outcome.ts (mutation+classify)  |   | - formatHookRunSummary/LogsMessage()  |
| - tool-failure-escalation.ts (N/M)    |   |                                       |
| - tool-output-bridge.ts (hint bridge) |   |                                       |
| - event-run-serializer.ts (serialize) |   |                                       |
| - run-operations.ts (run state)       |   |                                       |
| - process-executor.ts (spawn & flags) |   |                                       |
| - stream-reader.ts (4 MB cap)         |   |                                       |
| - status-recorder.ts (atomic/debounce)|   |                                       |
| - circuit-breaker.ts (loop guard)     |   |                                       |
| - critical-signal.ts (CRITICAL:)      |   |                                       |
| - failure-policy.ts (abort cooldown)  |   |                                       |
| - hook-failure-tracker.ts (counters)  |   |                                       |
| - session-failure-state.ts (persist)  |   |                                       |
| - runtime/mutation/ ($owflow: 1)      |   |                                       |
+-------------------+-------------------+   +--------+--------------------+---------+
                    |                                |                    |
          writes / appends                           |                    |
                    |                                v                    v
                    v                     +--------------------+ +--------------------+
+---------------------------------------+ | hooks-sidebar.ts   | | hooks-dialogs.ts   |
|         SHARED LOG BRIDGE             | |--------------------| |--------------------|
|        (/tmp/opencode-<uid>/)         | | - materialize-     | | - openHookLog-     |
|---------------------------------------| |   Sidebar()        | |   Popup()          |
| - owflow-hooks-*.json   (snapshot)    | | - Renders status   | | - Detail modal     |
| - owflow-hook-logs-*-[hook].jsonl     | | - orbs & labels    | | - Logs scrollbox   |
| - owflow-hooks-latest-*.jsonl (link)  | +---------+----------+ +---------+----------+
| - owflow-hook-state-*-[session].json  |           |                      |
|   (escalation counters)               |           |                      |
+-------------------+-------------------+           |                      |
                    ^                               |                      |
          path resolution, writers & readers        |                      |
                    |                               |                      |
+-------------------+-------------------+           |                      |
|      hooks-persistence.ts (write)     |           |                      |
|      hooks-log-reader.ts (read)       |           |                      |
|---------------------------------------|           |                      |
| - resolveHooksStatusFile() / LogFile()|           |                      |
| - resolveHooksLatestSymlink()         |           |                      |
| - appendWithRotation() / crash logs   |           |                      |
| - readHookStatusSnapshot()            |           |                      |
| - readHookLogRecords() (tail slice)   |           |                      |
| - readSessionLatestLogs() / HookLogs()|           |                      |
+---------+-------------------+---------+           |                      |
          |                   |                     |                      |
          | reads snapshot    +-------------+       |                      |
          | & session logs                  |       |                      |
          v                                 v       v                      v
+-----------------------------------------------------------------------------------+
|                                     tui.ts                                        |
|-----------------------------------------------------------------------------------|
| - Registers "sidebar_content" slot in OpenCode TUI                                |
| - Delegates to src/tui/: hooks-polling.ts (200ms status tick), hooks-sidebar.ts,  |
|   hooks-dialogs.ts (openHookLogPopup() on click) with support modules             |
+-----------------------------------------------------------------------------------+
```

Note: per-file responsibilities are mapped in the "Hooks Mechanism" section above. Only the diagram-specific clarification remains here: `hooks-diagnostics.ts` (`renderSnapshot`, `interpreterLabel`) is console reporting for plugin startup banners (`src/index.ts`), not direct TUI rendering.

## External Integrations
- **OpenCode host runtime** — plugin config, hooks, tools, skill/agent/command registration
- **npm registry** — distribution of the `owflow` package
- **GitHub / Codeberg remotes** — source hosting
- No databases, third-party APIs, or network services at runtime

## Database Schema
Not applicable. Structured persistence is YAML state files validated structurally against `src/templates/*.yml` by the `verify_template` tool.

## Configuration
- **Build/tooling**: `package.json`, `tsconfig.json`, `bunfig.toml`
- **Host registration**: runtime mutation of the OpenCode config object (never overwrites user-configured agents/commands)
- **Workflow runtime**: `.owflow/tasks/**/orchestrator-state.yml`; docs and standards in `.owflow/docs/`
- **Project instructions**: `AGENTS.md` (AI contributor guide)

## Deployment Architecture
No containers or cloud infrastructure. Deployment is `npm publish` guarded by `prepack` → `bun run build` (rm dist → type-check → tests → copy markdowns). Local development installs via `bun run local-install` (`opencode plugin "$(pwd)" --global --force`).

---
*Based on codebase analysis performed 2026-12-03*
