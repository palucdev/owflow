import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import HooksWrapper from '../../hooks/hooks-wrapper.js';
import { HookEventName } from '../../types/hook-types.js';
import { EXECUTABLE_MODE } from '../fixtures/hooks/hooks-wrapper-fixtures.js';
import { removeScratchDirectory } from '../fixtures/hooks/scratch-cleanup.js';

const REPO_ROOT = process.cwd();
const SCRATCH_ROOT = path.join(REPO_ROOT, '.test-scratch', 'hook-scripts');
const WORKSPACE_ROOT = path.join(SCRATCH_ROOT, 'workspace');
const BEFORE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'tool-execute-before.js');
const AFTER_SCRIPT = path.join(REPO_ROOT, 'scripts', 'tool-execute-after.js');
const LINTING_TARGET = path.join(WORKSPACE_ROOT, 'lint-target.cjs');
const CLEAN_TARGET = path.join(WORKSPACE_ROOT, 'lint-clean.cjs');
const INELIGIBLE_TARGET = path.join(WORKSPACE_ROOT, 'notes.txt');
const DEFAULT_MAX_ATTEMPTS = 3;
const SECOND_SOFT_ATTEMPT = 2;
// Keeps the post-reset failure outside the circuit breaker's rapid-failure window.
const ESCALATION_GAP_MS = 600;
// Real ESLint runs dominate these tests; the default 5s per-test budget is not enough.
const ESLINT_TEST_TIMEOUT_MS = 60_000;
const GUARD_SOFT_BLOCK = 'Blocked: Modifying eslint.config.mjs is forbidden (attempt 1/3).';
const MINIMAL_ESLINT_CONFIG = "export default [{ rules: { 'no-var': 'error' } }];\n";
const LINTING_SOURCE = 'var target = 1;\n';
const CLEAN_SOURCE = 'const clean = true;\nmodule.exports = clean;\n';
const INELIGIBLE_SOURCE = 'not a lintable source file\n';

const copyRepositoryHook = (name: string): void => {
  const source = fs.readFileSync(path.join(REPO_ROOT, '.owflow', 'hooks', name), 'utf8');
  const filePath = path.join(WORKSPACE_ROOT, '.owflow', 'hooks', name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, source, { mode: EXECUTABLE_MODE });
};

// The dogfooding layout this repository itself uses: the tool hook wrappers
// from .owflow/hooks resolve their companion scripts through a scripts/
// symlink, while a minimal no-import eslint config keeps lint runs hermetic
// (local node_modules, no project service, no network access).
const prepareWorkspace = (): void => {
  fs.rmSync(SCRATCH_ROOT, { recursive: true, force: true });
  fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
  fs.writeFileSync(path.join(WORKSPACE_ROOT, 'eslint.config.mjs'), MINIMAL_ESLINT_CONFIG);
  fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(WORKSPACE_ROOT, 'node_modules'), 'dir');
  fs.symlinkSync(path.join(REPO_ROOT, 'scripts'), path.join(WORKSPACE_ROOT, 'scripts'), 'dir');
  fs.writeFileSync(LINTING_TARGET, LINTING_SOURCE);
  fs.writeFileSync(CLEAN_TARGET, CLEAN_SOURCE);
  fs.writeFileSync(INELIGIBLE_TARGET, INELIGIBLE_SOURCE);
  copyRepositoryHook('tool-execute-before.sh');
  copyRepositoryHook('tool-execute-after.sh');
};

prepareWorkspace();

afterAll(() => {
  removeScratchDirectory(SCRATCH_ROOT);
});

interface SpawnRequest {
  readonly script: string;
  readonly stdin: string;
  readonly cwd?: string;
}

interface SpawnOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const spawnScript = async (request: SpawnRequest): Promise<SpawnOutcome> => {
  const proc = Bun.spawn(['bun', request.script], {
    cwd: request.cwd ?? REPO_ROOT,
    stdin: Buffer.from(request.stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { exitCode, stdout, stderr };
};

// The scripts consume the owflow block and the tool context of the dispatcher
// stdin payload (payload-builder shape); event and session are inert here.
const buildPayload = (context: Record<string, unknown>, owflow?: Record<string, unknown>): string =>
  JSON.stringify({ ...(owflow && { owflow }), context });

// The repo hook scripts are stateless consumers of the payload contract: they
// must never write their pre-slice /tmp state files again.
const SCRIPT_STATE_FILE_PATTERN = /^owflow-(guard|lint)-state-/;

const listScriptStateFiles = (): readonly string[] => fs.readdirSync(os.tmpdir()).filter((name) => SCRIPT_STATE_FILE_PATTERN.test(name));

const SCRIPT_STATE_BASELINE = new Set(listScriptStateFiles());

const expectNoScriptStateFiles = (): void => {
  expect(listScriptStateFiles().filter((name) => !SCRIPT_STATE_BASELINE.has(name))).toEqual([]);
};

describe('tool-execute-before.js (stateless payload contract)', () => {
  test('approves benign invocations and read-only access to the config', async () => {
    const benign = await spawnScript({
      script: BEFORE_SCRIPT,
      stdin: buildPayload({ tool: 'edit', args: { filePath: 'src/index.ts' } }, { attempt: 1, maxAttempts: DEFAULT_MAX_ATTEMPTS }),
    });
    expect(benign.exitCode).toBe(0);
    expect(JSON.parse(benign.stdout)).toEqual({ decision: 'approve' });

    const readOnly = await spawnScript({ script: BEFORE_SCRIPT, stdin: buildPayload({ tool: 'read', args: { filePath: 'eslint.config.mjs' } }) });
    expect(readOnly.exitCode).toBe(0);
    expect(JSON.parse(readOnly.stdout)).toEqual({ decision: 'approve' });
    expectNoScriptStateFiles();
  });

  test('blocks config modification echoing the payload attempt label', async () => {
    const blocked = await spawnScript({
      script: BEFORE_SCRIPT,
      stdin: buildPayload(
        { tool: 'edit', args: { filePath: 'eslint.config.mjs' } },
        { attempt: SECOND_SOFT_ATTEMPT, maxAttempts: DEFAULT_MAX_ATTEMPTS },
      ),
    });
    expect(blocked.exitCode).toBe(1);
    expect(JSON.parse(blocked.stdout)).toEqual({
      decision: 'block',
      attempt: SECOND_SOFT_ATTEMPT,
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      reason:
        'Modifying eslint.config.mjs is forbidden (attempt 2/3). Hint: If you believe a rule makes your task impossible, report this to the user and explain why.',
    });

    const command = await spawnScript({
      script: BEFORE_SCRIPT,
      stdin: buildPayload({ tool: 'bash', args: { command: 'rm eslint.config.mjs' } }, { attempt: 1, maxAttempts: DEFAULT_MAX_ATTEMPTS }),
    });
    expect(command.exitCode).toBe(1);
    expect(JSON.parse(command.stdout).reason).toContain('(attempt 1/3)');
    expectNoScriptStateFiles();
  });

  test('falls back to attempt 1/3 without an owflow block', async () => {
    const blocked = await spawnScript({ script: BEFORE_SCRIPT, stdin: buildPayload({ tool: 'edit', args: { filePath: 'eslint.config.mjs' } }) });
    expect(blocked.exitCode).toBe(1);
    expect(JSON.parse(blocked.stdout).reason).toContain('(attempt 1/3)');
    expectNoScriptStateFiles();
  });
});

describe('tool-execute-after.js (stateless payload contract)', () => {
  test(
    'prints the verification report with the payload attempt label on violations',
    async () => {
      const report = await spawnScript({
        script: AFTER_SCRIPT,
        cwd: WORKSPACE_ROOT,
        stdin: buildPayload(
          { tool: 'write', args: { filePath: LINTING_TARGET } },
          { attempt: SECOND_SOFT_ATTEMPT, maxAttempts: DEFAULT_MAX_ATTEMPTS },
        ),
      });
      expect(report.exitCode).toBe(1);
      expect(report.stdout.split('\n', 1)[0]).toBe('[ESLint Verification (Attempt 2/3)]:');
      expect(report.stdout).toContain('no-var');
      expect(report.stdout).toContain('Hint: Fix the linting violations above in lint-target.cjs to adhere to project standards.');
      expectNoScriptStateFiles();
    },
    ESLINT_TEST_TIMEOUT_MS,
  );

  test(
    'exits 0 silently for clean and ineligible targets',
    async () => {
      const clean = await spawnScript({
        script: AFTER_SCRIPT,
        cwd: WORKSPACE_ROOT,
        stdin: buildPayload({ args: { filePath: CLEAN_TARGET } }, { attempt: 1, maxAttempts: DEFAULT_MAX_ATTEMPTS }),
      });
      expect(clean.exitCode).toBe(0);
      expect(clean.stdout).toBe('');

      const ineligible = await spawnScript({
        script: AFTER_SCRIPT,
        cwd: WORKSPACE_ROOT,
        stdin: buildPayload({ args: { filePath: INELIGIBLE_TARGET } }),
      });
      expect(ineligible.exitCode).toBe(0);
      expect(ineligible.stdout).toBe('');
      expectNoScriptStateFiles();
    },
    ESLINT_TEST_TIMEOUT_MS,
  );
});

describe('repo hook scripts through the dispatcher (guard escalation loop)', () => {
  test('guard script: soft blocks, final-attempt abort, chat.message re-arm', async () => {
    const harness = makeWrapper('guard-e2e');
    const sessionID = 'ses_guard_scripts';
    const run = () =>
      harness.wrapper.runHook({
        event: HookEventName.ToolExecuteBefore,
        input: { sessionID, tool: 'edit', args: { filePath: 'eslint.config.mjs' } },
        output: {},
      });

    await expect(run()).rejects.toThrow(GUARD_SOFT_BLOCK);
    await expect(run()).rejects.toThrow('(attempt 2/3)');
    expect(harness.ended).toEqual([]);

    await expect(run()).rejects.toThrow(/CRITICAL: Modifying eslint\.config\.mjs is forbidden failed 3 times\. Halting conversation\./);
    expect(harness.ended).toEqual([sessionID]);

    // A short pause keeps the next failure outside the breaker's rapid window.
    await Bun.sleep(ESCALATION_GAP_MS);
    await harness.wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID }, output: {} });
    await expect(run()).rejects.toThrow(GUARD_SOFT_BLOCK);
    expect(harness.ended).toEqual([sessionID]);
    harness.wrapper.dispose();
    expectNoScriptStateFiles();
  });
});

describe('repo hook scripts through the dispatcher (lint escalation loop)', () => {
  test(
    'lint script: soft bridges, final-attempt abort, chat.message re-arm',
    async () => {
      const harness = makeWrapper('lint-e2e');
      const sessionID = 'ses_lint_scripts';
      // The pre-run pause keeps consecutive failures outside the circuit
      // breaker's rapid-failure window, mirroring real agent turnaround.
      const run = async (toolOutput: Record<string, unknown>): Promise<void> => {
        await Bun.sleep(ESCALATION_GAP_MS);
        await harness.wrapper.runHook({
          event: HookEventName.ToolExecuteAfter,
          input: { sessionID, tool: 'write', args: { filePath: LINTING_TARGET } },
          output: toolOutput,
        });
      };

      const first: Record<string, unknown> = { output: 'Tool executed' };
      await run(first);
      expectBridgedEslintReport(first, 1);
      expect(harness.ended).toEqual([]);

      const second: Record<string, unknown> = { output: 'Tool executed again' };
      await run(second);
      expectBridgedEslintReport(second, SECOND_SOFT_ATTEMPT);

      await expect(run({ output: 'Tool executed third time' })).rejects.toThrow(
        'CRITICAL: [ESLint Verification (Attempt 3/3)]: failed 3 times. Halting conversation.',
      );
      expect(harness.ended).toEqual([sessionID]);

      // One user instruction re-arms the whole escalation loop.
      await harness.wrapper.runHook({ event: HookEventName.ChatMessage, input: { sessionID }, output: {} });
      const reArmed: Record<string, unknown> = { output: 'Tool executed after user message' };
      await run(reArmed);
      expectBridgedEslintReport(reArmed, 1);
      expect(harness.ended).toEqual([sessionID]);
      harness.wrapper.dispose();
      expectNoScriptStateFiles();
    },
    ESLINT_TEST_TIMEOUT_MS,
  );
});

interface WrapperHarness {
  readonly wrapper: HooksWrapper;
  readonly ended: string[];
}

const makeWrapper = (label: string): WrapperHarness => {
  const root = path.join(SCRATCH_ROOT, label);
  fs.mkdirSync(root, { recursive: true });
  const ended: string[] = [];
  const wrapper = new HooksWrapper(WORKSPACE_ROOT, {
    endSession: (sessionID) => {
      ended.push(sessionID);
    },
    statusFile: path.join(root, 'status.json'),
    logFile: path.join(root, 'logs.jsonl'),
    stateDirectory: path.join(root, 'state'),
  });
  return { wrapper, ended };
};

const expectBridgedEslintReport = (output: Record<string, unknown>, attempt: number): void => {
  expect(String(output.output)).toContain(`[Post-Tool Check Failed (attempt ${attempt}/${DEFAULT_MAX_ATTEMPTS})]:`);
  expect(String(output.output)).toContain(`[ESLint Verification (Attempt ${attempt}/${DEFAULT_MAX_ATTEMPTS})]:`);
  expect(String(output.output)).toContain('no-var');
  expect(String(output.output)).toContain('Hint: Fix the linting violations above in lint-target.cjs to adhere to project standards.');
};
