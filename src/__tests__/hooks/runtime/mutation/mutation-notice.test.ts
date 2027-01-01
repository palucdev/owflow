import { describe, expect, test } from 'bun:test';
import { buildMutationNotice, isMutableHookEvent } from '../../../../hooks/runtime/mutation/mutation-protocol.js';
import { HookEventName, HostEventName } from '../../../../types/hook-types.js';

const MUTABLE_EVENT_NAMES: readonly string[] = [
  'chat.message',
  'chat.params',
  'chat.headers',
  'command.execute.before',
  'tool.definition',
  'tool.execute.before',
  'tool.execute.after',
  'shell.env',
];
const EXPECTED_MUTABLE_EVENT_COUNT = 8;

describe('mutation-notice (isMutableHookEvent)', () => {
  test('recognizes exactly the eight stable mutable hooks', () => {
    expect(MUTABLE_EVENT_NAMES).toHaveLength(EXPECTED_MUTABLE_EVENT_COUNT);
    for (const event of MUTABLE_EVENT_NAMES) {
      expect(isMutableHookEvent(event)).toBe(true);
    }
    expect(isMutableHookEvent(HookEventName.ToolExecuteAfter)).toBe(true);
  });

  test('rejects config, event, and dispose lifecycle names', () => {
    expect(isMutableHookEvent('config')).toBe(false);
    expect(isMutableHookEvent('event')).toBe(false);
    expect(isMutableHookEvent('dispose')).toBe(false);
    expect(isMutableHookEvent(HookEventName.Config)).toBe(false);
  });

  test('rejects host events and experimental names', () => {
    expect(isMutableHookEvent('session.idle')).toBe(false);
    expect(isMutableHookEvent(HostEventName.FileEdited)).toBe(false);
    expect(isMutableHookEvent(HookEventName.ExperimentalSessionCompacting)).toBe(false);
    expect(isMutableHookEvent(HookEventName.ExperimentalTextComplete)).toBe(false);
    expect(isMutableHookEvent('experimental.chat.messages.transform')).toBe(false);
  });
});

describe('mutation-notice (buildMutationNotice)', () => {
  test('produces exactly [<hook-name>]: Hint: <text>', () => {
    expect(buildMutationNotice('tool-execute-after', 'Remove unused imports before re-running.')).toBe(
      '[tool-execute-after]: Hint: Remove unused imports before re-running.',
    );
  });

  test('trims surrounding whitespace from the hint text', () => {
    expect(buildMutationNotice('chat-message', '  trimmed  ')).toBe('[chat-message]: Hint: trimmed');
  });
});
