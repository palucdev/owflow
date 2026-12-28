![Owflow logo](logo.png)

# Owflow

**Structured, standards-aware development workflows for OpenCode**

Describe what you want to build, and the plugin handles the rest - from specification through implementation to verification - while enforcing your project's coding standards at every step.

Started as a simple OpenCode fork of [Maister Claude Code plugin](https://github.com/SkillPanel/maister), Owflow aims to deliver production ready workflows using the full [Opencode](https://opencode.ai/) plugin support.

## What You Get

- **Guided workflows** for features, bug fixes, enhancements, performance, migrations and research
- **Auto-discovered standards** from your codebase - config files, source patterns, and documentation are analyzed and enforced throughout every workflow
- **Test-driven implementation** with automated planning, incremental verification, and full test suite runs before completion
- **Pause and resume** any workflow - state is preserved across sessions
- **Production readiness checks** including code review, reality assessment, and pragmatic over-engineering detection

## Getting Started

### Directory Structure

```
owflow/
├── docs/                   # Plugin documentation (commands, workflows)
├── scripts/                # Build and utility scripts
└── src/                    # Source code
    ├── __tests__/          # Test suites
    ├── agents/             # Agent definitions and prompts (.md)
    ├── commands/           # Maintained content commands (.md); the rest are generated from skill frontmatter
    ├── configuration/      # Handlers for agent, command, and skill configurations
    ├── hooks/              # OpenCode lifecycle hooks (tool execution, compaction)
    ├── skills/             # Workflows, orchestrators, and reusable skills
    ├── templates/          # Orchestrator state and task YAML templates
    ├── tools/              # Custom OpenCode tool implementations
    ├── types/              # TypeScript type definitions
    ├── utils/              # Internal utility functions
    └── index.ts            # Main plugin entry point
```

### Prerequisites

- [Opencode](https://opencode.ai/) CLI installed and configured
- [Bun](https://bun.sh/) >= 1.3 (used by OpenCode)

### Installation

#### Add owflow to the `plugin` array in your `opencode.json` ([global or project-level](https://opencode.ai/docs/plugins/#load-order)):

To use it across multiple repos it is advised to use the global level:

Linux/MacOS:

```sh
~/.config/opencode/opencode.json
```

Windows:

```powershell
\Users\YourUsername\.config\opencode\opencode.json
```

In `opencode.json`:

```json
{
  ...
  "plugin": ["owflow@latest"]
  ...
}
```

### Initial project setup

Initialize your project to auto-detect coding standards and generate project documentation:

```bash
/owflow:flow-init
```

This scans your codebase and creates `.owflow/` with standards, docs, and task folders. May take a few minutes on larger projects.

If you have another project already using Owflow, you can reuse its standards as a starting point:

```bash
/owflow:flow-init --standards-from=/path/to/other-project
```

### First Workflow

```bash
/owflow:development Add user profile page with avatar upload
```

Or just discuss your task with Agent and then run:

```bash
/owflow:development
```

The plugin picks up context from your conversation - no arguments needed. Prefer everything in one session? Use `/owflow:goal-development` (autonomous mode) instead - it runs the same pipeline without handoffs between phases (subskills run back-to-back in one session).

## How It Works

1. You describe a task - either as an argument or just in conversation
2. The plugin classifies it (feature, bug, enhancement, etc.) and proposes a workflow
3. You confirm, and it guides you through the pipeline of development subskills: **analysis → spec → plan → implement → verify → finalize**
4. At each phase, it asks for your input and decisions
5. You get tested, verified code with a detailed work log

All artifacts are saved in `.owflow/tasks/` organized by type and date.

### Context-Aware Commands

Every workflow command works without arguments. The plugin reads your current conversation to extract the task description and auto-detect the task type:

```
You: "The login page throws a 500 error when the session expires"
You: /owflow:development
→ Auto-detects: bug fix, extracts description from conversation
```

```
You: /owflow:standards-update
→ Scans conversation for patterns like "we always use..." or "prefer X over Y"
```

You can always be explicit when you prefer - arguments and flags simply override the auto-detection.

## Supported Workflows

| Command                    | Use When                                       |
| -------------------------- | ---------------------------------------------- |
| `/owflow:development`      | Features, bug fixes, enhancements              |
| `/owflow:research`         | Research with synthesis and solution design    |
| `/owflow:performance`      | Optimizing speed or resource usage             |
| `/owflow:migration`        | Changing technologies or patterns              |

Use `/owflow:work` as a single entry point — it classifies the task with the `task-classifier` subagent and routes to the right workflow.

### Autonomous Workflows

Each workflow has a `/owflow:goal-*` equivalent that runs the same pipeline back-to-back in one session, pausing at decision gates between steps. Both modes share one task state, so you can mix them freely on a single task.

| Command                    | Runs                          |
| -------------------------- | ----------------------------- |
| `/owflow:goal-development` | The full development pipeline |
| `/owflow:goal-research`    | The full research pipeline    |
| `/owflow:goal-performance` | The full performance pipeline |
| `/owflow:goal-migration`   | The full migration pipeline   |

### Research Utility

| Command                       | Use When                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `/owflow:research-quick "<description>"` | Condensed research: brief → plan → gather → synthesis in one pass     |
| `/owflow:research-fork <task-path> ["<what this fork should explore>"]` | Branch a research task and re-run from the fork point with different choices |

### Migration Subskills

Migration runs as a pipeline of eight standalone subskills — `/owflow:migration-analyze`, `/owflow:migration-target`, `/owflow:migration-spec`, `/owflow:migration-plan`, `/owflow:migration-implement`, `/owflow:migration-verify`, `/owflow:migration-fix`, `/owflow:migration-finalize` — with `/owflow:migration` as the dispatcher and `/owflow:goal-migration` running the whole pipeline in one session. Flags: `--from=<slug>`, `--type=code|data|architecture|general`, `--no-web-research`.

### Quick Commands

For smaller tasks that don't need a full workflow:

| Command                          | Use When                                                    | Artifacts                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `/owflow:dev-spec --quick`       | Standards-aware, resumable spec before any plan — spec only | `orchestrator-state.yml`, `analysis/quick-analysis.md`, `analysis/requirements.md`, `implementation/spec.md`                              |
| `/owflow:dev-plan --quick`       | Standards-aware, resumable plan before coding — plan only   | `orchestrator-state.yml`, `analysis/quick-analysis.md`, `implementation/spec.md`, `implementation/implementation-plan.md`                |
| `/owflow:dev-implement --quick`  | Task is clear, no architectural decisions needed            | `orchestrator-state.yml`, `analysis/quick-analysis.md`, `implementation/spec.md`, `implementation/implementation-plan.md`, `work-log.md` |
| `/owflow:dev-bugfix`             | Quick TDD-driven bug fix — write failing test, fix, verify  | `orchestrator-state.yml`, `analysis/findings.md`, `summary.md`                                                                            |

Every quick lane creates a standard development task under `.owflow/tasks/development/` (full `orchestrator-state.yml` with the lane as `orchestrator.entry_point`) and stops at that lane's exit gate — continuable later by any dev-* subskill (`/owflow:dev-verify`, `/owflow:development <task-path>`, …).

Quick development uses the standard pipeline instead: `/owflow:dev-implement --quick "<description>"` bootstraps a regular development task (`orchestrator-state.yml`, condensed spec + plan), implements it, and stops — continue later with `/owflow:dev-verify` or stop there if the results are enough. Plan-only tasks work the same way: `/owflow:dev-plan --quick "<description>"` bootstraps a regular development task and stops after the plan — continue with `/owflow:dev-implement` or stop there if the plan is enough. Spec-only tasks condense one step further: `/owflow:dev-spec --quick "<description>"` bootstraps a regular development task and stops after the condensed specification (written directly on the fly, no specification-creator subagent; audit skipped) — continue with `/owflow:dev-plan` or stop there if the spec is enough.

**The `--quick` flag is optional.** You can start from a bare prompt with any quick-lane command — the skill bootstraps the task and then asks whether to run the condensed quick lane or escalate to the full pipeline. Pass `--quick` to skip that question and go straight to the quick lane. Invoked with no argument at all, the skill prompts you for a task description, task path, or identifier. Bug-shaped descriptions route to `/owflow:dev-bugfix` instead (you can insist on proceeding if you prefer).

```bash
# Quick lane, no questions asked
/owflow:dev-spec --quick "Add server-side pagination to the users list"
/owflow:dev-plan --quick "Add rate limiting to the public API"
/owflow:dev-implement --quick "Add a logout button to the navbar"

# Bare prompt — the skill asks: quick lane or full pipeline?
/owflow:dev-spec "Design the CSV export for the invoices table"
/owflow:dev-plan "Add rate limiting to the public API"
/owflow:dev-implement "Add CSV export to the invoices table"

# No argument — prompts for a description, task path, or identifier
/owflow:dev-spec
/owflow:dev-plan
/owflow:dev-implement
```

### Fine-Grained Control: Development Subskills

The full `/owflow:development` workflow consists of standalone subskills — `/owflow:dev-analyze`, `/owflow:dev-tdd-red`, `/owflow:dev-spec`, `/owflow:dev-plan`, `/owflow:dev-implement`, `/owflow:dev-verify`, `/owflow:dev-finalize` — which you can also invoke individually. Each accepts a task path, or just a task-directory identifier:

```bash
/owflow:dev-spec 2026-01-12-my-feature
/owflow:dev-verify .owflow/tasks/development/2026-01-12-my-feature
```

If a subskill is invoked too early in the workflow (prerequisite phases not yet complete), it stops and tells you exactly which steps to run first, in order. If the workflow state doesn't exist yet, use `/owflow:development <description>` to start from scratch.

### Fine-Grained Control: Performance Subskills

The full `/owflow:performance` workflow consists of standalone subskills — `/owflow:performance-analyze`, `/owflow:performance-spec`, `/owflow:performance-plan`, `/owflow:performance-implement`, `/owflow:performance-verify`, `/owflow:performance-finalize` — which you can also invoke individually. Each accepts a task path, or just a task-directory identifier:

```bash
/owflow:performance-analyze 2026-01-12-dashboard-queries
/owflow:performance-verify .owflow/tasks/performance/2026-01-12-dashboard-queries
```

If a subskill is invoked too early in the workflow (prerequisite steps not yet complete), it stops and tells you exactly which steps to run first, in order. If the workflow state doesn't exist yet, use `/owflow:performance <description>` to start from scratch.

## Standards-Aware Development

This is the key differentiator. Owflow doesn't just run workflows - it learns your project's conventions and enforces them:

- **`/owflow:flow-init`** scans config files, source code, and documentation to auto-detect your coding standards
- **Continuous checking** - standards are consulted before specification, during planning, and while coding (not just at the start)
- **`/owflow:standards-discover`** refreshes standards from your evolving codebase
- **`/owflow:standards-update`** lets you add or refine standards manually, or sync from another project with `--from=PATH`

Standards live in `.owflow/docs/standards/` and are indexed in `.owflow/docs/INDEX.md`.

**Important**: Do not use plan mode with workflows (see [Best Practices](#best-practices) below).

## User Hooks

Extend OpenCode's lifecycle with your project's own scripts. Drop hook scripts into `.owflow/hooks/` and owflow dispatches them through its hook handlers - no plugin code required.

### TUI status and troubleshooting

![Hooks status on tui](./docs/images/tui_hook_status.png)

Loaded hooks and their statuses are displayed in the top of sidebar menu. Each hook renders two lines: the name/status line (colored orb, hook name, status label) is not clickable, and beneath it a line of background-less link buttons - `Show logs` opens the hook's detail popup, and `Disable`/`Enable` toggles that hook for the current session at runtime - no restart needed. Disabling settles the row to a hollow status orb with a muted `Disabled` label (which persists across re-renders while the disable entry exists) until you re-enable it. Disables are session-scoped (a session's slot only suppresses that session's dispatches).

![TUI hook status popup](./docs/images/tui_hook_popup.png)

In the hook details popup there are hook run metadata available as well as a button to check errors and info logs for the given run.

![TUI hook logs popup](./docs/images/tui_hook_logs_popup.png)

Hook logs popup is scrollable and displays stderr and stdout logs in a separate blocks. Log file should be present on the disk for more detailed examination. Logs in popup serves as a quick way for human verification of problems during given session.

### File Placement and Naming Rules

- **Where to place files**: Place all hook scripts directly inside `.owflow/hooks/` at the root of your project (e.g., `<project-root>/.owflow/hooks/tool-execute-before.sh`). Discovery is flat (one directory level only, no subdirectories).
- **How to name files**: Name each file `<kebab-case-event>.<ext>`, where the lowercase kebab-case stem (`[a-z0-9]+(-[a-z0-9]+)*`) maps directly to the dotted hook or event name by replacing `-` with `.` (for example, `tool-execute-before.sh` → `tool.execute.before`, `session-idle.ps1` → `session.idle`).
- **Supported extensions**: Use `.sh` (executed via `bash`) or `.ps1` (executed via `pwsh` / `powershell.exe`).
- **One file per hook**: Each hook name may exist in **exactly one** format (`.sh` or `.ps1` - never both), and `.owflow/hooks/` must not contain any non-hook files (no READMEs, subdirectories, dotfiles, or log files).

| Extension | Interpreter | Transport |
| --------- | ----------- | --------- |
| `.sh` | subprocess via `bash` | JSON payload on stdin; exit 0 = ok, non-zero exit = block |
| `.ps1` | subprocess via `pwsh`/`powershell.exe` | JSON payload on stdin; exit 0 = ok, non-zero exit = block |

**All hooks are gate hooks** governed by universal fail-closed semantics (11 stable lifecycle events and 32 host events — 43 hookable names) using the standard **git-hooks contract**:
- **Input (`stdin`)**: JSON `{ event, session?: { sessionID }, owflow?, context }`. `context` merges the hook's input and output objects; host class instances inside it are stripped to identity keys. For the two tool events, owflow injects an `owflow` block — `{ attempt, maxAttempts, lastHint? }` — so scripts can number their reports without keeping private state (see [Tool Hook Failure Escalation](#tool-hook-failure-escalation)).
- **Output (`exit code` + `stdout`/`stderr`)**: Exit `0` succeeds; a non-zero exit (or timeout) rejects the operation. The two tool events (`tool.execute.before`, `tool.execute.after`) get a **configurable soft-retry escalation** with descriptive hints before any session abort; every other hook fails closed with a `Blocked:` error (using `stderr` or `stdout` as the reason) and terminates the active session. Missing interpreters and spawn failures fail closed at fire time. The 8 mutable events may instead print a mutation envelope on stdout to patch their output in place (see [Mutation Protocol](#mutation-protocol)).

### Available Lifecycle Hooks (11)

Lifecycle hooks attach directly to OpenCode's plugin hook points:

| Event Name | Script File Name (`.sh` or `.ps1`) | Point of Execution |
| ---------- | ---------------------------------- | ------------------ |
| `config` | `config.<ext>` | Fires once during plugin initialization after owflow registers its skills, commands, and agents into the OpenCode configuration. |
| `chat.message` | `chat-message.<ext>` | Fires when a user submits a chat message in a session, before the model processes the turn. |
| `chat.params` | `chat-params.<ext>` | Fires when model generation parameters (such as temperature, topP, or provider options) are prepared for a chat request. |
| `chat.headers` | `chat-headers.<ext>` | Fires when HTTP headers are being assembled for an outgoing model provider request. |
| `command.execute.before` | `command-execute-before.<ext>` | Fires immediately before a slash command is executed. |
| `tool.definition` | `tool-definition.<ext>` | Fires when a tool's schema and description are being resolved for presentation to the model. |
| `tool.execute.before` | `tool-execute-before.<ext>` | Fires immediately before a tool call executes, right after owflow's built-in destructive-command guard passes. |
| `tool.execute.after` | `tool-execute-after.<ext>` | Fires immediately after a tool call finishes executing and produces its result. |
| `shell.env` | `shell-env.<ext>` | Fires when environment variables are being constructed for a shell execution context. |
| `event` | `event.<ext>` | Catch-all hook that fires on every event emitted on the OpenCode event bus, after any matching host-event hook runs. |
| `dispose` | `dispose.<ext>` | Fires when the plugin instance is being shut down and disposed. |

### Available Host Events (32)

Host events are emitted on OpenCode's event bus and routed through the `event` hook handler when `event.type` matches:

| Event Name | Script File Name (`.sh` or `.ps1`) | Point of Execution |
| ---------- | ---------------------------------- | ------------------ |
| `command.executed` | `command-executed.<ext>` | Fires after a slash command has finished executing. |
| `file.edited` | `file-edited.<ext>` | Fires when a file in the workspace is modified by a tool or editor operation. |
| `file.watcher.updated` | `file-watcher-updated.<ext>` | Fires when the workspace filesystem watcher detects a file creation, change, or deletion. |
| `installation.update-available` | `installation-update-available.<ext>` | Listed in the host event table for when a newer OpenCode version is detected (note: because stem derivation maps all `-` to `.`, only the catch-all `event.<ext>` hook can observe this event). |
| `installation.updated` | `installation-updated.<ext>` | Fires after the OpenCode installation has been upgraded to a new version. |
| `lsp.client.diagnostics` | `lsp-client-diagnostics.<ext>` | Fires when a Language Server Protocol (LSP) client publishes updated diagnostics for workspace files. |
| `lsp.updated` | `lsp-updated.<ext>` | Fires when the status or configuration of connected LSP servers changes. |
| `message.part.removed` | `message-part-removed.<ext>` | Fires when a streaming or recorded content part is removed from a chat message. |
| `message.part.updated` | `message-part-updated.<ext>` | Fires when a content part of a chat message (such as text, reasoning, or a tool call) is created or updated. |
| `message.removed` | `message-removed.<ext>` | Fires when a message is deleted from a session's conversation history. |
| `message.updated` | `message-updated.<ext>` | Fires when a chat message's metadata or state is created or updated in a session. |
| `permission.replied` | `permission-replied.<ext>` | Fires when the user responds (approve or deny) to a runtime permission prompt. |
| `permission.updated` | `permission-updated.<ext>` | Fires when a permission request or rule state is created or updated. |
| `pty.created` | `pty-created.<ext>` | Fires when a new pseudo-terminal (PTY) session is spawned. |
| `pty.deleted` | `pty-deleted.<ext>` | Fires when a pseudo-terminal (PTY) session is removed and cleaned up. |
| `pty.exited` | `pty-exited.<ext>` | Fires when the underlying process inside a pseudo-terminal (PTY) session exits. |
| `pty.updated` | `pty-updated.<ext>` | Fires when a pseudo-terminal (PTY) session's state, title, or dimensions change. |
| `server.connected` | `server-connected.<ext>` | Fires when a client establishes a connection to the OpenCode server. |
| `server.instance.disposed` | `server-instance-disposed.<ext>` | Fires when an OpenCode server instance for a workspace is torn down and disposed. |
| `session.compacted` | `session-compacted.<ext>` | Fires after a session's conversation history has finished compacting. |
| `session.created` | `session-created.<ext>` | Fires when a new OpenCode chat session is created. |
| `session.deleted` | `session-deleted.<ext>` | Fires when an existing OpenCode chat session is deleted. |
| `session.diff` | `session-diff.<ext>` | Fires when the file diff summary for a session is computed or updated. |
| `session.error` | `session-error.<ext>` | Fires when an unhandled error occurs during session execution. |
| `session.idle` | `session-idle.<ext>` | Fires when a session finishes processing its current turn and transitions to the idle state. |
| `session.status` | `session-status.<ext>` | Fires whenever a session transitions between runtime states (such as busy, idle, or retrying). |
| `session.updated` | `session-updated.<ext>` | Fires when a session's metadata (such as title, sharing state, or timestamps) is updated. |
| `todo.updated` | `todo-updated.<ext>` | Fires when the session's todo list is created or modified via `todowrite`. |
| `tui.command.execute` | `tui-command-execute.<ext>` | Fires when a UI command is triggered inside the OpenCode TUI. |
| `tui.prompt.append` | `tui-prompt-append.<ext>` | Fires when text is programmatically appended to the TUI prompt input box. |
| `tui.toast.show` | `tui-toast-show.<ext>` | Fires when a toast notification is displayed in the OpenCode TUI. |
| `vcs.branch.updated` | `vcs-branch-updated.<ext>` | Fires when the active version-control (Git) branch changes in the workspace. |

**Excluded names** (10): `permission.ask`, `tool`, `auth`, `provider`, and `experimental.provider.small_model` are reserved OpenCode plugin surfaces, and the 5 experimental events (`experimental.chat.messages.transform`, `experimental.chat.system.transform`, `experimental.session.compacting`, `experimental.compaction.autocontinue`, `experimental.text.complete`) are no longer user-hookable — naming a script after any of them fails startup validation. owflow's own post-compaction reminder still uses `experimental.session.compacting` internally.

### Tool Hook Failure Escalation

`tool.execute.before` and `tool.execute.after` are the only user hooks with a soft-retry budget. Instead of aborting the session on the first failure, owflow counts failures per `(event, script, session)` and delivers descriptive, actionable hints into the agent's context so it can self-correct; escalation to a hard session abort happens only when the budget is exhausted or a `CRITICAL:` signal is present.

- **Budget**: `maxAttempts = retries + 1` — by default `retries = 2`, i.e. **3 total attempts** (identical to the fixed 3-attempt behavior when no `hooks.json` exists). A clean run re-arms the budget; **every user instruction (`chat.message` turn) resets all of the session's tool-hook counters and last hints** — even when no `chat-message` script exists.
- **Soft `tool.execute.before` failure** (attempt N < M): the tool call is rejected with `Blocked: <reason> (attempt N/M). Hint: <hint>` — the session stays alive and the agent sees the error.
- **Soft `tool.execute.after` failure** (attempt N < M): the run continues — `[Post-Tool Check Failed (attempt N/M)]:\n<reason>\nHint: Fix the reported issues to keep code quality standards.` is appended to the tool output, and the remaining hooks still run.
- **Hard failure** (attempt N = M, or `CRITICAL:` on any attempt): the session is aborted (`client.session.abort`, 2s per-session cooldown) and the agent-facing error is `Blocked: CRITICAL: <reason> failed N times. Halting conversation. Hint: <hint>`.
- **`CRITICAL:` hard stop**: a case-exact `CRITICAL:` marker in a hook's stdout, stderr, or JSON `reason` field bypasses the grace period and aborts on attempt 1 — use it for conditions that must stop the conversation immediately:

```bash
echo "CRITICAL: credentials leaked into the repository. Halting conversation." >&2
exit 1
```

- **Script-facing contract**: the stdin payload's `owflow` block carries `{ attempt, maxAttempts, lastHint? }` (the hint text from the previous failed attempt, omitted on the first) — scripts number their reports from it and keep no state of their own. `lastHint` lets a script escalate its message wording across attempts.
- **Everything else is unchanged**: non-tool gate hooks (e.g. `shell.env`, `command.execute.before`, `chat.*`, `config`, `dispose`) still fail closed on the first failure; reactive host events still record failures without aborting; missing interpreters, spawn failures, and circuit-breaker trips stay hard.

**Soft vs hard failure matrix** (tool events, budget M):

| Scenario | Classification | Session | Agent sees |
| -------- | -------------- | ------- | ---------- |
| `tool.execute.after` fails, attempt < M, no `CRITICAL:` | Soft | Alive | `[Post-Tool Check Failed (attempt N/M)]` block appended to the tool output |
| `tool.execute.before` fails, attempt < M, no `CRITICAL:` | Soft | Alive | `Blocked: <reason> (attempt N/M). Hint: ...` (tool call rejected) |
| Either tool hook fails, attempt = M | Hard | Aborted | `Blocked: CRITICAL: <reason> failed M times. Halting conversation. Hint: ...` |
| `CRITICAL:` in stdout/stderr/JSON `reason` on any attempt | Hard | Aborted | `Blocked: CRITICAL: ... Halting conversation. Hint: ...` (attempt 1) |
| Clean run (exit 0) | Reset | Alive | Normal output; counter re-armed |
| New user instruction (`chat.message`) | Reset | Alive | All session tool-hook counters + last hints cleared |

**Retry configuration** (`.owflow/hooks/hooks.json`):

```json
{
  "retries": {
    "tool.execute.after": 1,
    "tool.execute.before": 0
  }
}
```

- Value = soft retries allowed; hard fail on attempt N+1 (`maxAttempts = N + 1`). Default `2` (3 total attempts); `0` = the first failure is hard (pre-escalation fail-closed for that event's user hooks).
- Keys are limited to the two tool events; the built-in destructive-command guard is excluded (its budget is fixed at 3 attempts).
- Strict validation (top-level `retries` object only, integer values `>= 0`, exact file name `hooks.json`): an invalid file fails the startup digest with the standard recovery hint — user hooks are bypassed until fixed while the built-in guard stays active. Remove the file to return to the defaults.

### Post-Tool Hint Bridge

A **successful** `tool.execute.after` hook's plain-text stdout does not just land in the runtime log: it is appended to the tool result as

```
[Post-Tool Hint]:
<stdout>
```

so feedback (lint summaries, verification notes, warnings) reaches the agent's context without interrupting the turn. Empty stdout is a no-op; a mutation envelope (below) takes over the output patch and suppresses the plain hint; a failing post-tool run produces the `[Post-Tool Check Failed (attempt N/M)]` block instead.

### Mutation Protocol

8 stable mutable hooks can **patch their own output in place** by printing a single JSON envelope on stdout instead of plain text:

```json
{
  "$owflow": 1,
  "mutate": { "...": "per-event patch fields" },
  "hint": "one-line explanation shown to the agent"
}
```

Envelope rules (strictly validated — an invalid envelope is a hook failure under the same soft-retry policy, reported as `invalid mutation payload: <detail>`):

- `$owflow` must be exactly `1` (protocol version). Candidate detection requires trimmed stdout to start with `{`, parse as JSON, and contain `$owflow` — ordinary text or JSON without the marker is ignored, never an error.
- `mutate` must be a plain object; unknown patch fields per event are rejected (`unsupported field "..." in <event> mutation`).
- `hint` is required — a non-empty string. It becomes the agent-facing tag `[<hook-name>]: Hint: <text>` (hook name = script stem, e.g. `tool-execute-after`) attached to every applied mutation.
- `reason` is optional (a string; used in failure reasons before the hint).
- No unknown top-level fields.

Semantics:

- Envelopes are **accepted on success and soft failures**; on **hard failures** (final attempt or `CRITICAL:`) the envelope is ignored entirely.
- Failure reason precedence: `stderr` → envelope `reason` → envelope `hint` → `hook failed`.
- `CRITICAL:` inside `hint` is ordinary text — only stderr and the envelope `reason` field count as hard-stop signals for envelope runs.
- On success the tag becomes the run's recorded reason; for `tool.execute.after` it is appended to the tool output (replacing the plain post-tool hint). On a soft `tool.execute.before` failure the merged `args` reach the tool call and the thrown `Blocked:` error carries `... [tool-execute-before]: Hint: <text>`.
- Print diagnostics to `stderr` (captured into the runtime logs) and keep stdout for the protocol.

Supported mutable hooks and their `mutate` fields:

| Event | Mutable fields | Semantics |
| ----- | -------------- | --------- |
| `chat.message` | `message` (`agent`, `model` {`providerID`,`modelID`}, `system`, `tools`), `parts` | Merge message fields (identity fields like `id`/`sessionID` are rejected); replace `parts` contents in place; the tag is appended as a trailing text part. |
| `chat.params` | `temperature`, `topP`, `topK`, `maxOutputTokens`, `options` | Assign numbers (`null` unsets); shallow-merge `options`. |
| `chat.headers` | `headers` | Shallow-merge a string record. |
| `command.execute.before` | `parts` | Replace `parts` contents; tag appended as a part. |
| `tool.definition` | `description`, `parameters` | Assign string `description`; replace the `parameters` object. |
| `tool.execute.before` | `args` | Shallow-merge onto the existing args (the live tool call receives the patch). |
| `tool.execute.after` | `title`, `output`, `metadata` | Assign strings `title`/`output`; shallow-merge `metadata`. |
| `shell.env` | `env` | Shallow-merge a string record. |

**Bash** (`.owflow/hooks/tool-execute-after.sh`) — append a verification note to the tool result:

```bash
#!/usr/bin/env bash
set -euo pipefail

envelope="$(cat)"
file="$(jq -r '.context.args.filePath // .context.args.file_path // ""' <<<"$envelope")"

# ... run your check on "$file" ...

printf '{"$owflow":1,"mutate":{"output":"verified: %s"},"hint":"checked %s after the edit"}' "$file" "$file"
```

**PowerShell** (`.owflow/hooks/chat-params.ps1`) — cap the temperature for this turn:

```powershell
$ErrorActionPreference = "Stop"

$envelope = [Console]::In.ReadToEnd() | ConvertFrom-Json

# ... decide the override ...

$payload = @{
  '$owflow' = 1
  mutate    = @{ temperature = 0.2 }
  hint      = 'temperature capped for deterministic generation'
}
$payload | ConvertTo-Json -Compress | Write-Output
```

Exit `0` alongside the envelope; on a soft-retry failure (exit `1` with the envelope still printed) the mutation is applied as well, so the agent gets both the patch and the failure hint.

### Example hook in both formats

The same logging hook - it records the event, session, tool, and command from stdin - written in each supported format. Save **one** of these as `.owflow/hooks/tool-execute-before.<ext>`; the same hook name may not exist in two formats.

Scripts may log to stdout or stderr; both are captured automatically and shown in the TUI logs popup. Their working directory is the project root. Keep ad-hoc log files outside `.owflow/hooks/` - the strict digest allows only hook scripts there.

**Bash** (`.owflow/hooks/tool-execute-before.sh`, uses `jq`):

```bash
#!/usr/bin/env bash
set -euo pipefail

envelope="$(cat)"
event="$(jq -r '.event // "unknown"' <<<"$envelope")"
session="$(jq -r '.session.sessionID // "unknown"' <<<"$envelope")"
tool="$(jq -r '.context.tool // "?"' <<<"$envelope")"
command="$(jq -r '.context.args.command // ""' <<<"$envelope")"

printf '%s [example-hook] %s session=%s tool=%s command=%s\n' \
  "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$event" "$session" "$tool" "$command" >> .owflow/hook-events.log
```

**PowerShell** (`.owflow/hooks/tool-execute-before.ps1`):

```powershell
$ErrorActionPreference = "Stop"

$envelope = [Console]::In.ReadToEnd() | ConvertFrom-Json
$context = $envelope.context
$session = if ($envelope.session.sessionID) { $envelope.session.sessionID } else { "unknown" }
$stamp = Get-Date -Format o

$line = "$stamp [example-hook] $($envelope.event) session=$session tool=$($context.tool) command=$($context.args.command)"
Add-Content -Path .owflow/hook-events.log -Value $line
```

> **Strict digest - important**: `.owflow/hooks/` may contain **only** hook scripts plus the optional `hooks.json` retry configuration (exact name, case-sensitive), and each hook name may appear in **exactly one** format (`.sh` or `.ps1` - never two files with the same stem). Any other entry - a directory, a `.md` readme, a dotfile, another JSON file - is a validation error: user hooks are bypassed until you fix or remove the file, while the built-in destructive-command guard remains active. Keep notes and fixtures elsewhere.

Hooks are digested once at startup: **restart OpenCode to reload** after adding, editing, or removing a script or the `hooks.json` configuration (there is no watcher). Registration is fail-fast - a broken gate hook blocks the operation when it fires, it is never silently skipped; a `failed` gate ends the current session, except the two tool events whose failures escalate through the configurable soft-retry budget first (see [Tool Hook Failure Escalation](#tool-hook-failure-escalation)). To start with user hooks disabled, set `OWFLOW_HOOKS_DISABLED=1`; the two built-in hooks (destructive-command guard and post-compaction reminder) remain active. To cap how long any single hook subprocess may run before being killed and treated as `failed`, set `OWFLOW_HOOK_TIMEOUT_MS=<milliseconds>` (default: `120000`; `0` disables the cap); a timed-out tool hook is soft-retried within its budget, other gates abort. In-flight hook subprocesses are also terminated automatically when the plugin disposes. To roll back to the previous release at any time, pin `"plugin": ["owflow@0.6.1"]` in `opencode.json` and restart OpenCode.

**Trust model**: scripts are the host project's own code, executed with the user's full privileges, with inherited environment, no name/path validation, a default 120 s timeout (tunable or disabled via `OWFLOW_HOOK_TIMEOUT_MS`), and no output cap on the hook process itself — the git-hooks/husky convention; the bypass and timeout switches are the operator controls. Runtime logs (below) are a bounded local diagnostic record, not a tamper-evident audit trail, and never include the dispatch envelope, prompt text, or tool arguments.

**Visibility surfaces** (the loaded hook set is "effective after next restart"; TUI runtime colors are live):

- Startup: the `[owflow]` banner logs every registered hook (`path -> event interpreter - status`), invalid entries, and the bypass state
- TUI: an always-on **Active hooks** panel in the right-hand sidebar lists every loaded hook by name - no command, session, message, or model turn required. Each row uses a colored status orb (like the MCP status in OpenCode): grey before the hook has fired, yellow while a hook is running, green after a successful fire, and red after a failed, blocked, or unavailable-interpreter run; a settled outcome stays until that hook fires again. Every hook reports `In progress` while its code runs. Only a silent successful catch-all `event` run clears that pending state without recording an outcome, returning the row to its previous state (or `Idle`), so the high-frequency `event` hook does not leave a terminal trace; event-named hooks (`session-idle`, ...) and the one-shot `config`/`dispose` hooks record silent successes too. A fresh session starts with every row `Idle` and lights up on a real fire, while resuming an existing session loads the recorded state of the hook logs for that session. The current state follows the hook name in muted grey as `Idle`, `In progress`, `Success`, `Error`, or `Disabled`. Each hook renders as two rows: the name/status line is unclickable, and a second line carries `Show logs` and `Disable`/`Enable` link buttons (no background fill, active-accent text). `Show logs` opens the detail popup; `Disable` makes the dispatcher skip that hook on every subsequent dispatch (the button writes a sibling disable file that is re-read before each dispatch, so the change is live without a restart), and the row settles to a hollow orb with the muted `Disabled` label - which persists across re-renders and poll ticks while the disable entry exists - until `Enable` restores the previous status label. The dispatcher writes a single overwritten JSON snapshot to OpenCode's tmp directory (`owflow-hooks-<workspace-hash>.json` inside `os.tmpdir()/opencode/`) - one file per workspace, no per-run files, last writer wins. The file is a diagnostic bridge for the TUI. Set `OWFLOW_HOOKS_STATUS_FILE` only to override the path for tests or manual debugging.
- TUI runtime logs: clicking a hook row opens a centered **run-detail popup** for that hook's latest settled run in the current session - status, duration, reason, exit code or signal, session, and total runs in the session (4,000-character budget; captured streams are omitted here). Its **View logs** button opens a second popup with the captured output across runs in the session: `--- stderr ---` first, then `--- stdout ---`. Session hook logs are not truncated; instead, large outputs are lazy-loaded in chunks as you scroll through the viewport. An empty capture shows `No output captured for this run.`. A successful event-named or `config`/`dispose` run is recorded even when it captured nothing (green `Success` row, `No output captured for this run.` in the logs popup); only a silent successful catch-all `event` run is a no-op. Runs that started before a fresh session's panel opened are ignored (showing an info toast instead of replaying a previous session's record), whereas resuming an existing session loads that session's recorded runs so details and captured logs remain viewable. The popup reads the log file at click time, so it works independently of the live status poll.

**Runtime logs**: each hook fire is considered for an append-only JSONL file in the same tmp directory (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`) - any hook run, or a catch-all `event` run that captured output or non-ok outcome. Only a silent successful catch-all `event` run is a no-op and appends nothing. Consecutive runs with identical event, hook, session, status, outcome, reason, exit code, signal, and captured output are coalesced into the first line, so a persistent failure or an unchanged repeated output cannot flood the file; a changed outcome or capture starts a new line. Hooks get their `stdout`, `stderr`, exit code, and signal captured automatically, and all stdout text is stored as the `stdout` field. Captured hook output is never forwarded to OpenCode's process output - the log file and the TUI popup are its only surfaces. Session hook logs are stored in full without truncation and lazy-loaded by scrolling in the TUI; non-session runs remain capped at 16 KB per stream. The file is capped at 4 MB with a single `.1` rotation. Set `OWFLOW_HOOK_LOGS_FILE` only to override the path for tests or manual debugging. Logs may contain sensitive hook output - owflow performs no redaction - so treat the file like any other local diagnostic artifact. Older records that still carry `runnerClass` or `errorStack` remain readable.

The TUI scan and startup banner are **digest-only** - they validate names, extensions, and event derivations. Discovery is structural for every script, so the TUI and startup banner report the same would-load set; no script is imported or executed.

PowerShell (`.ps1`) is verified against the same subprocess contract as `.sh` (fail-closed exit code mapping). The startup banner remains the unconditional visibility fallback outside the TUI.

## Environment Variables

You can configure owflow and its hook runtime behavior using the following environment variables:

| Variable | Values / Type | Default | Description |
| -------- | ------------- | ------- | ----------- |
| `OWFLOW_HOOKS_DISABLED` | `1` or unset | unset | **Bypass user hooks.** When set to `1`, disables loading, validating, and executing user hooks from `.owflow/hooks/`. Built-in hooks (destructive-command guard and post-compaction reminder) remain active. Disables active hooks status polling and log popups in the TUI, and renders the per-hook disable buttons inert. Useful as an emergency bypass if a hook script is broken or fails strict validation. |
| `OWFLOW_HOOK_TIMEOUT_MS` | Positive integer (ms) or `0` | `120000` (120 s) | **Per-hook execution timeout.** Maximum wall-clock time in milliseconds that a single user hook subprocess (`.sh` or `.ps1`) may run before being terminated and treated as failed (`0` disables the cap). A timed-out tool hook (`tool.execute.before`/`tool.execute.after`) is soft-retried within its configured attempt budget; any other gate hook timeout aborts the active session. |
| `OWFLOW_HOOKS_STATE_DIR` | Directory path | `os.tmpdir()/opencode-<uid>/` | **Session failure-state directory override.** Overrides the directory holding the per-session escalation-counter files (`owflow-hook-state-<hash>-<sanitized-sessionID>.json`, written atomically with `0o600` on every counter change, hydrated lazily, best-effort). Intended for tests and manual debugging. |
| `OWFLOW_HOOKS_STATUS_FILE` | File path | `os.tmpdir()/opencode-<uid>/owflow-hooks-<hash>.json` | **Hook status snapshot path override.** Overrides the location of the single-snapshot JSON file used by the dispatcher to communicate live hook states (`Idle`, `In progress`, `Success`, `Error`, `Disabled`) to the TUI Active hooks sidebar panel. Intended for tests and manual debugging. The dispatcher and the TUI run in separate processes, so the override must be set in both environments to relocate both legs. |
| `OWFLOW_HOOKS_DISABLE_FILE` | File path | `os.tmpdir()/opencode-<uid>/owflow-hooks-disabled-<hash>.json` | **Disable-file path override.** Overrides the location of the JSON file the TUI writes when you press a hook's `Disable`/`Enable` button; the dispatcher re-reads it before every dispatch, and a missing or corrupt file simply means nothing is disabled. Intended for tests and manual debugging. The dispatcher and the TUI run in separate processes, so the override must be set in both environments to relocate both legs. |
| `OWFLOW_HOOK_LOGS_FILE` | File path | `os.tmpdir()/opencode-<uid>/owflow-hook-logs-<hash>-<hook-name>.jsonl` | **Hook runtime log file path override.** Overrides the append-only JSONL log file where hook run records (exit code, signal, duration, captured `stdout`/`stderr`) are saved and read by the TUI log viewer popup. Intended for tests and manual debugging. |

> **Subprocess Environment**: User hook scripts run with inherited environment variables from OpenCode, meaning standard system variables (such as `PATH`, `TMPDIR`, and any credentials or project variables like `GH_TOKEN`) are available within your scripts.

## Beta Channel

Want to try experimental features before they hit stable? Install from the beta channel:

TBD

## Best Practices

**Don't use plan mode when starting a workflow.** Planning is a built-in part of every workflow — the orchestrator creates specs, plans, and other files as it goes. OpenCode's plan mode restricts file creation, which conflicts with this. Let the workflow handle planning on its own.

**Start workflows in a fresh session.** This is especially useful when chaining workflows (e.g., research → development). Research artifacts already contain all the context needed, so a clean session avoids noise from prior conversation.

**Chain workflows by passing a task folder.** If you've completed a research workflow and want to build on those results, pass the task folder directly — by path, or just by its directory identifier if the name is unique:

```bash
/owflow:development .owflow/tasks/research/2026-01-12-oauth-research
```

You can also append additional instructions to narrow scope or guide the workflow:

```bash
/owflow:development .owflow/tasks/research/2026-01-12-oauth-research Implement only phase 1
```

**Fork a research task to diverge from it.** If you want to re-run part of a completed research with different choices while keeping the original intact, fork it. Passing the task path is enough — the skill reads that research, then asks what the fork should explore, where it should diverge, and what to call it, with suggestions drawn from the research itself:

```bash
/owflow:research-fork .owflow/tasks/research/2026-01-12-oauth-research
```

Answer the three questions (or supply the answers up front — each one then gets skipped):

```bash
/owflow:research-fork .owflow/tasks/research/2026-01-12-oauth-research "compare scoping alternatives" \
  --from=synthesis-complete --name="compare-scoping-alternatives"
```

The copy is verbatim (all artifacts, including those from after the fork point) and only the fork's `completed_phases` is trimmed at the fork point, so the fork resumes at the step after it. The source task is never modified.

## Known Issues

**Orchestrator may stall after long phases.** After context compaction (which typically happens after lengthy phases like implementation), the main agent may stop progressing automatically. If you notice it's idle, just type something like "continue" or "proceed" — it will pick up where it left off. You can also re-invoke the workflow in resume mode to reload the orchestrator state:

```bash
/owflow:development .owflow/tasks/development/2026-03-24-my-feature
```

## Learn More

- [Workflow Details](docs/workflows.md) - phases, examples, and task structure for each workflow type
- [Full Command Reference](docs/commands.md) - all workflow, review, utility, and quick commands
