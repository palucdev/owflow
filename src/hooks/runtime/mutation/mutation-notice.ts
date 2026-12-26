import type { MutableHookEvent } from '../../../types/hook-mutation-types.js';

const MUTABLE_EVENT_NAMES = new Set<string>([
  'chat.message',
  'chat.params',
  'chat.headers',
  'command.execute.before',
  'tool.definition',
  'tool.execute.before',
  'tool.execute.after',
  'shell.env',
]);

export const isMutableHookEvent = (event: string): event is MutableHookEvent => MUTABLE_EVENT_NAMES.has(event);

export const buildMutationNotice = (hookName: string, hint: string): string => `[${hookName}]: Hint: ${hint.trim()}`;
