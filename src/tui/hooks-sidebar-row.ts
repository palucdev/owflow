import { colorForStatus, statusLabelFor, type ActiveHookRow } from './hooks-presenter.js';
import { createElementNode, txt, type SidebarTheme, type SolidRuntime } from './primitives.js';
import { HookRunState } from '../types/hook-types.js';

const EMPTY_HOOKS_NAME = '(none)';
const SHOW_LOGS_LABEL = 'Show logs';
const DISABLE_ACTION = 'Disable';
export const ENABLE_ACTION = 'Enable';
const SOLID_ORB = '•';
export const HOLLOW_ORB = '○';
const DISABLED_LABEL = 'Disabled';
const BUTTONS_INDENT = '  ';

export interface SidebarToggleEvent {
  stopPropagation(): void;
}

export interface SidebarRowState {
  readonly orb: unknown;
  readonly label: unknown;
  readonly toggle: unknown;
  readonly disable: { current: boolean };
  readonly reEnabledAt: { current: number };
}

export interface SidebarRowOptions {
  readonly solid: SolidRuntime;
  readonly theme: SidebarTheme;
  readonly row: ActiveHookRow;
  readonly initialStatus?: HookRunState;
  readonly isInteractive: boolean;
  readonly isDisposed: () => boolean;
  readonly onShowLogs: (row: ActiveHookRow, theme: SidebarTheme) => void;
  readonly onRowHover: () => void;
  readonly onRowToggle?: (row: ActiveHookRow, shouldDisable: boolean) => void;
  readonly initialDisabled?: ReadonlySet<string>;
}

export interface SidebarRowResult {
  readonly line: unknown;
  readonly nodes: SidebarRowState;
  readonly initialKey: string;
}

interface ToggleHandlerContext {
  readonly toggle: unknown;
  readonly orb: unknown;
  readonly label: unknown;
  readonly disable: { current: boolean };
  readonly reEnabledAt: { current: number };
}

const buildToggleAction = (options: SidebarRowOptions, context: ToggleHandlerContext) => (event?: SidebarToggleEvent) => {
  // CR6: stopPropagation is kept as defense — OpenTUI mouse events bubble to
  // ancestors, and a toggle click must never be mistaken for an open action.
  event?.stopPropagation?.();
  if (options.isDisposed()) {
    return;
  }
  const shouldDisable = !context.disable.current;
  context.disable.current = shouldDisable;
  // D2: direct prop mutation bypasses the colors dedup map so the next stale
  // snapshot re-delivery stays a dedup no-op instead of clobbering the flip.
  options.solid.setProp(context.toggle, 'content', shouldDisable ? ENABLE_ACTION : DISABLE_ACTION);
  options.solid.setProp(context.orb, 'content', shouldDisable ? HOLLOW_ORB : SOLID_ORB);
  // Re-enable presents Idle (never the pre-disable label) and stamps the
  // tombstone so stale pre-toggle snapshot entries cannot clobber the reset;
  // disable clears it — D3 then owns the Disabled persistence.
  options.solid.setProp(context.label, 'content', shouldDisable ? DISABLED_LABEL : statusLabelFor(undefined));
  context.reEnabledAt.current = shouldDisable ? 0 : Date.now();
  options.onRowToggle?.(options.row, shouldDisable);
};

interface RowSeed {
  readonly status: HookRunState | undefined;
  readonly key: string;
  readonly label: string;
  readonly orbContent: string;
  readonly orbForeground: unknown;
  readonly toggleContent: string;
}

const resolveRowSeed = (options: SidebarRowOptions, isDisabledInitially: boolean): RowSeed => {
  const { initialStatus, theme } = options;
  if (!isDisabledInitially) {
    return {
      status: initialStatus,
      key: initialStatus ?? 'idle',
      label: statusLabelFor(initialStatus),
      orbContent: SOLID_ORB,
      orbForeground: colorForStatus(initialStatus, theme),
      toggleContent: DISABLE_ACTION,
    };
  }
  // D3: the disable file is control truth, so a disabled-seeded render presents
  // the full Disabled state (label, muted hollow orb, 'disabled' colors key) —
  // a stale pre-disable run-truth status must never clobber it (the guard in
  // hasAppliedStatusStylesToRows enforces that across poll ticks).
  return {
    status: HookRunState.DISABLED,
    key: HookRunState.DISABLED,
    label: DISABLED_LABEL,
    orbContent: HOLLOW_ORB,
    orbForeground: colorForStatus(HookRunState.DISABLED, theme),
    toggleContent: ENABLE_ACTION,
  };
};

const buildButtonHoverHandlers = (options: SidebarRowOptions, context: { readonly label: unknown }) => {
  if (!options.isInteractive) {
    return {};
  }
  const { solid, theme } = options;
  return {
    onMouseOver: () => {
      if (options.isDisposed()) {
        return;
      }
      solid.setProp(context.label, 'fg', theme.text);
      options.onRowHover();
    },
    onMouseOut: () => {
      if (options.isDisposed()) {
        return;
      }
      solid.setProp(context.label, 'fg', theme.primary);
      options.onRowHover();
    },
  };
};

const createSidebarButton = (
  options: SidebarRowOptions,
  context: { readonly content: string; readonly onAction: (event?: SidebarToggleEvent) => void },
): { readonly node: unknown; readonly label: unknown } => {
  const { solid, theme } = options;
  // Link-button styling: no background fill, active-color text; hover only
  // brightens the label fg (buildButtonHoverHandlers).
  const label = txt({ solid, content: context.content, foreground: theme.primary, extra: { flexShrink: 0 } });
  const node = createElementNode({
    solid,
    tag: 'box',
    properties: {
      paddingLeft: 1,
      paddingRight: 1,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      ...(options.isInteractive && {
        onMouseUp: (event?: SidebarToggleEvent) => {
          if (options.isDisposed()) {
            return;
          }
          context.onAction(event);
        },
        ...buildButtonHoverHandlers(options, { label }),
      }),
    },
    children: [label],
  });
  return { node, label };
};

export const createSidebarRow = (options: SidebarRowOptions): SidebarRowResult => {
  const { solid, theme, row } = options;
  const isDisabledInitially = options.initialDisabled?.has(row.name) ?? false;
  const disable: { current: boolean } = { current: isDisabledInitially };
  const seed = resolveRowSeed(options, isDisabledInitially);
  // Tombstone holder: a re-enable stamps Date.now() here so poll entries with
  // startedAt at or before the toggle are skipped as stale pre-disable truth
  // (hasAppliedStatusStylesToRows clears it on the first newer entry); 0
  // means inactive.
  const reEnabledAt: { current: number } = { current: 0 };
  const orb = txt({ solid, content: seed.orbContent, foreground: seed.orbForeground, extra: { flexShrink: 0 } });
  const name = txt({ solid, content: row.name, foreground: theme.text });
  const label = txt({ solid, content: seed.label, foreground: theme.textMuted });
  const hookRowNode = createElementNode({
    solid,
    tag: 'box',
    properties: { flexDirection: 'row', gap: 1 },
    children: [orb, name, label],
  });
  const showLogsButton = createSidebarButton(options, {
    content: SHOW_LOGS_LABEL,
    onAction: () => options.onShowLogs(options.row, options.theme),
  });
  const toggleAction: { current: ((event?: SidebarToggleEvent) => void) | undefined } = { current: undefined };
  const toggleButton = createSidebarButton(options, {
    content: seed.toggleContent,
    onAction: (event) => toggleAction.current?.(event),
  });
  toggleAction.current = buildToggleAction(options, { toggle: toggleButton.label, orb, label, disable, reEnabledAt });
  const buttonsNode = createElementNode({
    solid,
    tag: 'box',
    properties: { flexDirection: 'row', gap: 1 },
    children: [
      txt({ solid, content: BUTTONS_INDENT, foreground: theme.textMuted, extra: { flexShrink: 0 } }),
      showLogsButton.node,
      toggleButton.node,
    ],
  });
  const lineNode = createElementNode({
    solid,
    tag: 'box',
    properties: { flexDirection: 'column' },
    children: [hookRowNode, buttonsNode],
  });

  return { line: lineNode, nodes: { orb, label, toggle: toggleButton.label, disable, reEnabledAt }, initialKey: seed.key };
};

export interface PopulateRowsOptions {
  readonly viewRows: readonly ActiveHookRow[];
  readonly solid: SolidRuntime;
  readonly theme: SidebarTheme;
  readonly root: unknown;
  readonly rows: Map<string, SidebarRowState>;
  readonly colors: Map<string, string>;
  readonly sessionStates: Map<string, HookRunState>;
  readonly isInteractive: boolean;
  readonly isDisposed: () => boolean;
  readonly onShowLogs: (row: ActiveHookRow, theme: SidebarTheme) => void;
  readonly onRowHover: () => void;
  readonly onRowToggle?: (row: ActiveHookRow, shouldDisable: boolean) => void;
  readonly initialDisabled?: ReadonlySet<string>;
}

export const populateSidebarRows = (options: PopulateRowsOptions): void => {
  const { viewRows, solid, theme, root, rows, colors, sessionStates } = options;
  if (viewRows.length === 0) {
    solid.insert(root, txt({ solid, content: EMPTY_HOOKS_NAME, foreground: theme.textMuted }));
    return;
  }
  for (const row of viewRows) {
    const initialStatus = sessionStates.get(row.event);
    const rowResult = createSidebarRow({
      solid,
      theme,
      row,
      initialStatus,
      isInteractive: options.isInteractive,
      isDisposed: options.isDisposed,
      onShowLogs: options.onShowLogs,
      onRowHover: options.onRowHover,
      onRowToggle: options.onRowToggle,
      initialDisabled: options.initialDisabled,
    });
    solid.insert(root, rowResult.line);
    rows.set(row.event, rowResult.nodes);
    colors.set(row.event, rowResult.initialKey);
  }
};
