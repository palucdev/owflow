# Mutable Hooks Simplification Plan — Consolidating PR #62 Without Behavior Change

Simplify the implementation carried by branch `feature/mutable_hooks` (PR #62 "Mutable hooks",
+5,561/−238, 62 files) toward the leanness of its spec-reference PR #52 "Mutating hooks"
(+1,720/−77, 23 files), in line with **YAGNI**, **SOLID**, and **CLEAR** (Conceptual alignment,
Local reasoning, Explicit intent, Avoid search luck, Reduce the edit surface). All functionality
stays the same — including the four user-directed extensions D1–D4 — and all current lint rules
(`eslint.config.mjs` caps, `scripts/check-test-fs.js`) are followed without relaxation.

---

## 1. User-confirmed decisions

| Decision | Choice |
| --- | --- |
| Feature scope | **Keep all D1–D4 extensions** — plugin-owned persisted session state files (D1), `chat.message` counter reset (D2), `hooks.json` retry config (D3), stateless scripts + `owflow` stdin payload (D4). Simplification targets structure only; behavior is preserved. |
| Test strategy | **Consolidate overlapping layers** — every behavior family keeps exactly one canonical unit layer (virtual fs) plus one integration layer (real fs); drop redundant middle layers and duplicated byte-exact message assertions. |
| Docs scope | **Deduplicate README vs user-hooks.md** — user-hooks.md becomes the canonical contract reference; README sections shrink to summaries + pointers. |
| Delivery | **Follow-up commits on `feature/mutable_hooks`**, one phase = one commit, each leaving the full suite green. This plan file is written first (this document). |

## 2. Why the delta exists (root-cause analysis)

| Driver | Est. contribution | Notes |
| --- | --- | --- |
| Scope: D1–D4 extensions | ~+500 src, ~+1,150 test | `session-failure-state.ts` (+159) + 289 test; `hooks-config.ts` (+89) + 140 test; `chat.message` reset; `owflow` payload injection + `hook-scripts.test` (+291); `session.deleted` cleanup (+226 test) |
| Hard ESLint caps + decomposed architecture | ~+250 src | `max-lines ≤250`, `max-lines-per-function ≤50`, `max-params ≤2`, `complexity ≤10`, `max-statements ≤20`, options-object signatures. PR #52's 263-line `mutation-protocol.ts` exceeds the file cap → 4 modules (297 lines incl. boilerplate); inline dispatch logic → `run-outcome.ts` (245) + `tool-failure-escalation.ts` (95) + `tool-output-bridge.ts` (21) + `critical-signal.ts` (10) |
| Test-first slice coverage pyramid | ~+2,670 test | Every slice landed unit + executor + wrapper-integration + real-script e2e — escalation asserted at 4 layers, mutation at 3. **63% of the total delta.** |
| Docs scope | ~+220 | README +140, user-hooks.md +155 vs PR #52's ~158 total; plus architecture/roadmap rows |

PR #52 was lean because it skipped D1–D4, predated the ESLint decomposition (PR #47), and did not
layer its tests — not because it expressed the same behavior more tightly.

## 3. Guardrails (behavior invariants — a regression is a defect, never an accepted change)

Preserve **byte-identically** from the current implementation:

1. No-`hooks.json` escalation is byte-identical to the 3-attempt semantics (default `retries: 2`).
2. `hooks.json` `"retries": 0` = first failure is hard (pre-PR fail-closed for that event).
3. `CRITICAL:` signaling matrix (stdout/stderr/JSON `reason` trigger; envelope `hint` is ordinary text).
4. Mutation gating: applied on success and soft failures; never on hard failures or `CRITICAL:`;
   protocol errors (parse or apply) become hook failures under the same soft-retry policy.
5. Failure reason precedence: stderr → envelope `reason` → envelope `hint` → `hook failed`.
6. Destructive-guard budget fixed at 3, immune to `chat.message` resets and `hooks.json`.
7. `chat.message` turn clears the session's tool-hook escalation counters + last hints (before the
   no-hooks early-return); a clean run re-arms the budget per `(event, hook, session)`.
8. Non-tool gate events keep fail-closed semantics (abort + throw on first failure).
9. Abort cooldown (2 s), circuit breaker (4 rapid → 30 s), disable-tracker suppression, reactive
   host-event no-re-abort — all unchanged.
10. Session-state persistence is best-effort: fs errors degrade to in-memory counting and never fail
    a hook run; `session.deleted` cleanup never throws into or blocks the event bus.
11. Every agent-facing message text (`Blocked: ... (attempt N/M). Hint: ...`,
    `[Post-Tool Check Failed (attempt N/M)]:`, `[Post-Tool Hint]:`, `[<hook>]: Hint: ...`, guard
    messages) stays byte-identical — tests at the canonical layers pin these strings.
12. `sessionIDFrom` stays untouched for every non-`session.deleted` event.

## 4. Baseline

To be recorded before any change (Phase 0): `bun test src` (expected 501 pass / 0 fail), `bun run lint`
(incl. `check-test-fs.js`), `bun run type-check`, `bun run build` — all green on `feature/mutable_hooks`
HEAD `e3d4c87`.

## 5. Phases

Each phase: implement → focused tests → `bun run lint:file <changed files>` → `bun run type-check` →
full `bun run test` + `bun run lint` + `bun run build` → commit. A phase without a `Status:` line is
pending.

### Phase 0 — Plan file + baseline (commit 0)

**Status: DONE** (this document; baseline verified 2026-12-28: 501 pass / 0 fail, lint clean,
type-check clean, build green).

**Files:** `mutable-hooks-simplification-plan.md` (this file, repo root; precedent
`mutating-hooks-plan.md`).
**Done when:** the plan is committed and the baseline numbers are recorded in §4.

### Phase 1 — Production code consolidation (~−100–150 net src lines, −3 files)

Principles: CLEAR-C (one concept in one place), CLEAR-R (smaller edit surface), right-sized SRP —
modules merge back to the natural seams without ever breaching the 250-line file cap.

**Status: DONE** (commit `ecd7e0f`, 2027-01-01: mutation/ 4→2, bridge absorbed into
`tool-failure-escalation.ts` with shared `buildPostToolCheckBlock`/`trackerEntry`/`isToolExecuteEvent`,
`failureOptions(request, result)` replaces the `Omit<>` spreads, legacy ternary collapsed (one
type assertion — TS rejects union-discriminant object literals), S1.4 fallback removed with its
test pin ported; 3 fewer files and zero duplicated helpers — but net src lines came out ~flat
(+3): the 250-line caps re-impose options-interface boilerplate at every merge seam, so the
heading's ~−100–150 estimate was optimistic while every done-when condition held; 501 pass /
0 fail, lint clean, type-check clean, build green).

**S1.1 Merge `src/hooks/runtime/mutation/` 4 → 2 files.**
- `mutation-envelope.ts` (62) + `mutation-notice.ts` (16) + `mutation-field-checks.ts` (50) → one
  `mutation-protocol.ts` (~110 lines, under cap). Kills the duplicated `isPlainObject` helper and the
  cross-file `MutationProtocolError` import; `MUTABLE_EVENT_NAMES`, `parseMutationEnvelope`,
  `buildMutationNotice`, `isMutableHookEvent`, and the field-check helpers land beside each other.
- Keep `mutation-appliers.ts` (169) unchanged as the per-event semantics module; its imports drop
  from 2 mutation modules to 1.
- Callers: `run-outcome.ts` imports drop from 3 mutation modules to 2 (`mutation-appliers.js` +
  `mutation-protocol.js`).
- Exports stay API-compatible (same names, same signatures); no behavior change.

**S1.2 Merge `src/hooks/wrapper/tool-output-bridge.ts` (21) into `tool-failure-escalation.ts`.**
- Both are tool-event outcome helpers; the bridge already imports `appendOutputText` from escalation
  — merging removes a module hop and the import-direction smell. Result: one ~110-line module
  exporting `bridgePostToolHint` alongside the escalation helpers it reuses.

**S1.3 Deduplicate escalation plumbing in `src/hooks/wrapper/run-outcome.ts`.**
- `isToolExecuteEvent` (duplicated at run-outcome.ts:103 and tool-failure-escalation.ts:31) → single
  export in `tool-failure-escalation.ts`.
- `trackerEntry` (duplicated at run-outcome.ts:187 and :33) → single export.
- The `[Post-Tool Check Failed (attempt N/M)]` block format (duplicated at run-outcome.ts:224 and
  :74) → one `buildPostToolCheckBlock` helper in `tool-failure-escalation.ts`.
- Collapse the identical-branch ternary at run-outcome.ts:182–184 (`legacy.action === 'continue'`
  maps both arms to the same object shape) into a single return.
- Reshape `escalationOptions` (run-outcome.ts:96–101) to take the full `HookRunRequest` instead of
  the `Omit<>` gymnastics (CLEAR-E: explicit intent at the call sites).

**S1.4 YAGNI trim (behavior-invariant).**
- Remove `sessionDeletedSessionID`'s `info?.sessionID` fallback (payload-builder.ts:108–112): the
  SDK's `EventSessionDeleted` `Session` carries `id`, never `sessionID` (verified during Slice 13) —
  the fallback is unreachable. Keep the `id` probe; drop `DeletedSessionInfo.sessionID` and the
  `firstString` call. Port the affected test assertion (see Phase 2).

**Explicitly left alone:**
- `failure-policy.ts` (248, at the cap) — the attempt-aware formatting must stay byte-identical;
  touching it risks the pinned PR semantics for zero structural gain.
- `session-failure-state.ts` — the symlink/`O_NOFOLLOW` hardening is documented, cheap, and load-bearing.
- `run-operations.ts`, `hook-run-executor.ts`, `hooks-wrapper.ts`, `hooks-config.ts`,
  `hook-failure-tracker.ts`, `before-tool.ts`, `mutation-appliers.ts` — right-sized as-is.

**Done when:** 3 fewer source files, no duplicated helpers between `run-outcome.ts` and
`tool-failure-escalation.ts`, all exports either unchanged or mechanically renamed with call sites
updated, full suite + lint + type-check + build green.

### Phase 2 — Test consolidation (~−650 firm lines; up to −1,050 with optional trims)

Principle: YAGNI on coverage — every behavior is asserted at exactly **one canonical unit layer**
(virtual fs) plus **one integration layer** (real fs, under `integration/` per `check-test-fs.js`),
plus the real-script e2e suite. An assertion may be removed only if it (or an equivalent) exists at
the canonical layer; otherwise it is ported first.

**Status: DONE** (commit `c0748ad`, 2027-01-01: mutation suites merged, bridge tests moved into
`tool-failure-escalation.test.ts` (its appendOutputText describe already pinned the non-string/
absent-output cases), escalation + escalation-config merged (hint-bridge recording observable
ported as a real-script test), mutations trio merged one-describe-per-event-family, both
`hook-run-executor-*` forwarding suites deleted (coverage verified at unit + integration layers)
along with the orphaned `hook-process-result` fixture; integration layers relaxed to observable
assertions while byte-exact pins stay at the canonical unit layers; effective-line caps enforced
(merged suites at 225/247 vs the 250 cap); **−690 net test lines + the 20-line fixture** (true
delta; git stat shows −704 under rename detection — firm target ≥650 met either way); 484 pass /
0 fail, lint + check-test-fs clean, type-check clean, build green).

**Keep unchanged (canonical unit layers):**

| Suite | Lines | Role |
| --- | --- | --- |
| `src/__tests__/hooks/runtime/failure-policy.test.ts` | 285 | Message formatting — the byte-identical pins |
| `src/__tests__/hooks/wrapper/tool-failure-escalation.test.ts` | 273 | Escalation classification + attempt math |
| `src/__tests__/hooks/runtime/mutation/mutation-appliers.test.ts` | 250 | Per-event mutation semantics |
| `src/__tests__/hooks/hooks-config.test.ts` | 140 | Retry config validation |
| `src/__tests__/hooks/runtime/hook-failure-tracker.test.ts` | 135 | Counter semantics + clearSession scoping |
| `src/__tests__/hooks/runtime/session-failure-state.test.ts` | 289 | Persistence round-trip + degradation |
| `src/__tests__/hooks/internal/before-tool.test.ts` | 203 | Guard escalation + whitelist/regex |
| `src/__tests__/hooks/wrapper/payload-builder.test.ts` | 106 | Session/attempt payload extraction |
| `src/__tests__/hooks/hooks-registry.test.ts`, `src/__tests__/index.test.ts` | — | Digest + plugin wiring |

**Merge:**

| Action | Detail |
| --- | --- |
| `mutation-envelope.test.ts` (75) + `mutation-notice.test.ts` (52) → one `mutation-protocol.test.ts` (~110) | Follows S1.1; same assertions, one describe tree per concern |
| `hooks-wrapper-escalation.test.ts` (227) + `hooks-wrapper-escalation-config.test.ts` (137) → one suite (~300) | Assert integration observables only — output bridged, abort side-effect, status/log reason, `chat.message` reset, `retries` 0/1 budgets — without re-pinning byte-exact messages already held by the unit suites |
| `hooks-wrapper-mutations.test.ts` (221) + `-before.test.ts` (123) + `-gates.test.ts` (149) → one suite (~300) | Same rule: dispatcher-level mutation gating (soft applies, hard/critical ignores, protocol errors, hint-`CRITICAL:` is text, reason precedence), one describe per event family |

**Delete after porting (redundant middle layer):**

| File | Lines | Rationale |
| --- | --- | --- |
| `src/__tests__/hooks/wrapper/hook-run-executor-escalation.test.ts` | 187 | The executor merely forwards `resolveRunOutcome` results; escalation semantics are fully pinned by `tool-failure-escalation.test.ts` (unit) + wrapper integration (merged suite). Port any assertion found only here (expected: none beyond stub-spawn mechanics already covered by `hook-run-executor.test.ts`). |
| `src/__tests__/hooks/wrapper/hook-run-executor-hint-bridge.test.ts` | 181 | Same forwarding argument; the bridge's own semantics move into `tool-failure-escalation.test.ts` (S1.2 merges the modules) — port the empty-stdout no-op and non-string-output cases if not already present. |

**Porting required by S1.4:** update `payload-builder.test.ts` — drop the `info.sessionID` fallback
assertion, keep `info.id` resolution + the "non-`session.deleted` envelope → `undefined`" pins, keep
the `sessionIDFrom` unchanged-for-`info`-shapes pin.

**Keep (unique value):** `hook-scripts.test.ts` (291, real-script e2e + statelessness contract),
`hooks-wrapper-session-deleted.test.ts` (226, lifecycle cleanup), `tool-output-bridge.test.ts` (47 —
renamed/moved into the escalation suite per S1.2), and all pre-existing suites.

**Optional stretch (only if provably duplicative, else skip):** redundant round-trip variants in
`session-failure-state.test.ts`, guard assertions duplicated between `index.test.ts` and
`before-tool.test.ts`, `scratch-cleanup.ts`/`mock-wrapper.ts` fixture use audit.

**Done when:** the merged suites pass with every equivalence ported; no behavior family loses all
coverage at both its canonical and integration layer; `bun run lint` (incl. `check-test-fs.js`) green;
net deletion ≥ 650 test lines (firm scope).

### Phase 3 — Docs dedup (~−80–120 lines)

Principle: the repo's own documentation rule — "reference instead of duplicating".

**Status: DONE** (commit `2eee8a3`, 2027-01-01: README −62 lines (574→512) with the three sections
shrunk to summaries + compact examples + pointers, lifecycle tables and the `hooks.json` example
kept as the discovery surface; user-hooks.md stays canonical with its module file references updated
for the Phase 1 merges; architecture.md rows + diagram reflect mutation/ 4→2 and the bridge merge;
CHANGELOG 0.9.0 verified clean — untouched. One recorded deviation: the AGENTS.md hooks bullets'
stale module file names were corrected (only the names, no restructuring) — required by this phase's
done-when gate "all documented statements still match implemented behavior"; 484 pass / 0 fail, lint,
type-check, build green).

- `.owflow/docs/project/user-hooks.md` stays the **canonical contract reference**: escalation +
  `CRITICAL:` matrix, mutation protocol (envelope rules, per-event mutable fields, protocol rules),
  session failure state (file shape, reset/deletion semantics), `hooks.json` reference, `owflow`
  payload field, destructive guard.
- `README.md`: shrink "Tool Hook Failure Escalation", "Post-Tool Hint Bridge", and "Mutation
  Protocol" sections to short summaries + one compact example + pointer to user-hooks.md. Keep the
  lifecycle-hooks table (11 stable events), the excluded-names summary, and the `hooks.json` example
  (discovery surface for new users).
- Leave untouched: AGENTS.md hooks bullets, CHANGELOG 0.9.0 entry, `.owflow/docs/project/architecture.md`
  module rows, `.owflow/docs/INDEX.md` — brief and role-specific.
- Amend architecture.md module rows **only** for the Phase 1 file merges (mutation/ 4→2, bridge merge).

**Done when:** README carries no full duplication of user-hooks.md contract text, all documented
statements still match implemented behavior, architecture.md reflects the merged file layout.

### Phase 4 — Final verification + wrap-up (commit 4)

**Status: DONE** (2027-01-01: full gate green — 484 pass / 0 fail (≥ the post-Phase-2 count), lint
incl. `check-test-fs.js` clean, type-check clean, build green; CHANGELOG 0.9.0 re-verified (no
merged-file references). Manual smoke: the automated suites cover all four behaviors (soft
escalation + clean re-arm, `chat.message` re-arm, `hooks.json` budget shrink, `chat.params`
envelope) via the real-script integration layer and `hook-scripts.test.ts`, and the session that
executed this plan dogfooded the live escalation (soft `[Post-Tool Check Failed (attempt 1/3)]`/
`(attempt 2/3)` blocks, then clean re-arms) — the interactive `bun run local-install` eyeball pass
in a fresh OpenCode session remains an operator step, not automatable from this CLI).

- Full gate: `bun test src` (target ≥ the post-Phase-2 count, 0 fail), `bun run lint`,
  `bun run type-check`, `bun run build`.
- Manual smoke (same script as the original plan §7): `bun run local-install`, then in OpenCode
  observe — a `tool-execute-after.sh` failing twice then succeeding (soft blocks bridge, clean run
  re-arms), a new user message mid-streak re-arms (next failure reports attempt 1), a `hooks.json`
  `"retries": {"tool.execute.after": 1}` budget shrink, and a mutation envelope from `chat.params`.
- Update this plan's `Status:` lines to DONE per phase.
- Update CHANGELOG 0.9.0 entry only if the release notes reference merged file names (they do not —
  verify).

## 6. Execution order & dependencies

```
0 (plan + baseline) ─→ 1 (src consolidation) ─→ 2 (test consolidation) ─→ 3 (docs) ─→ 4 (verify)
```

Phase 2 depends on Phase 1's module merges (test files import the merged modules); Phase 3's
architecture.md amendments depend on Phase 1's final layout; nothing else interleaves.

## 7. Estimated impact

| Area | Before | After (est.) |
| --- | --- | --- |
| PR additions | ~5,561 | ~4,300–4,700 |
| Production src | ~1,612 | ~1,460–1,510 (−3 files) |
| Tests | ~3,520 | ~2,470–2,870 |
| Docs/config | ~378 | ~270–300 |

The residue over PR #52 is the honest price of D1–D4, the enforced lint caps, and the repo's
module-decomposition and virtual-fs test conventions — not removable without changing behavior or
relaxing rules, both out of scope by decision (§1).

**Actual outcome (2027-01-01):** production src ~flat (+3 lines, −3 files — the caps re-impose
options-interface boilerplate at merge seams, so the src-line estimate was optimistic while every
structural goal held); tests −690 lines plus the 20-line orphaned fixture; docs −64 net lines.
All four phases committed on `feature/mutable_hooks` (`68e31eb` → `ecd7e0f` → `c0748ad` →
`2eee8a3` → final wrap-up), each with the full suite + lint + type-check + build green at its
commit point.
