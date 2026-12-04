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
| - payload-builder.ts (stdin JSON)     |   | - buildActiveHooksView()              |
| - hook-run-executor.ts (run driver)   |   | - statusLabelFor() / colorForStatus() |
| - event-run-serializer.ts (serialize) |   | - formatHookRunSummary/LogsMessage()  |
| - run-operations.ts (run state)       |   |                                       |
| - process-executor.ts (spawn & flags) |   |                                       |
| - stream-reader.ts (4 MB cap)         |   |                                       |
| - status-recorder.ts (atomic/debounce)|   |                                       |
| - circuit-breaker.ts (loop guard)     |   |                                       |
| - failure-policy.ts (abort cooldown)  |   |                                       |
| - hook-failure-tracker.ts (dedup)     |   |                                       |
+-------------------+-------------------+   +--------+--------------------+---------+
                    |                                |                    |
          writes / appends                           |                    |
                    |                                v                    v
                    v                     +--------------------+ +--------------------+
+---------------------------------------+ | hooks-sidebar.ts   | | hooks-dialogs.ts   |
|         SHARED LOG BRIDGE             | |--------------------| |--------------------|
|         (/tmp/opencode/)              | | - materialize-     | | - openHookLog-     |
|---------------------------------------| |   Sidebar()        | |   Popup()          |
| - owflow-hooks-*.json   (snapshot)    | | - Renders status   | | - Detail modal     |
| - owflow-hook-logs-*-[hook].jsonl     | |   orbs & labels    | | - Logs scrollbox   |
| - owflow-hooks-latest-*.jsonl (link)  | +---------+----------+ +---------+----------+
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

Note:

- `hooks-diagnostics.ts` (`renderSnapshot`, `interpreterLabel`) — console reporting for plugin startup banners (`src/index.ts`), not direct TUI rendering
- `src/hooks/wrapper/` — run orchestration:
  - `payload-builder.ts` — builds the stdin payload
  - `hook-run-executor.ts` + `run-operations.ts` — drive each hook run
  - `event-run-serializer.ts` — serializes one in-flight run per event
- `src/hooks/runtime/` — isolated subsystems:
  - `process-executor.ts` + `stream-reader.ts` — process spawning and stream capture
  - `status-recorder.ts` — atomic status/log persistence
  - `circuit-breaker.ts` + `hook-failure-tracker.ts` — failure suppression
  - `failure-policy.ts` — abort policy enforcement
- `src/tui/` — sidebar and dialog rendering:
  - `hooks-sidebar.ts` + `hooks-sidebar-row.ts` — sidebar rows
  - `hooks-dialogs.ts` + `hooks-dialogs-bodies.ts` / `hooks-dialogs-records.ts` — popups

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
