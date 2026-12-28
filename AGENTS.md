# AI SDLC Plugin

This plugin provides AI-powered Software Development Lifecycle (SDLC) capabilities for OpenCode projects.

## Platform: OpenCode

This is the OpenCode plugin. Key platform conventions:

- **Project instructions file**: `AGENTS.md` (this file).
- **Skill invocation rule**: When a skill command is invoked (e.g., `/owflow:development`, `/owflow:flow-init`), you MUST
  invoke it via the `skill` tool as your FIRST action. No exceptions. Do not
  analyze the task first, do not decide it's "straightforward", do not substitute
  your own approach. The user chose this workflow intentionally.
- **User questions**: Use OpenCode's native `question` tool for interactive prompts.
- **Subagents**: Use the `task` tool to invoke subagents.
- **Compaction**: After context compaction, re-read `orchestrator-state.yml` in
  the active task directory to verify `completed_phases` and determine the next
  phase. Use the `question` tool at Phase Gates.
- **MCP**: The Playwright MCP server is expected from the host project (used by
  the `e2e-test-verifier` and `user-docs-generator` agents).

## Critical Principle: User-Confirmed Rollback

**NEVER automatically rollback or revert code changes without user confirmation.**

All workflows in this plugin follow this pattern when failures occur:

1. **STOP** - Don't attempt automatic fixes for critical failures
2. **ANALYZE** - Examine the root cause (config issue? test setup? actual logic error?)
3. **CHECK FOR EASY FIXES** - Often failures are simple config/setup issues
4. **ASK USER** - Use `question` with options:
   - "Try suggested fix" (if easy fix identified)
   - "Rollback changes" (user confirms rollback)
   - "Let me investigate" (pause for manual investigation)
5. **EXECUTE** - Only perform rollback if user explicitly confirms

**Rationale**: Automatic rollback discards potentially valid work, hides root causes, and frustrates users. Many failures are simple configuration issues with easy 1-line fixes.

## Key Workflow Principles

1. **Documentation First**: Always check @.owflow/docs/INDEX.md before and during work
2. **Specification Before Implementation**: A spec.md approved by the user must exist in the task directory before the implementation-planner subagent is invoked
3. **Planning Before Execution**: Break implementation into manageable steps
4. **Test-Driven Approach**: Write tests first, implement, then verify
5. **Continuous Standards Discovery**: Re-check `.owflow/docs/standards/` at spec phase, at each task-group start, and before the final verification report
6. **Incremental Verification**: Run only new tests after each group, not entire suite
7. **Comprehensive Verification Before Commit**: Run full test suite and create verification report before code review
8. **Task Directory Artifact Anchoring**: ALL workflow artifacts (reports, documentation, screenshots) MUST be saved under the task directory (`.owflow/tasks/[type]/[task-name]/`). NEVER save task artifacts to project directories like `docs/`, `src/`, or project root.

**For detailed workflow documentation, see**: individual skill `SKILL.md` files

## Hooks

The plugin registers OpenCode lifecycle hooks from its entry point (`src/index.ts`), implemented in `src/hooks/internal/` and shipped in `dist/hooks/internal/`:

- `src/hooks/internal/before-tool.ts` — `tool.execute.before`
- `src/hooks/internal/session-compaction.ts` — `experimental.session.compacting`

### Destructive Command Protection (`tool.execute.before`)

Blocks destructive bash commands (`git stash`, `git reset --hard`, `git checkout .`, `git clean`, `git push --force`, `rm -rf`) for non-whitelisted agents, with a fixed 3-attempt escalation: attempts 1–2 throw `Blocked: destructive command not permitted for agent "<X>" (attempt N/3). Hint: ...` (tool call rejected, session alive); attempt 3 aborts the session via `client.session.abort` with a `CRITICAL:` halt message and `Hint: Ask the user for manual intervention.`

**Whitelisted agents** (bypass protection): `task-group-implementer`, `test-suite-runner`, `e2e-test-verifier`, `user-docs-generator`, `docs-operator`

All other agents — including the main agent — are checked against destructive patterns. The guard counts on a dedicated in-memory tracker: its budget is fixed at 3 attempts, **not** reset by a `chat.message` turn and **not** configurable via `hooks.json`; only a safe (non-destructive) bash command resets it. Non-bash tools never interact with the counter.

### Post-Compaction State Reminder (`experimental.session.compacting`)

Fires after context compaction. Injects a reminder to re-read `orchestrator-state.yml` and use `question` at phase gates. This event is internal-only — the 5 experimental events (`experimental.*`) are excluded from user hooks, so `experimental-*.sh`/`.ps1` scripts fail startup validation.

### User Hooks Wrapper (`.owflow/hooks/`)

Host-project hook scripts are digested at plugin initialization (strict and fail-fast: the directory may contain only hook scripts plus the optional `hooks.json` retry configuration, and each hook name in exactly one format) and dispatched through owflow's handlers, guard-first.

- `src/hooks/hooks-registry.ts` — discovery and validation
- `src/hooks/hooks-config.ts` — `hooks.json` retry-configuration loader and validation
- `src/hooks/hooks-diagnostics.ts` — reporting
- `src/hooks/hooks-persistence.ts` — status/log persistence
- `src/hooks/hooks-log-reader.ts` — runtime log readers
- `src/hooks/hooks-wrapper.ts` — subprocess execution and lifecycle dispatch, decomposed into:
  - `src/hooks/wrapper/` — run orchestration (`payload-builder.ts`, `hook-run-executor.ts`, `run-outcome.ts`, `tool-failure-escalation.ts`, `tool-output-bridge.ts`, `event-run-serializer.ts`, `run-operations.ts`)
  - `src/hooks/runtime/` — focused subsystems (`circuit-breaker.ts`, `critical-signal.ts`, `disable-document.ts`, `disable-tracker.ts`, `process-executor.ts`, `status-recorder.ts`, `failure-policy.ts`, `hook-failure-tracker.ts`, `session-failure-state.ts`, `stream-reader.ts`, and the mutation protocol under `runtime/mutation/` — `mutation-envelope.ts`, `mutation-notice.ts`, `mutation-field-checks.ts`, `mutation-appliers.ts`)
- `src/tui.ts` (TUI) — delegates the interactive surface to `src/tui/` modules (`hooks-polling.ts`, `hooks-sidebar.ts`, `hooks-dialogs.ts`, and their support modules)

- Scripts are named `kebab-event.ext` (`tool-execute-before.sh` → `tool.execute.before`) and run as subprocesses; supported extensions are `.sh` (via `bash`) and `.ps1` (via `pwsh`/`powershell.exe` with `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File`).
- A stem may also name a v1 host event (`session-idle.sh` → `session.idle`). These fire only for their matching `event.type` via the single `event` hook, and accept the pinned `HOST_EVENT_NAMES` set (32 events); v2-only `session.next.*` names are rejected. User-hook names: 43 total (11 stable lifecycle + 32 host); excluded names: 10 (5 reserved plugin surfaces + the 5 experimental events).
- Git-hooks contract: scripts receive `{ event, session?, owflow?, context }` as JSON on `stdin` (`context` merges the hook's input and output with host class instances stripped to identity keys). Exit `0` succeeds (`stdout`/`stderr` captured as logs); a non-zero exit (or timeout) fails closed for every hook except the two tool events, which escalate through a configurable soft-retry budget first. Missing interpreters and spawn failures always fail closed (`Blocked: <stderr || stdout || exit reason>. Hint: ...`) and end the active session for lifecycle gate hooks (with per-session abort cooldown), while reactive host events (e.g. `session.idle`) and the catch-all `event` hook record the failure without re-aborting an already-idle session, drop duplicate triggers while in-flight, and trip a 30s circuit breaker after 4 rapid consecutive failures (`<= 500ms` gap).
- Configurable soft-retry escalation (`tool-failure-escalation.ts`, `run-outcome.ts`): `tool.execute.before`/`tool.execute.after` failures are counted per `(event, script, sessionID)`; soft attempts deliver hints instead of aborting — pre-tool blocks throw `Blocked: <reason> (attempt N/M). Hint: <hint>` (session alive), post-tool failures append `[Post-Tool Check Failed (attempt N/M)]` to the tool output — and a hard abort (`client.session.abort` + `Blocked: CRITICAL: ... Halting conversation.`) fires only when the budget is exhausted (default `maxAttempts = 3`) or a `CRITICAL:` marker appears in stdout, stderr, or the JSON `reason` (case-exact; inside a mutation `hint` it is ordinary text). A clean run re-arms the budget.
- Reset on user instruction: every `chat.message` turn clears the session's tool-hook escalation counters and last hints (before the no-hooks early-return, so it fires even with no `chat-message` script); the destructive guard's counter is exempt (safe-command reset only).
- Post-tool hint bridge (`tool-output-bridge.ts`): a successful `tool.execute.after` hook's plain-text stdout is appended to the tool output as `[Post-Tool Hint]:\n<stdout>` — feedback reaches agent context without interrupting the turn; a mutation notice suppresses the plain hint.
- Mutation protocol (`$owflow: 1`, `runtime/mutation/`): the 8 stable mutable events (`chat.message`, `chat.params`, `chat.headers`, `command.execute.before`, `tool.definition`, `tool.execute.before`, `tool.execute.after`, `shell.env`) print `{ "$owflow": 1, "mutate": {...}, "hint": "..." }` on stdout to patch their output in place (strict per-event field validation); every applied mutation is tagged `[<hook-name>]: Hint: <text>`; envelopes are accepted on success and soft failures, ignored on hard failures; protocol errors become hook failures under the same soft-retry policy (`invalid mutation payload: <detail>`).
- Plugin-owned session failure state (`session-failure-state.ts`, D1/D4): escalation counters + last hints persist per session in `os.tmpdir()/opencode-<uid>/owflow-hook-state-<workspace-hash>-<sanitized-sessionID>.json` — created lazily, written atomically (`0o600`) on every mutation, hydrated on first touch (survives a plugin restart mid-session), deleted when counters drain, on the `chat.message` reset, or on a host `session.deleted` event (best-effort `clearSession` in the catch-all `event` handler via the `sessionDeletedSessionID` extractor — crash-logged as `session_deleted_cleanup`, never blocks the dispatch); fs errors degrade to in-memory counting and never fail a hook run. Scripts stay stateless: the per-entry stdin payload carries `owflow: { attempt, maxAttempts, lastHint? }` for the two tool events.
- Retry configuration (`.owflow/hooks/hooks.json`, `hooks-config.ts`): `{"retries": {"tool.execute.after": N}}` per tool event — `N` soft retries, hard fail on attempt N+1 (`maxAttempts = N + 1`); default `2` (3 total attempts); `0` = first failure is hard; keys limited to the two tool events; invalid file → digest failure (fail-fast, standard recovery hint); the destructive guard is excluded.
- Persistence & Logging: flat per-hook JSONL log files (`owflow-hook-logs-<workspace-hash>-<hook-name>.jsonl`, 4 MB rotation) with workspace-scoped symlink (`owflow-hooks-latest-<workspace-hash>.jsonl`) pointing to the latest active log; bounded 256 KB tail-slice reader with mtime/size cache; `runId:status` bounded deduplication set (1,000 entries) preserving complete session run history; and atomic temp-file status snapshots with 50ms trailing debounce on transient `PENDING` states and immediate flush on terminal states.
- Visibility: startup `[owflow]` banner snapshot and the always-on TUI **Active hooks** right-sidebar panel — live status orbs plus per-hook `Show logs` and `Disable`/`Enable` link buttons (session-scoped disable, symmetric re-enable, Disabled presentation persists across re-renders while the entry exists; buttons render but are inert under `OWFLOW_HOOKS_DISABLED=1`) — both "effective after next restart". Hooks load once, so restart OpenCode to reload.
- `OWFLOW_HOOKS_DISABLED=1` bypasses user hooks (built-ins stay active). Baseline trust: scripts are host-project code run with the user's full privileges — inherited environment, no name/path validation, timeout via `OWFLOW_HOOK_TIMEOUT_MS` (default 120 s, `0` disables); the bypass switch is the operator control.
- Full operator reference: @.owflow/docs/project/user-hooks.md

## Workflow Types Supported

This plugin supports 4 workflow types that route to specialized orchestrators:

| Workflow Type   | Purpose                               | Orchestrator | Classification Keywords                                    |
| --------------- | ------------------------------------- | ------------ | ---------------------------------------------------------- |
| **Development** | Bug fixes, enhancements, new features | development  | "fix", "bug", "add", "new", "improve", "enhance", "create" |
| **Performance** | Optimize speed/efficiency             | performance  | "slow", "optimize", "speed up", "faster"                   |
| **Migration**   | Move tech/patterns                    | migration    | "migrate", "move from X to Y", "upgrade"                   |
| **Research**    | Investigate and document findings     | research     | "research", "investigate", "explore options"               |

## Documentation & Task Organization

### Project Documentation Structure

The plugin splits reference documentation (`.owflow/docs/`, stable) from development tasks (`.owflow/tasks/`, organized by workflow type: `development/`, `performance/`, `migrations/`, `research/`, plus quick-\* dirs). See @.owflow/docs/INDEX.md for the full layout, and `.owflow/tasks/` for the actual structure.

**Core Principle**:

- Reference documentation in `.owflow/docs/` is the source of truth for understanding the project
- Full layout: @.owflow/docs/INDEX.md
- Project context: @.owflow/docs/project/vision.md (purpose, goals), @.owflow/docs/project/roadmap.md (planned work, technical debt), @.owflow/docs/project/tech-stack.md (stack, build flow), @.owflow/docs/project/architecture.md (plugin lifecycle, workflow engine)
- Development tasks live separately in `.owflow/tasks/` for better organization and scalability

### Base Task Structure

Each development task follows a common structure: `orchestrator-state.yml` (state/metadata) at the root, plus `analysis/` (requirements, research-context, visuals), `implementation/` (spec.md, implementation-plan.md, work-log.md), `verification/` (spec-audit.md, conditional), and `documentation/` (user-facing, if applicable). Quick lanes (`dev-spec --quick`, `dev-plan --quick`, `dev-implement --quick`, `dev-bugfix`) bootstrap a standard development task (full `orchestrator-state.yml`) and stop after their phase — continuable with any dev-* subskill; `dev-bugfix` is the bug-shaped quick lane (a bug description starts a fresh task, a task path fixes a newly emerging problem on an existing dev task). Task types can add specialized subdirectories as needed (e.g., `analysis/bug-analysis/`, `implementation/metrics/`).

**Note**: The `implementation/implementation-plan.md` file contains implementation steps (the detailed breakdown of actions), created by the implementation-planner subagent after the specification is approved.

### Naming Conventions

**Workflow Type Directories:**

- Use workflow names: `development/`, `performance/`, `migrations/`, `research/`

**Task Directories:**

- Format: `YYYY-MM-DD-task-name`
- Example: `2025-10-23-user-authentication`
- Example: `2025-10-23-fix-login-timeout`
- Date prefix enables chronological sorting
- Concise but descriptive name (3-5 words)

### Integration

- **Task Discovery**: Browse `.owflow/tasks/` to find development tasks by workflow type
- **Standards Compliance**: Follow standards from `.owflow/docs/standards/` during implementation
- **Task Tracking**: Task status, priority, tags, and time tracking are in the `task:` section of `orchestrator-state.yml`
- **Activity Logging**: Record work in `implementation/work-log.md` for transparency

## Plugin Documentation Principles

These principles guide how we document skills, commands, orchestrators, and agents in this plugin to avoid verbosity and duplication while trusting Agent to reason effectively.

### Philosophy

**Trust Agent to reason.** Provide principles and patterns, not prescriptive implementations. Agent can discover technical details from skill.md files when needed—AGENTS.md and commands should guide thinking, not dictate exact steps.

### Core Principles

1. **No Verbose Pseudocode** - Show conceptual patterns and decision frameworks, not complete implementations
2. **No Prescriptive Templates** - Guide thinking with principles, don't dictate exact prompts or scripts
3. **Avoid Duplication** - If technical details exist in skill.md, reference them in AGENTS.md/commands
4. **Commands as Thin Wrappers** - User-facing guidance in commands, technical orchestration logic in skills
5. **Single Source of Truth** - Orchestration logic lives in skill.md, not scattered across multiple files
6. **Principle Over Process** - Explain WHY and WHEN, trust Agent to figure out HOW

### Content Guidelines

Target lengths for different documentation types:

| Documentation Type                                    | Target Length                        | Focus                                                                                 |
| ----------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------- |
| Skill descriptions (in AGENTS.md)                     | 5-15 lines                           | Purpose, key capabilities, philosophy                                                 |
| Command descriptions (in AGENTS.md)                   | 3-8 lines                            | What it does, when to use                                                             |
| Orchestrator sections (in AGENTS.md)                  | 20-30 lines                          | Overview, key features, reference skill                                               |
| Reference files (in skills/)                          | <1,000 lines                         | Conceptual patterns, not implementations                                              |
| Agent files (in agents/)                              | 300-450 lines                        | Core mission, decision frameworks, workflow principles                                |
| Individual standards (### sections in standard files) | 1-10 lines (excluding code snippets) | ### heading + description + optional code example. Multiple standards per topic file. |

### When Adding New Content

Ask these questions before documenting:

1. **"Does this duplicate skill.md content?"** → Reference instead of duplicating
2. **"Am I providing exact implementation?"** → Simplify to principles
3. **"Would Agent need this spelled out?"** → Probably not, trust reasoning ability
4. **"Is this a manual or guidance?"** → Should be guidance, not manual

## Reference Documentation Guidelines

Reference files (`references/*.md`) in skills provide conceptual patterns and decision frameworks. They guide implementation rather than provide complete code.

### Purpose of References

References should answer:

- **WHAT** patterns to use (strategies, approaches)
- **WHEN** to apply them (decision criteria)
- **WHY** certain approaches work (rationale)
- **HOW** (conceptually) to structure solutions (high-level)

References should NOT contain:

- Complete function implementations
- Production-ready code (>10 lines)
- Extensive pseudocode implementations
- Framework-specific boilerplate

### Size Guidelines

| Reference Type               | Target Size   | Max Size    | Token Budget |
| ---------------------------- | ------------- | ----------- | ------------ |
| Orchestrator phase reference | 600-800 lines | 1,000 lines | ~8K tokens   |
| Algorithm pattern reference  | 400-600 lines | 800 lines   | ~6K tokens   |
| Strategy/decision reference  | 300-500 lines | 600 lines   | ~4K tokens   |

**Total per skill**: Aim for <3,000 lines across all references (~24K tokens)

### When to Use Code Examples

Acceptable scenarios for code examples (keep <10 lines):

- **Test patterns**: Show expected test structure
- **Configuration examples**: YAML/JSON structure samples
- **API usage**: Brief integration examples
- **Decision pseudocode**: If-then logic (5-10 lines max)

### Review Checklist

Before finalizing reference documentation:

✓ Does this explain WHAT/WHEN/WHY rather than implement HOW?
✓ Are code examples <10 lines and conceptual?
✓ Is total file size under target guidelines?
✓ Could an experienced developer implement from this guide?
✓ Is it tool/framework agnostic where possible?
✓ Does it focus on patterns over implementation?

## Orchestrator Creation Guidelines

When creating or auditing orchestrators, follow the patterns established in existing orchestrators and consult the framework reference files.

**See**: `skills/orchestrator-framework/references/orchestrator-creation-checklist.md` for the complete creation checklist and anti-patterns.
**See**: `skills/orchestrator-framework/references/orchestrator-patterns.md` for execution rules, schemas, and patterns.

## Available Skills

Skills live in `src/skills/<name>/SKILL.md` — read the frontmatter `description` there for the canonical list and purpose of every skill (workflow orchestrators, setup/standards, quick commands, content & visualization). Never rest skill purposes here; they change independently of this file. Non-obvious operational facts:

- `docs-manager`, `codebase-analyzer`, `implementation-plan-executor`, `implementation-verifier`, and `orchestrator-framework` carry `user-invocable: false` — they are internal engines or shared frameworks, not user-facing commands.
- Every orchestrator reads `skills/orchestrator-framework/references/orchestrator-patterns.md` (delegation rules, state schema, context passing) at initialization; the authoring checklist is `orchestrator-creation-checklist.md`.
- Skill `name:` frontmatter fields intentionally use the `owflow:` prefix (e.g. `name: owflow:dev-analyze`): OpenCode never auto-namespaces plugin skills, so the prefix is what makes skills appear as `owflow:<name>` in the Skill tool. OpenCode does not enforce Agent Skills name validation, so do NOT "fix" these names to match their folder names — VS Code's SKILL.md validation errors about the prefix (lowercase/hyphens/folder-match) are expected noise, not a defect.

## Available Commands

Slash commands are thin wrappers over skills; full usage lives in `commands/` and `skills/*/SKILL.md`. All slash commands are namespaced `owflow:<name>` (frontmatter `name: owflow:<name>` in `src/skills/*/SKILL.md` and in the maintained `src/commands/*.md`; skill `name:` fields are also `owflow:`-prefixed — Skill-tool invocations use prefixed skill names). Auto-generated OpenCode commands are built from `user-invocable: true` skill frontmatter; the `work` and `reviews-*` commands are maintained in `src/commands/*.md` — edit the source file, not this list.

Commands by workflow (outer) and its steps (inner):

- **Development** — `/owflow:goal-development` runs every step in one session; `/owflow:development` hands off one step per invocation.
  - Steps: `/owflow:dev-analyze`, `/owflow:dev-tdd-red`, `/owflow:dev-spec`, `/owflow:dev-plan`, `/owflow:dev-implement`, `/owflow:dev-verify`, `/owflow:dev-finalize`.
  - Quick lanes: `/owflow:dev-bugfix` (bug lane) and the `--quick` variants of `dev-spec`, `dev-plan`, and `dev-implement`.
- **Research** — `/owflow:goal-research` runs every step in one session; `/owflow:research` is the dispatcher.
  - Steps: `/owflow:research-plan`, `/owflow:research-gather`, `/owflow:research-synthesize`, `/owflow:research-finalize`.
  - Optional steps: `/owflow:research-brainstorm`, `/owflow:research-converge`, `/owflow:research-design`.
  - Quick lane `/owflow:research-quick`; fork utility `/owflow:research-fork`.
- **Performance** — `/owflow:goal-performance` runs every step in one session; `/owflow:performance` is the dispatcher.
  - Steps: `/owflow:performance-analyze`, `/owflow:performance-spec`, `/owflow:performance-plan`, `/owflow:performance-implement`, `/owflow:performance-verify`, `/owflow:performance-finalize`.
- **Migration** — `/owflow:goal-migration` runs every step in one session; `/owflow:migration` is the dispatcher.
  - Steps: `/owflow:migration-analyze`, `/owflow:migration-target`, `/owflow:migration-spec`, `/owflow:migration-plan`, `/owflow:migration-implement`, `/owflow:migration-verify`, `/owflow:migration-fix`, `/owflow:migration-finalize`.
- **Setup & standards** — `/owflow:flow-init`, `/owflow:standards-update`, `/owflow:standards-discover`.
- **Review & audit** — `/owflow:reviews-code`, `/owflow:reviews-spec-audit`, `/owflow:reviews-pragmatic`, `/owflow:reviews-production-readiness`, `/owflow:reviews-reality-check`.
- **Routing** — `/owflow:work` (auto-classifies a task and routes it to the matching workflow).
- **Content & visualization** — `/owflow:agents-md-generator`, `/owflow:diagrams-mermaid`, `/owflow:html-renderer`, `/owflow:rule-reviewer`.

Key usage rules:

- All orchestrators support `--from=` (resume point — development, research, performance, and migration use descriptive step slugs); pass a task description to start new or a task path/identifier (directory name under `.owflow/tasks/<type>/`) to resume.
- `/owflow:development "desc" --research=<research-task-path>` (or just the research task path, auto-detected) starts development informed by completed research; research context flows through ALL phases without skipping any, artifacts copied to `analysis/research-context/`.
- Development has two modes sharing one state file: `/owflow:goal-development` runs all dev-* subskills in one session with `question` gates; `/owflow:development` hands off one subskill per invocation. Mix both modes on a single task freely.
- Every dev-* subskill is standalone and can be invoked at any time. Each resolves its task from a full path or an identifier (directory name under `.owflow/tasks/development/`), never auto-picking a task. If the prerequisite phases are not complete (or no argument resolves to a task), it STOPs and prints the ordered prerequisite steps with the exact commands to run each, plus a hint to start fresh via `/owflow:development <description>`.
- Every dev-* subskill ends with an **Exit Gate** (see [Gate Contract](skills/orchestrator-framework/references/gate-contract.md)): results box + results-acceptance question (Accept / Adjust / Discuss / Stop), then — only after Accept — the suggested next command. Subskills never auto-chain.
- Research is split the same way: `/owflow:research` is the dispatcher (assisted mode) and `/owflow:goal-research` the autonomous wrapper — two modes sharing one state file.
- Every research-* subskill is standalone and resolves its task from a full path or an identifier (directory name under `.owflow/tasks/research/`), never auto-picking a task. Missing prerequisites block with the ordered prerequisite steps; the fresh-start hint is `/owflow:research <question>`.
- Every research-* subskill ends with the same **Exit Gate** contract (results box + results-acceptance question, never auto-chain). Quick lane: `/owflow:research-quick "description"` bootstraps a standard research task and fuses brief, plan, gather, and synthesis into one pass.
- Performance is split the same way: `/owflow:performance` is the dispatcher (assisted mode) and `/owflow:goal-performance` the autonomous wrapper — two modes sharing one state file.
- Every performance-* subskill is standalone and resolves its task from a full path or an identifier (directory name under `.owflow/tasks/performance/`), never auto-picking a task. Missing prerequisites block with the ordered prerequisite steps; the fresh-start hint is `/owflow:performance <description>`.
- Every performance-* subskill ends with the same **Exit Gate** contract (results box + results-acceptance question, never auto-chain). Flags: `--from=<slug>`.
- Migration is split the same way: `/owflow:migration` is the dispatcher (assisted mode) and `/owflow:goal-migration` the autonomous wrapper — two modes sharing one state file.
- Every migration-* subskill is standalone and resolves its task from a full path or an identifier (directory name under `.owflow/tasks/migrations/`), never auto-picking a task. Missing prerequisites block with the ordered prerequisite steps; the fresh-start hint is `/owflow:migration <description>`.
- Every migration-* subskill ends with the same **Exit Gate** contract (results box + results-acceptance question, never auto-chain). Flags: `--from=<slug>`, `--type=code|data|architecture|general`, and `--no-web-research` (forwarded to `migration-target`).

## Available Subagents

Subagents are specialized AI agents invoked by skills and orchestrators. All agents are read-only unless specified. Individual `agents/*.md` files are the source of truth — read the relevant agent file before invoking; never rest agent purposes here. Non-obvious operational facts:

- `docs-operator` is a companion-agent special case: docs-manager does NOT spawn subagents (file operations only), so docs-manager operations must run via the `docs-operator` agent. Do not copy this pattern for skills that spawn subagents.

## Progress Tracking with Task System

All orchestrators use `TaskCreate`/`TaskUpdate` for progress visibility (tool mechanics are generic — see the Task tool docs). Project-specific mapping:

- State file (`orchestrator-state.yml`) is source of truth for resume logic; the task system mirrors it for UX
- Markdown checkboxes in `implementation-plan.md` remain the step-level source of truth
- See individual orchestrator `skill.md` files for phase-specific task tables
