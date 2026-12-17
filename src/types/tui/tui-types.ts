import type { TuiPluginApi } from '@opencode-ai/plugin/tui';
import type { EventName, HookRuntimeEntry } from '../hook-types.js';
import type { ActiveHookRow, ActiveHooksView, SidebarRenderHandle, SidebarTheme } from './sidebar-types.js';

export interface SolidRuntime {
  readonly createElement: (tag: string) => unknown;
  readonly insert: (parent: unknown, child: unknown) => unknown;
  readonly setProp: (node: unknown, ...nameAndValue: [string, unknown]) => unknown;
  readonly onCleanup?: (cleanupFunction: () => void) => void;
}

export type SolidElement = ReturnType<TuiPluginApi['ui']['Dialog']>;

export interface ElementCreationOptions {
  readonly solid: SolidRuntime;
  readonly tag: string;
  readonly properties?: Record<string, unknown>;
  readonly children?: readonly unknown[];
}

export interface ToggleHandlerContext {
  readonly toggle: unknown;
  readonly orb: unknown;
  readonly label: unknown;
  readonly disable: { current: boolean };
  readonly reEnabledAt: { current: number };
}

export interface DisableEntryOptions {
  readonly file: string;
  readonly stem: string;
  readonly scope: string;
}

export interface DisabledStemsOptions {
  readonly file: string;
  readonly scope: string;
}

export interface ActiveDialogHandle {
  readonly event: EventName;
  readonly row: ActiveHookRow;
  readonly notBefore: number;
  readonly sessionID?: string;
  readonly dispose: () => void;
}

export interface ResolveSessionRecordsOptions {
  readonly logFile: string;
  readonly row: ActiveHookRow;
  readonly notBefore: number;
  readonly sessionID?: string;
  readonly statusFile?: string;
  readonly fallbackEntry?: HookRuntimeEntry;
}

export interface TextCreationOptions {
  readonly solid: SolidRuntime;
  readonly content: string;
  readonly foreground?: unknown;
  readonly extra?: Record<string, unknown>;
}

export interface StatusPollingOptions {
  readonly api: TuiPluginApi;
  readonly statusFile: string;
  readonly handles: SidebarRenderHandle[];
  readonly statusContainer: { current: Map<string, HookRuntimeEntry> };
}

export interface HeaderOptions {
  readonly solid: SolidRuntime;
  readonly titleText: string;
  readonly theme: SidebarTheme;
  readonly onClose: () => void;
}

export interface SlotHandlerContext {
  readonly api: TuiPluginApi;
  readonly solid: SolidRuntime;
  readonly directory: string;
  readonly view: ActiveHooksView;
  readonly statusFile: string;
  readonly disableFile: string;
  readonly isPollingEnabled: boolean;
  readonly handles: SidebarRenderHandle[];
  readonly statusContainer: { current: Map<string, HookRuntimeEntry> };
  readonly sessionEpochs: Map<string, number>;
}
