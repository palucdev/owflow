import { beforeEach, describe, expect, test } from 'bun:test';
import { guardAgainstDestructiveActions, type GuardContext } from '../../../hooks/internal/before-tool.js';
import { HookFailureTracker } from '../../../hooks/runtime/hook-failure-tracker.js';

const defaultInput = {
  tool: 'bash',
  sessionID: 'session-1',
  callID: 'call-1',
};

const WHITELIST = ['task-group-implementer', 'test-suite-runner', 'e2e-test-verifier', 'user-docs-generator', 'docs-operator'];

const destructiveCommands = [
  'git stash',
  'git reset --hard',
  'git reset --hard HEAD~1',
  'git reset origin/main --hard',
  'git reset HEAD~1 --hard',
  'git checkout -- .',
  'git checkout .',
  'git clean -fd',
  'git push --force origin main',
  'git push -f origin main',
  'git push --force-with-lease origin main',
  'git push origin +main',
  'rm -rf dist',
  'rm -fr temp',
  'rm -r -f temp',
  'rm -f -r temp',
  'rm --recursive --force temp',
  'rm --force --recursive temp',
];

describe('guardAgainstDestructiveActions (allowed commands)', () => {
  test("should do nothing if tool is not 'bash'", async () => {
    const input = { ...defaultInput, tool: 'write_file' };
    const output = { args: { command: 'rm -rf /' } };
    const map = new Map<string, string>([['session-1', 'main']]);

    await expect(guardAgainstDestructiveActions(input, output, map)).resolves.toBeUndefined();
  });

  test('should allow safe bash commands for non-whitelisted agents', async () => {
    const safeCommands = ['git status', 'git push origin main', 'rm file.txt', 'rm -f file.txt', 'rm -r dir'];
    const map = new Map<string, string>([['session-1', 'main']]);

    for (const command of safeCommands) {
      const output = { args: { command: command } };
      await expect(guardAgainstDestructiveActions(defaultInput, output, map)).resolves.toBeUndefined();
    }
  });

  test('should allow safe bash commands when command or args is empty/undefined', async () => {
    const map = new Map<string, string>([['session-1', 'main']]);

    await expect(guardAgainstDestructiveActions(defaultInput, { args: {} }, map)).resolves.toBeUndefined();

    await expect(guardAgainstDestructiveActions(defaultInput, { args: undefined }, map)).resolves.toBeUndefined();
  });

  test('should allow destructive bash commands for whitelisted agents', async () => {
    const output = { args: { command: 'git reset --hard HEAD' } };

    for (const agentName of WHITELIST) {
      const map = new Map<string, string>([['session-1', agentName]]);
      await expect(guardAgainstDestructiveActions(defaultInput, output, map)).resolves.toBeUndefined();
    }
  });
});

interface GuardHarness {
  readonly tracker: HookFailureTracker;
  readonly endedSessions: string[];
}

const createGuardHarness = (): GuardHarness => ({ tracker: new HookFailureTracker(), endedSessions: [] });

const guardContext = (harness: GuardHarness, options?: { command?: string; sessionID?: string; agentName?: string }): GuardContext => {
  const sessionID = options?.sessionID ?? 'session-1';
  return {
    input: { tool: 'bash', sessionID },
    output: { args: { command: options?.command ?? 'git reset --hard' } },
    agentBySessionMap: new Map<string, string>([[sessionID, options?.agentName ?? 'main']]),
    failureTracker: harness.tracker,
    endSession: (sessionID_) => {
      harness.endedSessions.push(sessionID_);
    },
  };
};

describe('guardAgainstDestructiveActions (escalation)', () => {
  let harness: GuardHarness;

  beforeEach(() => {
    harness = createGuardHarness();
  });

  test('should hint on attempts 1-2, then abort the session on attempt 3', async () => {
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow(
      'Blocked: destructive command not permitted for agent "main" (attempt 1/3). Hint: Destructive commands like git reset --hard, git stash, and rm -rf are prohibited. Inspect files or ask the user instead.',
    );
    expect(harness.endedSessions).toEqual([]);

    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow(
      'Blocked: destructive command not permitted for agent "main" (attempt 2/3). Hint: Destructive commands like git reset --hard, git stash, and rm -rf are prohibited. Inspect files or ask the user instead.',
    );
    expect(harness.endedSessions).toEqual([]);

    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow(
      'Blocked: destructive command attempted 3 times for agent "main". CRITICAL: Halting conversation to prevent repository corruption. Hint: Ask the user for manual intervention.',
    );
    expect(harness.endedSessions).toEqual(['session-1']);
  });

  test('should reset the guard counter after a safe bash command', async () => {
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 1/3)');
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 2/3)');

    await expect(guardAgainstDestructiveActions(guardContext(harness, { command: 'git status' }))).resolves.toBeUndefined();

    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 1/3)');
    expect(harness.endedSessions).toEqual([]);
  });
});

describe('guardAgainstDestructiveActions (escalation isolation)', () => {
  let harness: GuardHarness;

  beforeEach(() => {
    harness = createGuardHarness();
  });

  test('should keep guard counters isolated per session', async () => {
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 1/3)');
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 2/3)');

    await expect(guardAgainstDestructiveActions(guardContext(harness, { sessionID: 'session-2' }))).rejects.toThrow(
      'Blocked: destructive command not permitted for agent "main" (attempt 1/3)',
    );
    expect(harness.endedSessions).toEqual([]);
  });

  test('should not reset the guard counter when a chat.message turn clears the wrapper tracker', async () => {
    // A chat.message turn clears the WRAPPER's persistent tracker (Slice 4);
    // the guard owns a dedicated instance, so its budget survives user turns.
    const wrapperTracker = new HookFailureTracker();
    wrapperTracker.recordFailure({ event: 'tool.execute.before', checkKey: 'tool-execute-after', sessionID: 'session-1' });
    wrapperTracker.clearSession('session-1');

    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 1/3)');
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 2/3)');

    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow(
      'Blocked: destructive command attempted 3 times for agent "main". CRITICAL: Halting conversation to prevent repository corruption.',
    );
    expect(harness.endedSessions).toEqual(['session-1']);
  });

  test('should leave the guard counter untouched for whitelisted agents and non-bash tools', async () => {
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 1/3)');
    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('(attempt 2/3)');

    await expect(guardAgainstDestructiveActions(guardContext(harness, { agentName: 'task-group-implementer' }))).resolves.toBeUndefined();
    const nonBashContext: GuardContext = { ...guardContext(harness), input: { tool: 'write_file', sessionID: 'session-1' } };
    await expect(guardAgainstDestructiveActions(nonBashContext)).resolves.toBeUndefined();

    await expect(guardAgainstDestructiveActions(guardContext(harness))).rejects.toThrow('attempted 3 times');
    expect(harness.endedSessions).toEqual(['session-1']);
  });

  test('should block every destructive command as attempt 1 when no tracker is provided', async () => {
    const map = new Map<string, string>();
    await expect(guardAgainstDestructiveActions(defaultInput, { args: { command: 'git stash' } }, map)).rejects.toThrow('(attempt 1/3)');
    await expect(guardAgainstDestructiveActions(defaultInput, { args: { command: 'rm -rf dist' } }, map)).rejects.toThrow('(attempt 1/3)');
  });
});

describe('guardAgainstDestructiveActions (blocking destructive commands)', () => {
  test.each(destructiveCommands)('should block destructive command: %s', async (command) => {
    const output = { args: { command: command } };
    const map = new Map<string, string>([['session-1', 'main']]);

    await expect(guardAgainstDestructiveActions(defaultInput, output, map)).rejects.toThrow(
      'Blocked: destructive command not permitted for agent "main"',
    );
  });

  test("should use session mapping agent name or default to 'main' in error message", async () => {
    const output = { args: { command: 'git stash' } };

    // Mapped agent
    const mapWithAgent = new Map<string, string>([['session-1', 'codebase-analyzer']]);
    await expect(guardAgainstDestructiveActions(defaultInput, output, mapWithAgent)).rejects.toThrow(
      'Blocked: destructive command not permitted for agent "codebase-analyzer"',
    );

    // Unmapped session defaults to "main"
    const emptyMap = new Map<string, string>();
    await expect(guardAgainstDestructiveActions(defaultInput, output, emptyMap)).rejects.toThrow(
      'Blocked: destructive command not permitted for agent "main"',
    );
  });
});
