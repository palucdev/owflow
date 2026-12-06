import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { HookRunState } from '../../types/hook-types.js';
import { registerActiveHooksSidebar } from '../../tui.js';
import { writeDisableEntry, removeDisableEntry } from '../../tui/disable-file-store.js';
import { buildActiveHooksView } from '../../tui/hooks-presenter.js';
import { materializeSidebar } from '../../tui/hooks-sidebar.js';
import { createTestEnvironmentConfig, type EnvironmentConfig } from '../../utils/environment-config.js';
import { writeDisableFile } from '../tui/bridge-files.js';
import { findNestedClickableByContent, toggleCheckboxFor } from '../tui/checkbox-drivers.js';
import {
  collectText,
  findClickableByContent,
  makeFakeApi,
  makeSolid,
  noop,
  openDetailFor,
  renderSidebarSlot,
  THEME,
  type FakeNode,
} from '../tui/primitives.js';
import { createWorkspaceHarness, type TemporaryWorkspace } from '../tui/workspace.js';

const SESSION_SLOT = 'ses-slot';
const SUCCESS_STARTED_AT = 1000;
const DISABLED_STARTED_AT = 2000;

const workspaceHarness = createWorkspaceHarness('tui-sidebar-disable');

const writeToolExecuteBeforeHook = (): void => {
  const { hooksDirectory } = workspaceHarness.workspace();
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');
};

beforeEach(() => {
  workspaceHarness.setup();
  writeToolExecuteBeforeHook();
});

afterEach(() => {
  workspaceHarness.teardown();
});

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

describe('checkbox toggle interaction', () => {
  test("should toggle the checkbox without opening the row's log popup", async () => {
    const workspace = workspaceHarness.workspace();
    const { slots, dialogCalls } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });

    const { stopPropagation } = toggleCheckboxFor(rendered, 'tool-execute-before');
    expect(stopPropagation).toHaveBeenCalled();
    expect(dialogCalls).toHaveLength(0);

    openDetailFor(rendered, { name: 'tool-execute-before' });
    expect(dialogCalls).toHaveLength(1);
  });

  test('should write a stem-by-scope entry to the disable file on uncheck', async () => {
    const workspace = workspaceHarness.workspace();
    const { slots } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    toggleCheckboxFor(rendered, 'tool-execute-before');
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { 'tool-execute-before': [SESSION_SLOT] } });

    const globalRendered = renderSidebarSlot({ slots });
    toggleCheckboxFor(globalRendered, 'tool-execute-before');
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { 'tool-execute-before': [SESSION_SLOT, 'global'] } });

    const brokenBase = path.join(workspace.temporaryDirectory, 'plain-file');
    fs.writeFileSync(brokenBase, 'x');
    const { slots: brokenSlots } = await registerSidebarWith(slotConfig(workspace, { disableFilePath: path.join(brokenBase, 'disabled.json') }));
    const brokenRendered = renderSidebarSlot({ slots: brokenSlots, sessionID: SESSION_SLOT });
    toggleCheckboxFor(brokenRendered, 'tool-execute-before');
    expect(collectText(brokenRendered)).toContain('Disabled');
  });
});

describe('optimistic disable render', () => {
  test('should keep the optimistic Disabled render against a stale non-DISABLED poll tick', () => {
    const { temporaryDirectory, disableFile } = workspaceHarness.workspace();
    const view = buildActiveHooksView(temporaryDirectory);
    const { runtime } = makeSolid();
    const handle = materializeSidebar({
      view,
      theme: THEME,
      solid: runtime,
      onRowClick: noop,
      onRowHover: noop,
      isInteractive: true,
      sessionID: SESSION_SLOT,
      onRowToggle: (row, shouldDisable) => {
        if (shouldDisable) {
          writeDisableEntry({ file: disableFile, stem: row.name, scope: SESSION_SLOT });
        } else {
          removeDisableEntry({ file: disableFile, stem: row.name, scope: SESSION_SLOT });
        }
      },
    });

    const successEntry = { status: HookRunState.SUCCESS, startedAt: SUCCESS_STARTED_AT, sessionID: SESSION_SLOT };
    handle.applyStatuses(new Map([['tool.execute.before', successEntry]]));
    expect(collectText(handle.root as FakeNode)).toContain('Success');

    toggleCheckboxFor(handle.root, 'tool-execute-before');
    expect(collectText(handle.root as FakeNode)).toContain('Disabled');

    handle.applyStatuses(new Map([['tool.execute.before', successEntry]]));
    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Disabled');
    expect(text).toContain('[ ]');
    expect(text).toContain('○');
    expect(text).not.toContain('Success');
  });

  test('should restore the stashed pre-disable label and remove the entry on re-check', async () => {
    const workspace = workspaceHarness.workspace();
    const { slots } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });

    toggleCheckboxFor(rendered, 'tool-execute-before');
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { 'tool-execute-before': [SESSION_SLOT] } });

    toggleCheckboxFor(rendered, 'tool-execute-before');
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: {} });
    const text = collectText(rendered);
    expect(text).toContain('Idle');
    expect(text).toContain('[x]');
    expect(text).toContain('•');
  });
});

describe('disabled-seeded render stash', () => {
  test('should restore the default Idle label on re-enable after a DISABLED-seeded render', () => {
    const { temporaryDirectory } = workspaceHarness.workspace();
    const handle = materializeSidebar({
      view: buildActiveHooksView(temporaryDirectory),
      theme: THEME,
      solid: makeSolid().runtime,
      onRowClick: noop,
      onRowHover: noop,
      isInteractive: true,
      sessionID: SESSION_SLOT,
      initialStates: new Map([['tool.execute.before', HookRunState.DISABLED]]),
      initialDisabled: new Set(['tool-execute-before']),
    });

    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Disabled');
    expect(text).toContain('[ ]');

    toggleCheckboxFor(handle.root, 'tool-execute-before');
    const afterText = collectText(handle.root as FakeNode);
    expect(afterText).toContain('Idle');
    expect(afterText).toContain('[x]');
    expect(afterText).not.toContain('Disabled');
  });
});

describe('checkbox seeding and inertness', () => {
  test('should seed only the checkbox glyph from the disable file at slot render', async () => {
    const workspace = workspaceHarness.workspace();
    writeDisableFile(workspace.disableFile, { 'tool-execute-before': [SESSION_SLOT] });
    const { slots } = await registerSidebarWith(slotConfig(workspace));

    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    const text = collectText(rendered);
    expect(text).toContain('[ ]');
    expect(text).toContain('○');
    expect(text).toContain('Idle');

    const otherSessionRendered = renderSidebarSlot({ slots, sessionID: 'ses-other' });
    expect(collectText(otherSessionRendered)).toContain('[x]');
  });

  test('should render no clickable checkbox when the config marks hooks disabled', async () => {
    const workspace = workspaceHarness.workspace();
    const { slots } = await registerSidebarWith(slotConfig(workspace, { isHooksDisabled: true }));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });

    expect(findClickableByContent(rendered as FakeNode, 'tool-execute-before')).toBeUndefined();
    expect(findNestedClickableByContent(rendered as FakeNode, '[ ]')).toBeUndefined();
    expect(findNestedClickableByContent(rendered as FakeNode, '[x]')).toBeUndefined();
  });
});

describe('echo convergence', () => {
  test('should converge on the DISABLED echo transition', () => {
    const { temporaryDirectory, disableFile } = workspaceHarness.workspace();
    const view = buildActiveHooksView(temporaryDirectory);
    const { runtime } = makeSolid();
    const handle = materializeSidebar({
      view,
      theme: THEME,
      solid: runtime,
      onRowClick: noop,
      onRowHover: noop,
      isInteractive: true,
      sessionID: SESSION_SLOT,
      onRowToggle: (row, shouldDisable) => {
        if (shouldDisable) {
          writeDisableEntry({ file: disableFile, stem: row.name, scope: SESSION_SLOT });
        } else {
          removeDisableEntry({ file: disableFile, stem: row.name, scope: SESSION_SLOT });
        }
      },
    });

    handle.applyStatuses(
      new Map([['tool.execute.before', { status: HookRunState.DISABLED, startedAt: DISABLED_STARTED_AT, sessionID: SESSION_SLOT }]]),
    );
    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Disabled');
    expect(text).toContain('[ ]');
    expect(text).toContain('○');

    const row = findClickableByContent(handle.root as FakeNode, 'tool-execute-before');
    const [orb] = (row as FakeNode).children as FakeNode[];
    expect(orb?.props.fg).toBe(THEME.textMuted);

    toggleCheckboxFor(handle.root, 'tool-execute-before');
    expect(collectText(handle.root as FakeNode)).toContain('Idle');
  });
});

describe('disable file degradation at render', () => {
  test('should seed a checked glyph and keep rendering when the disable file is corrupt at slot render', async () => {
    const workspace = workspaceHarness.workspace();
    fs.writeFileSync(workspace.disableFile, '{not valid json');
    const { slots } = await registerSidebarWith(slotConfig(workspace));
    const rendered = renderSidebarSlot({ slots, sessionID: SESSION_SLOT });
    const text = collectText(rendered);
    expect(text).toContain('[x]');
    expect(text).toContain('Idle');

    toggleCheckboxFor(rendered, 'tool-execute-before');
    expect(readDisableDocument(workspace.disableFile)).toEqual({ version: 1, disables: { 'tool-execute-before': [SESSION_SLOT] } });
  });
});

describe('cross-session echo isolation', () => {
  test('should not restyle the session row with a DISABLED entry from another session', () => {
    const { temporaryDirectory } = workspaceHarness.workspace();
    const view = buildActiveHooksView(temporaryDirectory);
    const { runtime } = makeSolid();
    const handle = materializeSidebar({
      view,
      theme: THEME,
      solid: runtime,
      onRowClick: noop,
      onRowHover: noop,
      isInteractive: true,
      sessionID: SESSION_SLOT,
    });

    handle.applyStatuses(
      new Map([['tool.execute.before', { status: HookRunState.DISABLED, startedAt: DISABLED_STARTED_AT, sessionID: 'ses-other' }]]),
    );
    const text = collectText(handle.root as FakeNode);
    expect(text).toContain('Idle');
    expect(text).toContain('[x]');
    expect(text).not.toContain('Disabled');
  });
});
