import { HookRunState, type HookRuntimeEntry } from '../types/hook-types.js';
import { colorForStatus, statusLabelFor, type ActiveHookRow, type ActiveHooksView } from './hooks-presenter.js';
import { populateSidebarRows, HOLLOW_ORB, ENABLE_ACTION, type SidebarRowState } from './hooks-sidebar-row.js';
import { createElementNode, type SidebarTheme, type SolidRuntime } from './primitives.js';

export interface SidebarRenderHandle {
  readonly root: unknown;
  readonly applyStatuses: (snapshotEntries: ReadonlyMap<string, HookRuntimeEntry>) => boolean;
  readonly disposed: () => boolean;
  readonly dispose: () => void;
}

export interface SidebarMaterializeOptions {
  readonly view: ActiveHooksView;
  readonly theme: SidebarTheme;
  readonly solid: SolidRuntime;
  readonly onShowLogs: (row: ActiveHookRow, theme: SidebarTheme) => void;
  readonly onRowHover: () => void;
  readonly isInteractive?: boolean;
  readonly notBefore?: number;
  readonly sessionID?: string;
  readonly initialStates?: ReadonlyMap<string, HookRunState>;
  readonly onRowToggle?: (row: ActiveHookRow, shouldDisable: boolean) => void;
  readonly initialDisabled?: ReadonlySet<string>;
}

interface UpdateContext {
  readonly rows: ReadonlyMap<string, SidebarRowState>;
  readonly colors: Map<string, string>;
  readonly sessionStates: Map<string, HookRunState>;
  readonly solid: SolidRuntime;
  readonly theme: SidebarTheme;
  readonly notBefore: number;
  readonly sessionID?: string;
  readonly isDisposed: () => boolean;
}

interface SessionMatchOptions {
  readonly sessionID?: string;
  readonly notBefore: number;
}

const doesEntryBelongToSession = (entry: HookRuntimeEntry, options: SessionMatchOptions): boolean => {
  const { sessionID, notBefore } = options;
  return sessionID !== undefined && sessionID.length > 0
    ? entry.sessionID === sessionID || (entry.sessionID === undefined && entry.startedAt >= notBefore)
    : entry.startedAt >= notBefore;
};

const hasAppliedStatusStylesToRows = (context: UpdateContext): boolean => {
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
    context.solid.setProp(nodes.orb, 'fg', colorForStatus(status, context.theme));
    context.solid.setProp(nodes.label, 'content', statusLabelFor(status));
    if (status === HookRunState.DISABLED) {
      // M-1: DISABLED transitions restyle the disable presentation and set the
      // shared holder, but never write the stash (re-enable must not restore
      // a 'Disabled' label).
      context.solid.setProp(nodes.orb, 'content', HOLLOW_ORB);
      context.solid.setProp(nodes.toggle, 'content', ENABLE_ACTION);
      nodes.disable.current = true;
    } else {
      nodes.stash.current = statusLabelFor(status);
    }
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
      return hasAppliedStatusStylesToRows(context);
    } catch {
      return false;
    }
  };

interface DisposalState {
  readonly isDisposed: () => boolean;
  readonly dispose: () => void;
}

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
    onRowToggle: options.onRowToggle,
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
