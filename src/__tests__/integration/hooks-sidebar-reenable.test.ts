import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { TimerHandler } from 'bun';
import * as hookLogs from '../../hooks/hooks-persistence.js';
import { HookRunState, type HookRuntimeEntry } from '../../types/hook-types.js';
import { registerActiveHooksSidebar } from '../../tui.js';
import { writeDisableEntry, removeDisableEntry } from '../../tui/disable-file-store.js';
import { createTestEnvironmentConfig, type EnvironmentConfig } from '../../utils/environment-config.js';
import { statusSnapshotContent } from '../fixtures/virtual-fs.js';
import { findHookButton, findHookContainer, toggleHookFor } from '../tui/hook-drivers.js';
import { collectText, makeFakeApi, makeSolid, noop, renderSidebarSlot, wait, THEME, type FakeNode } from '../tui/primitives.js';
import { createWorkspaceHarness, type TemporaryWorkspace } from '../tui/workspace.js';
import type { ActiveHookRow, SidebarMaterializeOptions, SidebarRenderHandle } from '../../types/tui/sidebar-types.js';
import { materializeSidebar } from '../../tui/hooks-sidebar.js';
import { buildActiveHooksView } from '../../tui/hooks-presenter.js';

const SESSION_SLOT = 'ses-slot';
const HOOK_NAME = 'tool-execute-before';
const HOOK_EVENT = 'tool.execute.before';
const SUCCESS_STARTED_AT = 1000;
const DISABLED_STARTED_AT = 2000;
const POLL_INTERVAL_MS = 10;
const POLL_SETTLE_MS = 30;

const workspaceHarness = createWorkspaceHarness('tui-sidebar-reenable');

beforeEach(() => {
  workspaceHarness.setup();
  const { hooksDirectory } = workspaceHarness.workspace();
  fs.writeFileSync(path.join(hooksDirectory, `${HOOK_NAME}.sh`), '');
});

afterEach(() => {
  mock.restore();
  workspaceHarness.teardown();
});

const slotConfig = (workspace: TemporaryWorkspace): EnvironmentConfig =>
  createTestEnvironmentConfig({
    disableFilePath: workspace.disableFile,
    statusFilePath: workspace.statusFile,
  });

// Two named actions instead of a boolean-selector callback (sonarjs rule);
// the delegating onRowToggle arrow lives inline in makeSidebarHandle — the
// exempt on[A-Z] property position, mirroring the production wiring in tui.ts.
const disableWritesFor = (disableFile: string) => ({
  write: (row: ActiveHookRow) => writeDisableEntry({ file: disableFile, stem: row.name, scope: SESSION_SLOT }),
  remove: (row: ActiveHookRow) => removeDisableEntry({ file: disableFile, stem: row.name, scope: SESSION_SLOT }),
});

type HandleOverrides = Partial<Pick<SidebarMaterializeOptions, 'initialStates' | 'initialDisabled'>>;

const makeSidebarHandle = (overrides: HandleOverrides = {}): SidebarRenderHandle => {
  const { temporaryDirectory, disableFile } = workspaceHarness.workspace();
  const writes = disableWritesFor(disableFile);
  return materializeSidebar({
    view: buildActiveHooksView(temporaryDirectory),
    theme: THEME,
    solid: makeSolid().runtime,
    onShowLogs: noop,
    onRowHover: noop,
    isInteractive: true,
    sessionID: SESSION_SLOT,
    onRowToggle: (row, shouldDisable) => {
      if (shouldDisable) {
        writes.write(row);
      } else {
        writes.remove(row);
      }
    },
    ...overrides,
  });
};

const toggleLabelFor = (rendered: unknown): string => {
  const toggle = findHookButton({ rendered, name: HOOK_NAME, labels: ['Disable', 'Enable'] });
  if (toggle === undefined) {
    throw new Error(`Expected a Disable/Enable toggle button for hook '${HOOK_NAME}'`);
  }
  return collectText(toggle).trim();
};

const entryFor = (status: HookRunState, startedAt: number): HookRuntimeEntry => ({ status, startedAt, sessionID: SESSION_SLOT });

const spyHookLogsLogFile = (logFile: string): void => {
  spyOn(hookLogs, 'resolveHooksLogFile').mockReturnValue(logFile);
};

const writeSessionHookLogRecord = (logFile: string, record: { readonly status: string; readonly startedAt: number }): void => {
  fs.writeFileSync(logFile, `${JSON.stringify({ version: 1, event: HOOK_EVENT, name: HOOK_NAME, sessionID: SESSION_SLOT, ...record })}\n`, 'utf8');
};

const mockFastStatusPolling = (): void => {
  const realSetInterval = setInterval;
  spyOn(globalThis, 'setInterval').mockImplementation(((callback: TimerHandler) =>
    realSetInterval(callback, POLL_INTERVAL_MS)) as typeof setInterval);
};

describe('disabled-seeded render', () => {
  test('should restore the default Idle label on re-enable after a DISABLED-seeded render', () => {
    const handle = makeSidebarHandle({
      initialStates: new Map([[HOOK_EVENT, HookRunState.DISABLED]]),
      initialDisabled: new Set([HOOK_NAME]),
    });

    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Disabled');
    expect(toggleLabelFor(handle.root)).toBe('Enable');

    toggleHookFor(handle.root, HOOK_NAME);
    const afterText = collectText(handle.root as FakeNode);
    expect(afterText).toContain('Idle');
    expect(afterText).not.toContain('Disabled');
    expect(toggleLabelFor(handle.root)).toBe('Disable');
  });
});

describe('echo convergence', () => {
  test('should converge on a cross-scope DISABLED echo and stay Idle against a same-scope stale echo', () => {
    const handle = makeSidebarHandle();

    // A global echo (no session) converges a session row: this scope's
    // disable file cannot represent another scope's suppression, so the echo
    // is the only signal (scope rule).
    handle.applyStatuses(new Map([[HOOK_EVENT, { status: HookRunState.DISABLED, startedAt: DISABLED_STARTED_AT }]]));
    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Disabled');
    expect(text).toContain('○');
    expect(toggleLabelFor(handle.root)).toBe('Enable');

    const container = findHookContainer(handle.root as FakeNode, HOOK_NAME);
    const [nameRow] = (container as FakeNode).children as FakeNode[];
    const [orb] = (nameRow as FakeNode).children as FakeNode[];
    expect(orb?.props.fg).toBe(THEME.textMuted);

    toggleHookFor(handle.root, HOOK_NAME);
    expect(collectText(handle.root as FakeNode)).toContain('Idle');

    // A same-scope echo with a pre-toggle startedAt after re-enable stays
    // Idle: the tombstone fences stale pre-disable truth until the next run.
    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.DISABLED, DISABLED_STARTED_AT)]]));
    const settledText = collectText(handle.root as FakeNode);
    expect(settledText).toContain('Idle');
    expect(settledText).not.toContain('Disabled');
    expect(toggleLabelFor(handle.root)).toBe('Disable');
  });
});

describe('post-re-enable run convergence', () => {
  test('should apply fresh runs after re-enable and keep applying repeated same-status runs', () => {
    const handle = makeSidebarHandle();

    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.SUCCESS, SUCCESS_STARTED_AT)]]));
    expect(collectText(handle.root as FakeNode)).toContain('Success');

    toggleHookFor(handle.root, HOOK_NAME);
    expect(collectText(handle.root as FakeNode)).toContain('Disabled');

    toggleHookFor(handle.root, HOOK_NAME);
    const reEnabledText = collectText(handle.root as FakeNode);
    expect(reEnabledText).toContain('Idle');
    expect(reEnabledText).not.toContain('Success');

    // The dedup-key reset makes the first fresh SUCCESS apply even though it
    // repeats the pre-disable status (the poll may miss the 50 ms PENDING
    // blip) — without it this would be a dedup no-op and the row would stay
    // Idle forever.
    const firstRunStartedAt = Date.now() + 1;
    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.SUCCESS, firstRunStartedAt)]]));
    expect(collectText(handle.root as FakeNode)).toContain('Success');

    // A second same-status run still applies — the row settles on Success.
    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.SUCCESS, firstRunStartedAt + 1)]]));
    expect(collectText(handle.root as FakeNode)).toContain('Success');
  });
});

describe('fresh render after re-enable', () => {
  test('should seed Idle from a trailing DISABLED echo and survive same-scope poll delivery', async () => {
    const workspace = workspaceHarness.workspace();
    const logFile = path.join(workspace.temporaryDirectory, 'hook-log.jsonl');
    spyHookLogsLogFile(logFile);
    mockFastStatusPolling();

    // Post-re-enable file state: a trailing session-scoped DISABLED echo in
    // the hook log, an emptied disable file, and the stale same-scope echo
    // still in the status snapshot the poll delivers.
    writeSessionHookLogRecord(logFile, { status: HookRunState.DISABLED, startedAt: DISABLED_STARTED_AT });

    const { api, slots, disposeCallbacks } = makeFakeApi(workspace.temporaryDirectory);
    const { runtime } = makeSolid();
    await registerActiveHooksSidebar({ api, directory: workspace.temporaryDirectory, loadSolid: async () => runtime, config: slotConfig(workspace) });

    fs.writeFileSync(
      workspace.statusFile,
      statusSnapshotContent({
        event: HOOK_EVENT,
        status: HookRunState.DISABLED,
        startedAt: DISABLED_STARTED_AT,
        sessionID: SESSION_SLOT,
      }),
    );
    await wait(POLL_SETTLE_MS);

    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    expect(collectText(rendered)).toContain('Idle');
    expect(collectText(rendered)).not.toContain('Disabled');
    expect(toggleLabelFor(rendered)).toBe('Disable');

    await wait(POLL_SETTLE_MS);
    expect(collectText(rendered)).toContain('Idle');
    expect(collectText(rendered)).not.toContain('Disabled');

    for (const callback of disposeCallbacks) callback();
  });
});
