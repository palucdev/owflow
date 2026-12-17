import { HookRunState, type HookRuntimeEntry } from '../types/hook-types.js';
import type {
  ActiveHookRow,
  DisposalState,
  SameScopeEchoOptions,
  SessionMatchOptions,
  SidebarMaterializeOptions,
  SidebarRenderHandle,
  SidebarRowState,
  StaleEntryOptions,
  UpdateContext,
} from '../types/tui/sidebar-types.js';
import type { SolidRuntime } from '../types/tui/tui-types.js';
import { colorForStatus, statusLabelFor } from './hooks-presenter.js';
import { populateSidebarRows } from './hooks-sidebar-row.js';
import { createElementNode, ENABLE_ACTION, HOLLOW_ORB } from './primitives.js';

const doesEntryBelongToSession = (entry: HookRuntimeEntry, options: SessionMatchOptions): boolean => {
  const { sessionID, notBefore } = options;
  return sessionID !== undefined && sessionID.length > 0
    ? entry.sessionID === sessionID || (entry.sessionID === undefined && entry.startedAt >= notBefore)
    : entry.startedAt >= notBefore;
};

const isStalePreReEnableEntry = (options: StaleEntryOptions): boolean =>
  // Tombstone: after a re-enable the row presents Idle; entries that started
  // at or before the toggle are stale pre-disable truth and must not clobber
  // the reset (the dedup key stays 'idle'). An absent entry is stale by the
  // same measure — its status predates the toggle.
  options.nodes.reEnabledAt.current > 0 && (options.entry === undefined || options.entry.startedAt <= options.nodes.reEnabledAt.current);

const isSameScopeDisabledEcho = (options: SameScopeEchoOptions): boolean =>
  // Same-scope DISABLED echoes are control state, not run truth: this scope's
  // suppressed dispatches require a disable entry for it, and the holder being
  // false means control truth says enabled — the echo predates a re-enable, so
  // a fresh render stays Idle until the next real run. Cross-scope echoes
  // still converge: another scope's suppression is invisible to this scope's
  // disable file.
  options.entry !== undefined &&
  options.status === HookRunState.DISABLED &&
  !options.nodes.disable.current &&
  options.entry.sessionID === options.sessionID;

interface RowPresentationOptions {
  readonly nodes: SidebarRowState;
  readonly status: HookRunState | undefined;
}

const applyRowStatusPresentation = (context: UpdateContext, options: RowPresentationOptions): void => {
  const { nodes, status } = options;
  context.solid.setProp(nodes.orb, 'fg', colorForStatus(status, context.theme));
  context.solid.setProp(nodes.label, 'content', statusLabelFor(status));
  if (status !== HookRunState.DISABLED) {
    return;
  }
  // M-1: DISABLED transitions restyle the disable presentation and set the
  // shared holder; re-enable resets to Idle via the toggle action, so no
  // label stash is kept.
  context.solid.setProp(nodes.orb, 'content', HOLLOW_ORB);
  context.solid.setProp(nodes.toggle, 'content', ENABLE_ACTION);
  nodes.disable.current = true;
};

const hasAppliedStatusStylesToRows = (context: UpdateContext, snapshotEntries: ReadonlyMap<string, HookRuntimeEntry>): boolean => {
  let hasChanged = false;
  for (const [event, nodes] of context.rows) {
    const status = context.sessionStates.get(event);
    const key = status ?? 'idle';
    if (context.colors.get(event) === key) {
      continue;
    }
    if (nodes.disable.current && status !== HookRunState.DISABLED) {
      // D3: while this slot's scope disables the hook, any non-DISABLED entry
      // for it is stale pre-disable run truth — the Disabled presentation must
      // persist across re-renders and poll ticks until the next suppressed
      // dispatch echoes DISABLED (or the user re-enables, which clears the
      // holder and releases the guard).
      continue;
    }
    const entry = snapshotEntries.get(event);
    if (isStalePreReEnableEntry({ nodes, entry }) || isSameScopeDisabledEcho({ status, nodes, entry, sessionID: context.sessionID })) {
      continue;
    }
    // The first entry newer than the tombstone applies and clears it.
    nodes.reEnabledAt.current = 0;
    applyRowStatusPresentation(context, { nodes, status });
    context.colors.set(event, key);
    hasChanged = true;
  }
  return hasChanged;
};

const createStatusUpdater =
  (context: UpdateContext): ((snapshotEntries: ReadonlyMap<string, HookRuntimeEntry>) => boolean) =>
  (snapshotEntries) => {
    if (context.isDisposed()) {
      return false;
    }
    try {
      for (const [event, entry] of snapshotEntries) {
        if (doesEntryBelongToSession(entry, { sessionID: context.sessionID, notBefore: context.notBefore })) {
          context.sessionStates.set(event, entry.status);
        }
      }
      return hasAppliedStatusStylesToRows(context, snapshotEntries);
    } catch {
      return false;
    }
  };

const setupDisposal = (maps: readonly { clear: () => void }[], solid: SolidRuntime): DisposalState => {
  let isDisposed = false;
  const dispose = (): void => {
    if (isDisposed) {
      return;
    }
    isDisposed = true;
    for (const map of maps) {
      map.clear();
    }
  };
  if (typeof solid.onCleanup === 'function') {
    try {
      solid.onCleanup(dispose);
    } catch {
      // ignore onCleanup registration error
    }
  }
  return { isDisposed: () => isDisposed, dispose };
};

export const materializeSidebar = (options: SidebarMaterializeOptions): SidebarRenderHandle => {
  const { view, theme, solid, onShowLogs, onRowHover, sessionID, notBefore = 0, isInteractive = false } = options;

  const rows = new Map<string, SidebarRowState>();
  const colors = new Map<string, string>();
  const sessionStates = new Map<string, HookRunState>(options.initialStates);
  const root = createElementNode({
    solid,
    tag: 'box',
    properties: { flexDirection: 'column' },
    children: [createElementNode({ solid, tag: 'text', properties: { fg: theme.text }, children: [view.title] })],
  });

  const { isDisposed, dispose } = setupDisposal([rows, colors, sessionStates], solid);

  const wrappedRowToggle = (row: ActiveHookRow, shouldDisable: boolean): void => {
    if (!shouldDisable) {
      // Re-enable resets the dedup key so the next real run applies even when
      // its status repeats the pre-disable one (the poll may miss the 50 ms
      // PENDING blip); stale pre-toggle entries stay fenced off by the row's
      // reEnabledAt tombstone.
      colors.set(row.event, 'idle');
    }
    options.onRowToggle?.(row, shouldDisable);
  };

  populateSidebarRows({
    viewRows: view.rows,
    solid,
    theme,
    root,
    rows,
    colors,
    sessionStates,
    isInteractive,
    isDisposed,
    onShowLogs,
    onRowHover,
    onRowToggle: wrappedRowToggle,
    initialDisabled: options.initialDisabled,
  });

  const hasUpdatedStatusesWithSnapshot = createStatusUpdater({
    rows,
    colors,
    sessionStates,
    solid,
    theme,
    notBefore,
    sessionID,
    isDisposed,
  });

  return {
    root,
    applyStatuses: hasUpdatedStatusesWithSnapshot,
    disposed: () => isDisposed() || Boolean((root as { isDestroyed?: unknown } | null)?.isDestroyed),
    dispose,
  };
};
