import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import * as hookLogs from '../../hooks/hooks-persistence.js';
import { HookRunState, type HookRuntimeEntry } from '../../types/hook-types.js';
import { registerActiveHooksSidebar } from '../../tui.js';
import { writeDisableEntry, removeDisableEntry } from '../../tui/disable-file-store.js';
import { createTestEnvironmentConfig, type EnvironmentConfig } from '../../utils/environment-config.js';
import { disableDocumentContent } from '../fixtures/virtual-fs.js';
import { findHookButton, openDetailFor, toggleHookFor } from '../tui/hook-drivers.js';
import { collectText, findClickableByContent, makeFakeApi, makeSolid, noop, renderSidebarSlot, THEME, type FakeNode } from '../tui/primitives.js';
import { createWorkspaceHarness, type TemporaryWorkspace } from '../tui/workspace.js';
import type { ActiveHookRow, SidebarMaterializeOptions, SidebarRenderHandle } from '../../types/tui/sidebar-types.js';
import { materializeSidebar } from '../../tui/hooks-sidebar.js';
import { buildActiveHooksView } from '../../tui/hooks-presenter.js';

const SESSION_SLOT = 'ses-slot';
const HOOK_NAME = 'tool-execute-before';
const HOOK_EVENT = 'tool.execute.before';
const SUCCESS_STARTED_AT = 1000;
const DISABLED_STARTED_AT = 2000;

const workspaceHarness = createWorkspaceHarness('tui-sidebar-disable');

const writeToolExecuteBeforeHook = (): void => {
  const { hooksDirectory } = workspaceHarness.workspace();
  fs.writeFileSync(path.join(hooksDirectory, `${HOOK_NAME}.sh`), '');
};

beforeEach(() => {
  workspaceHarness.setup();
  writeToolExecuteBeforeHook();
});

afterEach(() => {
  mock.restore();
  workspaceHarness.teardown();
});

const spyHookLogsLogFile = (logFile: string): void => {
  spyOn(hookLogs, 'resolveHooksLogFile').mockReturnValue(logFile);
};

const writeSessionHookLogRecord = (logFile: string, record: { readonly status: string; readonly startedAt: number }): void => {
  fs.writeFileSync(logFile, `${JSON.stringify({ version: 1, event: HOOK_EVENT, name: HOOK_NAME, sessionID: SESSION_SLOT, ...record })}\n`, 'utf8');
};

const slotConfig = (workspace: TemporaryWorkspace, overrides: Partial<EnvironmentConfig> = {}): EnvironmentConfig =>
  createTestEnvironmentConfig({
    disableFilePath: workspace.disableFile,
    statusFilePath: workspace.statusFile,
    ...overrides,
  });

const registerSidebarWith = async (config: EnvironmentConfig) => {
  const { temporaryDirectory } = workspaceHarness.workspace();
  const { api, slots, dialogCalls } = makeFakeApi(temporaryDirectory);
  const { runtime } = makeSolid();
  await registerActiveHooksSidebar({ api, directory: temporaryDirectory, loadSolid: async () => runtime, config });
  return { slots, dialogCalls };
};

const readDisableDocument = (file: string): { version: number; disables: Record<string, string[]> } =>
  JSON.parse(fs.readFileSync(file, 'utf8')) as { version: number; disables: Record<string, string[]> };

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

// 'Disabled' contains 'Disable', so toggle state is only ever asserted on the
// exact trimmed button label — never via substring-in-full-text.
const toggleLabelFor = (rendered: unknown): string => {
  const toggle = findHookButton({ rendered, name: HOOK_NAME, labels: ['Disable', 'Enable'] });
  if (toggle === undefined) {
    throw new Error(`Expected a Disable/Enable toggle button for hook '${HOOK_NAME}'`);
  }
  return collectText(toggle).trim();
};

const entryFor = (status: HookRunState, startedAt: number): HookRuntimeEntry => ({ status, startedAt, sessionID: SESSION_SLOT });

describe('toggle button interaction', () => {
  test('should toggle the hook without opening its log popup', async () => {
    const workspace = workspaceHarness.workspace();
    const { slots, dialogCalls } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });

    const { stopPropagation } = toggleHookFor(rendered, HOOK_NAME);
    expect(stopPropagation).toHaveBeenCalled();
    expect(dialogCalls).toHaveLength(0);

    openDetailFor(rendered, { name: HOOK_NAME });
    expect(dialogCalls).toHaveLength(1);
  });

  test('should write a stem-by-scope entry to the disable file on disable', async () => {
    const workspace = workspaceHarness.workspace();
    const { slots } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });

    toggleHookFor(rendered, HOOK_NAME);
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { [HOOK_NAME]: [SESSION_SLOT] } });

    const globalRendered = renderSidebarSlot({ slots });
    toggleHookFor(globalRendered, HOOK_NAME);
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { [HOOK_NAME]: [SESSION_SLOT, 'global'] } });

    const brokenBase = path.join(workspace.temporaryDirectory, 'plain-file');
    fs.writeFileSync(brokenBase, 'x');
    const { slots: brokenSlots } = await registerSidebarWith(slotConfig(workspace, { disableFilePath: path.join(brokenBase, 'disabled.json') }));
    const brokenRendered = renderSidebarSlot({ slots: brokenSlots, sessionID: SESSION_SLOT });
    toggleHookFor(brokenRendered, HOOK_NAME);
    expect(collectText(brokenRendered)).toContain('Disabled');
  });
});

describe('optimistic disable render', () => {
  test('should keep the optimistic Disabled render against a stale non-DISABLED poll tick', () => {
    const handle = makeSidebarHandle();

    const successEntry = entryFor(HookRunState.SUCCESS, SUCCESS_STARTED_AT);
    handle.applyStatuses(new Map([[HOOK_EVENT, successEntry]]));
    expect(collectText(handle.root as FakeNode)).toContain('Success');

    toggleHookFor(handle.root, HOOK_NAME);
    expect(collectText(handle.root as FakeNode)).toContain('Disabled');
    expect(toggleLabelFor(handle.root)).toBe('Enable');

    handle.applyStatuses(new Map([[HOOK_EVENT, successEntry]]));
    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Disabled');
    expect(text).toContain('○');
    expect(text).not.toContain('Success');
  });

  test('should present Idle on re-enable after a pre-disable status was applied and remove the entry', async () => {
    const workspace = workspaceHarness.workspace();
    const logFile = path.join(workspace.temporaryDirectory, 'hook-log.jsonl');
    spyHookLogsLogFile(logFile);
    writeSessionHookLogRecord(logFile, { status: HookRunState.SUCCESS, startedAt: SUCCESS_STARTED_AT });

    const { slots } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    expect(collectText(rendered)).toContain('Success');

    toggleHookFor(rendered, HOOK_NAME);
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { [HOOK_NAME]: [SESSION_SLOT] } });
    expect(collectText(rendered)).toContain('Disabled');

    toggleHookFor(rendered, HOOK_NAME);
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: {} });
    const text = collectText(rendered);
    expect(text).toContain('Idle');
    expect(text).not.toContain('Success');
    expect(text).toContain('•');
    expect(toggleLabelFor(rendered)).toBe('Disable');
  });
});

describe('disabled presentation persistence', () => {
  test('should keep the Disabled presentation across stale ticks and present Idle on re-enable', () => {
    const handle = makeSidebarHandle({
      initialStates: new Map([[HOOK_EVENT, HookRunState.SUCCESS]]),
      initialDisabled: new Set([HOOK_NAME]),
    });

    const seededText = collectText(handle.root as FakeNode);
    expect(seededText).toContain('Disabled');
    expect(seededText).toContain('○');
    expect(toggleLabelFor(handle.root)).toBe('Enable');

    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.SUCCESS, SUCCESS_STARTED_AT)]]));
    expect(collectText(handle.root as FakeNode)).toContain('Disabled');

    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.DISABLED, DISABLED_STARTED_AT)]]));
    expect(collectText(handle.root as FakeNode)).toContain('Disabled');

    toggleHookFor(handle.root, HOOK_NAME);
    const reEnabledText = collectText(handle.root as FakeNode);
    expect(reEnabledText).toContain('Idle');
    expect(reEnabledText).not.toContain('Success');
    expect(reEnabledText).toContain('•');
    expect(toggleLabelFor(handle.root)).toBe('Disable');
  });

  test('should stay Idle against the stale pre-disable status until a newer run applies', () => {
    const handle = makeSidebarHandle({
      initialStates: new Map([[HOOK_EVENT, HookRunState.SUCCESS]]),
      initialDisabled: new Set([HOOK_NAME]),
    });

    toggleHookFor(handle.root, HOOK_NAME);
    expect(collectText(handle.root as FakeNode)).toContain('Idle');

    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.SUCCESS, SUCCESS_STARTED_AT)]]));
    const staleText = collectText(handle.root as FakeNode);
    expect(staleText).toContain('Idle');
    expect(staleText).not.toContain('Success');

    // The first entry newer than the tombstone applies and clears it.
    const freshStartedAt = Date.now() + 1;
    handle.applyStatuses(new Map([[HOOK_EVENT, entryFor(HookRunState.SUCCESS, freshStartedAt)]]));
    const appliedText = collectText(handle.root as FakeNode);
    expect(appliedText).toContain('Success');
    expect(toggleLabelFor(handle.root)).toBe('Disable');
  });
});

describe('toggle button seeding and inertness', () => {
  test('should seed the full Disabled presentation from the disable file at slot render', async () => {
    const workspace = workspaceHarness.workspace();
    fs.writeFileSync(workspace.disableFile, disableDocumentContent({ [HOOK_NAME]: [SESSION_SLOT] }));
    const { slots } = await registerSidebarWith(slotConfig(workspace));

    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    const text = collectText(rendered);
    expect(text).toContain('Disabled');
    expect(text).toContain('○');
    expect(toggleLabelFor(rendered)).toBe('Enable');

    const otherSessionRendered = renderSidebarSlot({ slots, sessionID: 'ses-other' });
    const otherText = collectText(otherSessionRendered);
    expect(otherText).toContain('Idle');
    expect(otherText).toContain('•');
    expect(toggleLabelFor(otherSessionRendered)).toBe('Disable');
  });

  test('should render no clickable buttons when the config marks hooks disabled', async () => {
    const workspace = workspaceHarness.workspace();
    const { slots } = await registerSidebarWith(slotConfig(workspace, { isHooksDisabled: true }));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });

    expect(findClickableByContent(rendered as FakeNode, HOOK_NAME)).toBeUndefined();
    expect(findHookButton({ rendered, name: HOOK_NAME, labels: ['Show logs'] })).toBeUndefined();
    expect(findHookButton({ rendered, name: HOOK_NAME, labels: ['Disable', 'Enable'] })).toBeUndefined();
  });
});

describe('disable file degradation at render', () => {
  test('should seed an enabled presentation and keep rendering when the disable file is corrupt at slot render', async () => {
    const workspace = workspaceHarness.workspace();
    fs.writeFileSync(workspace.disableFile, '{not valid json');
    const { slots } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    const text = collectText(rendered);
    expect(text).toContain('Idle');
    expect(toggleLabelFor(rendered)).toBe('Disable');

    toggleHookFor(rendered, HOOK_NAME);
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { [HOOK_NAME]: [SESSION_SLOT] } });
  });
});

describe('cross-session echo isolation', () => {
  test('should not restyle the session row with a DISABLED entry from another session', () => {
    const handle = makeSidebarHandle();
    const foreignEntry: HookRuntimeEntry = { status: HookRunState.DISABLED, startedAt: DISABLED_STARTED_AT, sessionID: 'ses-other' };

    handle.applyStatuses(new Map([[HOOK_EVENT, foreignEntry]]));
    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Idle');
    expect(text).not.toContain('Disabled');
    expect(toggleLabelFor(handle.root)).toBe('Disable');
  });
});
