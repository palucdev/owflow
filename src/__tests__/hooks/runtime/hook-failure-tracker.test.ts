import { describe, expect, test } from 'bun:test';
import { HookFailureTracker } from '../../../hooks/runtime/hook-failure-tracker.js';
import { HookEventName } from '../../../types/hook-types.js';

const EXPECTED_REPEAT_COUNT = 2;

describe('hook-failure-tracker (per-session failure counting)', () => {
  test('recordFailure increments per event/check/session key and getCount reports the count', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: 'ses_1' };

    expect(tracker.recordFailure(entry)).toBe(1);
    expect(tracker.recordFailure(entry)).toBe(EXPECTED_REPEAT_COUNT);
    expect(tracker.getCount(entry)).toBe(EXPECTED_REPEAT_COUNT);
    expect(tracker.getCount({ event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: 'ses_2' })).toBe(0);
    expect(tracker.getCount({ event: HookEventName.ChatMessage, checkKey: '/a.sh', sessionID: 'ses_1' })).toBe(0);
  });

  test('positional args and entry objects resolve the same key; missing sessionID defaults to global', () => {
    const tracker = new HookFailureTracker();

    tracker.recordFailure({ event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: 'ses_1' });
    expect(tracker.getCount({ event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: 'ses_1' })).toBe(1);

    // Empty or undefined sessionID falls back to the global bucket
    tracker.recordFailure({ event: HookEventName.ToolExecuteBefore, checkKey: '/b.sh', sessionID: '' });
    tracker.recordFailure({ event: HookEventName.ToolExecuteBefore, checkKey: '/b.sh', sessionID: undefined });
    expect(tracker.getCount({ event: HookEventName.ToolExecuteBefore, checkKey: '/b.sh' })).toBe(EXPECTED_REPEAT_COUNT);
    expect(tracker.getCount({ event: HookEventName.ToolExecuteBefore, checkKey: '/b.sh', sessionID: 'ses_9' })).toBe(0);
  });

  test('recordSuccess resets the counter and clear() resets all keys', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.Config, checkKey: '/c.sh', sessionID: 'ses_1' };

    tracker.recordFailure(entry);
    tracker.recordFailure(entry);
    expect(tracker.getCount(entry)).toBe(EXPECTED_REPEAT_COUNT);

    tracker.recordSuccess(entry);
    expect(tracker.getCount(entry)).toBe(0);

    tracker.recordFailure(entry);
    tracker.clear();
    expect(tracker.getCount(entry)).toBe(0);
  });
});

describe('hook-failure-tracker (clearSession scoping)', () => {
  test('clearSession clears only the target session; sibling sessions and global entries survive', () => {
    const tracker = new HookFailureTracker();
    const firstSession = { event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: 'ses_1' };
    const firstSessionOtherHook = { event: HookEventName.ToolExecuteAfter, checkKey: '/b.sh', sessionID: 'ses_1' };
    const siblingSession = { event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: 'ses_2' };
    const globalEntry = { event: HookEventName.ToolExecuteBefore, checkKey: '/a.sh', sessionID: undefined };

    tracker.recordFailure(firstSession);
    tracker.recordFailure(firstSession);
    tracker.recordFailure(firstSessionOtherHook, 'first hint');
    tracker.recordFailure(siblingSession);
    tracker.recordFailure(globalEntry);

    tracker.clearSession('ses_1');

    expect(tracker.getCount(firstSession)).toBe(0);
    expect(tracker.getCount(firstSessionOtherHook)).toBe(0);
    expect(tracker.getLastHint(firstSessionOtherHook)).toBeUndefined();
    expect(tracker.getCount(siblingSession)).toBe(1);
    expect(tracker.getCount(globalEntry)).toBe(1);
  });

  test('clearSession is a no-op for unknown or empty sessionIDs', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.Config, checkKey: '/c.sh', sessionID: 'ses_1' };
    const globalEntry = { event: HookEventName.Config, checkKey: '/c.sh', sessionID: undefined };

    tracker.recordFailure(entry);
    tracker.recordFailure(globalEntry);

    tracker.clearSession('ses_unknown');
    tracker.clearSession('');

    expect(tracker.getCount(entry)).toBe(1);
    expect(tracker.getCount(globalEntry)).toBe(1);
  });
});

describe('hook-failure-tracker (lastHint tracking)', () => {
  test('recordFailure stores the latest agent-facing hint and getLastHint retrieves it', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.ToolExecuteAfter, checkKey: '/lint.sh', sessionID: 'ses_1' };

    tracker.recordFailure(entry, 'fix the reported lint issues');
    expect(tracker.getLastHint(entry)).toBe('fix the reported lint issues');

    tracker.recordFailure(entry, 'fix the reported lint issues again');
    expect(tracker.getCount(entry)).toBe(EXPECTED_REPEAT_COUNT);
    expect(tracker.getLastHint(entry)).toBe('fix the reported lint issues again');
  });

  test('recordFailure without a hint preserves the previous hint', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.ToolExecuteAfter, checkKey: '/lint.sh', sessionID: 'ses_1' };

    tracker.recordFailure(entry, 'keep this hint');
    tracker.recordFailure(entry);
    expect(tracker.getCount(entry)).toBe(EXPECTED_REPEAT_COUNT);
    expect(tracker.getLastHint(entry)).toBe('keep this hint');
  });

  test('recordSuccess and clearSession drop the stored hint with the counter', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.ToolExecuteAfter, checkKey: '/lint.sh', sessionID: 'ses_1' };

    tracker.recordFailure(entry, 'hinted');
    tracker.recordSuccess(entry);
    expect(tracker.getCount(entry)).toBe(0);
    expect(tracker.getLastHint(entry)).toBeUndefined();

    tracker.recordFailure(entry, 'hinted again');
    tracker.clearSession('ses_1');
    expect(tracker.getLastHint(entry)).toBeUndefined();
  });

  test('hints are tracked per event/check/session key', () => {
    const tracker = new HookFailureTracker();
    const entry = { event: HookEventName.ToolExecuteAfter, checkKey: '/lint.sh', sessionID: 'ses_1' };
    const siblingSession = { event: HookEventName.ToolExecuteAfter, checkKey: '/lint.sh', sessionID: 'ses_2' };

    tracker.recordFailure(entry, 'first session hint');
    tracker.recordFailure(siblingSession, 'second session hint');
    expect(tracker.getLastHint(entry)).toBe('first session hint');
    expect(tracker.getLastHint(siblingSession)).toBe('second session hint');
  });
});
