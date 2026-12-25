import type { ElementCreationOptions, SolidRuntime, TextCreationOptions } from '../types/tui/tui-types.js';

export const EMPTY_HOOKS_NAME = '(none)';
export const SHOW_LOGS_LABEL = 'Show logs';
export const DISABLE_ACTION = 'Disable';
export const ENABLE_ACTION = 'Enable';
export const SOLID_ORB = '•';
export const HOLLOW_ORB = '○';
export const DISABLED_LABEL = 'Disabled';
export const BUTTONS_INDENT = '  ';

export const createElementNode = (options: ElementCreationOptions): unknown => {
  const { solid, tag, properties = {}, children = [] } = options;
  const node = solid.createElement(tag);
  for (const [propertyKey, propertyValue] of Object.entries(properties)) {
    if (propertyValue !== undefined) {
      try {
        solid.setProp(node, propertyKey, propertyValue);
      } catch {
        // ignore setProp error
      }
    }
  }
  for (const child of children) {
    if (child !== undefined) {
      solid.insert(node, child);
    }
  }
  return node;
};

export const createTextNode = (options: TextCreationOptions): unknown => {
  const { solid, content, foreground, extra = {} } = options;
  return createElementNode({ solid, tag: 'text', properties: { fg: foreground, content, ...extra } });
};

export { createTextNode as txt };

const resolveCleanupFunction = async (
  runtime: Partial<SolidRuntime>,
  importSolidJs: () => Promise<unknown>,
): Promise<((cleanupFunction: () => void) => void) | undefined> => {
  if (typeof runtime.onCleanup === 'function') {
    return runtime.onCleanup;
  }
  try {
    const solidJs = (await importSolidJs()) as { onCleanup?: (cleanupFunction: () => void) => void };
    return typeof solidJs.onCleanup === 'function' ? solidJs.onCleanup : undefined;
  } catch {
    return undefined;
  }
};

export const loadSolidRuntime = async (
  importSolid: () => Promise<unknown> = () => import('@opentui/solid'),
  importSolidJs: () => Promise<unknown> = () => import('solid-js'),
): Promise<SolidRuntime | null> => {
  try {
    const runtime = (await importSolid()) as Partial<SolidRuntime>;
    const onCleanup = await resolveCleanupFunction(runtime, importSolidJs);

    const isCompleteRuntime =
      typeof runtime.createElement === 'function' && typeof runtime.insert === 'function' && typeof runtime.setProp === 'function';

    if (!isCompleteRuntime) {
      return JSON.parse('null') as null;
    }

    return {
      createElement: runtime.createElement,
      insert: runtime.insert,
      setProp: runtime.setProp,
      ...(onCleanup && { onCleanup }),
    };
  } catch (error) {
    console.warn('[owflow] Failed to import @opentui/solid', error);
    return JSON.parse('null') as null;
  }
};
