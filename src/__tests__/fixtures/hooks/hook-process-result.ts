import type { HookProcessResult } from '../../../hooks/runtime/process-executor.js';

const NULL_VALUE: null = JSON.parse('null');

// Satisfies the full HookProcessResult shape so escalation wiring tests can
// drive the executor without spawning a real process.
export const makeHookProcessResult = (overrides: Partial<HookProcessResult> = {}): HookProcessResult => ({
  startedAt: 0,
  finishedAt: 0,
  durationMs: 0,
  isOk: true,
  ok: true,
  isTimedOut: false,
  timedOut: false,
  exitCode: 0 as number | null,
  signal: NULL_VALUE as string | null,
  rawStdout: '',
  rawStderr: '',
  ...overrides,
});
