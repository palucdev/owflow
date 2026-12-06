import { colorForStatus, statusLabelFor, type ActiveHookRow } from './hooks-presenter.js';
import { createElementNode, txt, type SidebarTheme, type SolidRuntime } from './primitives.js';
import { HookRunState } from '../types/hook-types.js';

const EMPTY_HOOKS_NAME = '(none)';
const OPEN_HINT = '›';
const CHECKED_GLYPH = '[x]';
export const UNCHECKED_GLYPH = '[ ]';
const SOLID_ORB = '•';
export const HOLLOW_ORB = '○';
const DISABLED_LABEL = 'Disabled';

export interface SidebarCheckboxEvent {
  stopPropagation(): void;
}

export interface SidebarRowState {
  readonly orb: unknown;
  readonly label: unknown;
  readonly checkbox: unknown;
  readonly disable: { current: boolean };
  readonly stash: { current: string };
}

export interface SidebarRowOptions {
  readonly solid: SolidRuntime;
  readonly theme: SidebarTheme;
  readonly row: ActiveHookRow;
  readonly initialStatus?: HookRunState;
  readonly isInteractive: boolean;
  readonly isDisposed: () => boolean;
  readonly onRowClick: (row: ActiveHookRow, theme: SidebarTheme) => void;
  readonly onRowHover: () => void;
  readonly onRowToggle?: (row: ActiveHookRow, shouldDisable: boolean) => void;
  readonly initialDisabled?: ReadonlySet<string>;
}

export interface SidebarRowResult {
  readonly line: unknown;
  readonly nodes: SidebarRowState;
  readonly initialKey: string;
}

const buildInteractiveRowHandlers = (
  options: SidebarRowOptions,
  nodes: { readonly getLine: () => unknown; readonly name: unknown; readonly hint: unknown },
) => {
  if (!options.isInteractive) {
    return {};
  }
  return {
    onMouseUp: () => {
      if (!options.isDisposed()) {
        options.onRowClick(options.row, options.theme);
      }
    },
    onMouseOver: () => {
      if (options.isDisposed()) {
        return;
      }
      options.solid.setProp(nodes.getLine(), 'backgroundColor', options.theme.backgroundElement);
      options.solid.setProp(nodes.name, 'fg', options.theme.primary);
      options.solid.setProp(nodes.hint, 'fg', options.theme.primary);
      options.onRowHover();
    },
    onMouseOut: () => {
      if (options.isDisposed()) {
        return;
      }
      options.solid.setProp(nodes.getLine(), 'backgroundColor', undefined);
      options.solid.setProp(nodes.name, 'fg', options.theme.text);
      options.solid.setProp(nodes.hint, 'fg', options.theme.textMuted);
      options.onRowHover();
    },
  };
};

interface CheckboxHandlerContext {
  readonly checkbox: unknown;
  readonly orb: unknown;
  readonly label: unknown;
  readonly disable: { current: boolean };
  readonly stash: { current: string };
}

const buildCheckboxHandlers = (options: SidebarRowOptions, context: CheckboxHandlerContext) => {
  if (!options.isInteractive) {
    return {};
  }
  const { solid } = options;
  return {
    // CR6: stopPropagation is mandatory — without it every toggle also opens the
    // row's log popup (OpenTUI mouse events bubble to the row handler).
    onMouseUp: (event?: SidebarCheckboxEvent) => {
      event?.stopPropagation?.();
      if (options.isDisposed()) {
        return;
      }
      const shouldDisable = !context.disable.current;
      context.disable.current = shouldDisable;
      // D2: direct prop mutation bypasses the colors dedup map so the next stale
      // snapshot re-delivery stays a dedup no-op instead of clobbering the flip.
      solid.setProp(context.checkbox, 'content', shouldDisable ? UNCHECKED_GLYPH : CHECKED_GLYPH);
      solid.setProp(context.orb, 'content', shouldDisable ? HOLLOW_ORB : SOLID_ORB);
      solid.setProp(context.label, 'content', shouldDisable ? DISABLED_LABEL : context.stash.current);
      options.onRowToggle?.(options.row, shouldDisable);
    },
  };
};

export const createSidebarRow = (options: SidebarRowOptions): SidebarRowResult => {
  const { solid, theme, row, initialStatus, isInteractive } = options;
  const initialKey = initialStatus ?? 'idle';
  const isDisabledInitially = options.initialDisabled?.has(row.name) ?? false;
  const disable: { current: boolean } = { current: isDisabledInitially };
  // The stash mirrors the last real run-truth label so re-enable restores it;
  // DISABLED transitions never write it (M-1). A DISABLED-seeded render must not
  // poison it either: the pre-disable label is unknown at a fresh render, so a
  // re-enable restores the default Idle label, never a stashed 'Disabled'.
  const stash: { current: string } = {
    current: statusLabelFor(initialStatus === HookRunState.DISABLED ? undefined : initialStatus),
  };
  const orb = txt({
    solid,
    content: isDisabledInitially ? HOLLOW_ORB : SOLID_ORB,
    foreground: colorForStatus(initialStatus, theme),
    extra: { flexShrink: 0 },
  });
  const name = txt({ solid, content: row.name, foreground: theme.text });
  const checkboxLabel = txt({
    solid,
    content: isDisabledInitially ? UNCHECKED_GLYPH : CHECKED_GLYPH,
    foreground: theme.textMuted,
    extra: { flexShrink: 0 },
  });
  const label = txt({ solid, content: statusLabelFor(initialStatus), foreground: theme.textMuted });
  const hint = isInteractive ? txt({ solid, content: OPEN_HINT, foreground: theme.textMuted, extra: { flexShrink: 0 } }) : undefined;

  const lineReference: { current: unknown } = { current: undefined };
  const handlers = buildInteractiveRowHandlers(options, {
    getLine: () => lineReference.current,
    name,
    hint,
  });
  const checkboxHandlers = buildCheckboxHandlers(options, { checkbox: checkboxLabel, orb, label, disable, stash });

  // The checkbox is a second nested clickable (the createShowLogsButton
  // precedent): its own onMouseUp + stopPropagation keeps the row's own
  // click-to-logs handler intact (CR6/SC4).
  const checkbox = createElementNode({
    solid,
    tag: 'box',
    properties: { flexShrink: 0, ...checkboxHandlers },
    children: [checkboxLabel],
  });

  const lineNode = createElementNode({
    solid,
    tag: 'box',
    properties: {
      flexDirection: 'row',
      gap: 1,
      ...handlers,
    },
    children: [orb, name, checkbox, label, hint],
  });
  lineReference.current = lineNode;

  return { line: lineNode, nodes: { orb, label, checkbox: checkboxLabel, disable, stash }, initialKey };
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
  readonly onRowClick: (row: ActiveHookRow, theme: SidebarTheme) => void;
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
      onRowClick: options.onRowClick,
      onRowHover: options.onRowHover,
      onRowToggle: options.onRowToggle,
      initialDisabled: options.initialDisabled,
    });
    solid.insert(root, rowResult.line);
    rows.set(row.event, rowResult.nodes);
    colors.set(row.event, rowResult.initialKey);
  }
};
