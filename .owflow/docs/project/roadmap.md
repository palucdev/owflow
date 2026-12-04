# Development Roadmap

## Current State

- **Version**: 0.7.2 (pre-1.0)
- **Key Features**:
  - 4 workflow types (development, research, performance, migration); 51 skills (46 user-invocable, 5 internal); 23 subagents; 52 commands (6 maintained, 46 synthesized from skill frontmatter)
  - 2 custom tools (`verify_template`, `fork_task`); destructive-command guard
  - user hooks wrapper — `.owflow/hooks/` `.sh`/`.ps1` subprocess scripts digested and dispatched guard-first, always-on TUI Active hooks sidebar panel
  - task state machine with resume semantics; `.owflow/docs/` standards management
- **Recent Updates**:
  - 0.7.2 — full-codebase refactor under strict ESLint enforcement (28 → 41 modules): hooks dispatch decomposed into `src/hooks/wrapper/` + `src/hooks/runtime/`, log readers split to `hooks-log-reader.ts`, TUI rendering split into `src/tui/`, tool files renamed kebab-case (registered names unchanged), injectable environment config, two-pass type-check gate
  - 0.7.1 — strict ESLint enforcement (flat config, 5 presets; size/complexity caps; `process.env` banned in favour of DI; `noInlineConfig`); dogfooded `.owflow/hooks/` lint-guard scripts
  - 0.7.0 — `.owflow/hooks/` user hooks wrapper (`.sh`/`.ps1` subprocess scripts dispatched guard-first; always-on TUI Active hooks sidebar with live runtime status and run-detail/logs popups)
  - 0.6.1 — file-first `diagrams-mermaid` theming
  - 0.6.0 — performance orchestrator split into 6 `performance-*` subskills (9 descriptive slugs; dispatcher trimmed 437 → 267 lines)
  - 0.5.0 — migration split into 8 subskills; project docs under `.owflow/docs/`
  - 0.4.3 — 30 static command wrappers replaced with runtime synthesis from skill frontmatter
  - 0.4.2 — research split; all four workflows now share the dispatcher + subskill + `goal-*` architecture

## Planned Enhancements (Next 3-6 Months)

### High Priority

- [ ] **OpenCode v2 support** — port the plugin to the V2 plugin API while keeping the V1 entrypoint working for `^1.18.x`; verify hooks, both custom tools, and registration end-to-end on V2. The user hooks wrapper (0.7.0) already ships its execution core behind an internal platform-agnostic seam; the staged port targets `@opencode/plugin` 2.0.x (not the `1.18.x` preview), in the order entrypoint/registration → hook subset → transforms → unsupported declarations, gated on pinning 2.0.x and resolving the research's pending unknowns
- [ ] **Deterministic entry-gate checks** — implement the state-query script + lifecycle hook noted as the future direction in the orchestrator framework docs; today entry-gate prerequisite checks are agent-executed prose and can be skipped or misread
- [ ] **New workflow capabilities** — continue growing the feature set per project goal: extend quick lanes, deepen subskill composition, and add richer standards automation

### Medium Priority

- [ ] **CI pipeline** — planned CI pipelines for github/codeberg, with focus on linting and testing.

### Technical Debt

- [x] **Agent frontmatter consistency** — all 23 agents omit the `model` field to inherit the session model consistently (aligned with `src/agents/project-analyzer.md`)

## Future Considerations

- **Feature Ideas**: additional workflow types, richer fork/merge utilities for research trees, generated docs counts to prevent prose drift, ADR records for major design choices (markdown-defined workflows, runtime command synthesis, skill-vs-agent delegation)
- **Scalability**: the skills corpus is now ~13.3K lines of markdown (up from ~11.4K); consider index/lazy-loading patterns in the orchestrator framework as the surface grows
