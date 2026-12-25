import type { EventName, HookRunState, HookRuntimeEntry } from '../hook-types.js';
import type { SolidRuntime } from './tui-types.js';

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

export interface UpdateContext {
  readonly rows: ReadonlyMap<string, SidebarRowState>;
  readonly colors: Map<string, string>;
  readonly sessionStates: Map<string, HookRunState>;
  readonly solid: SolidRuntime;
  readonly theme: SidebarTheme;
  readonly notBefore: number;
  readonly sessionID?: string;
  readonly isDisposed: () => boolean;
}

export interface SessionMatchOptions {
  readonly sessionID?: string;
  readonly notBefore: number;
}

export interface SidebarTheme {
  readonly text: unknown;
  readonly textMuted: unknown;
  readonly primary: unknown;
  readonly selectedListItemText: unknown;
  readonly backgroundElement: unknown;
  readonly warning: unknown;
  readonly success: unknown;
  readonly error: unknown;
}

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

export interface SidebarRowSeed {
  readonly status: HookRunState | undefined;
  readonly key: string;
  readonly label: string;
  readonly orbContent: string;
  readonly orbForeground: unknown;
  readonly toggleContent: string;
}

export interface PopulateSidebarRowsOptions {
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

export interface DisposalState {
  readonly isDisposed: () => boolean;
  readonly dispose: () => void;
}

export interface SameScopeEchoOptions {
  readonly status: HookRunState | undefined;
  readonly nodes: SidebarRowState;
  readonly entry: HookRuntimeEntry | undefined;
  readonly sessionID: string | undefined;
}

export interface ActiveHookRow {
  readonly name: string;
  readonly event: EventName;
}

export interface ActiveHooksView {
  readonly title: string;
  readonly rows: readonly ActiveHookRow[];
}

export interface StaleEntryOptions {
  readonly nodes: SidebarRowState;
  readonly entry: HookRuntimeEntry | undefined;
}
