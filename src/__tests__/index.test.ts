import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { Hooks, PluginInput } from '@opencode-ai/plugin';

import * as agentsConfig from '../configuration/agents-config.js';
import * as commandsConfig from '../configuration/commands-config.js';
import * as skillsConfig from '../configuration/skills-config.js';
import * as beforeTool from '../hooks/internal/before-tool.js';
import * as hooksWrapperModule from '../hooks/hooks-wrapper.js';
import * as hooksPersistenceModule from '../hooks/hooks-persistence.js';
import { sessionIDFrom } from '../hooks/wrapper/payload-builder.js';
import * as sessionCompaction from '../hooks/internal/session-compaction.js';
import OwflowPlugin from '../index.js';
import { fork_task } from '../tools/fork-task.js';
import { verify_template } from '../tools/verify-template.js';
import { createMockWrapper } from './fixtures/mock-wrapper.js';
import { createVirtualFsHarness } from './fixtures/virtual-fs.js';

type ChatMessageOutput = Parameters<NonNullable<Hooks['chat.message']>>[1];

const environment = Bun.env as Record<string, string | undefined>;

const mockPluginInput = (directory: string, client?: PluginInput['client']) =>
  ({ directory, client, worktree: directory, serverUrl: new URL('http://localhost') }) as unknown as PluginInput;

// Constant virtual workspace: the plugin factory only ever touches paths
// under /virtual/index, so real wrapper initialization stays hermetic (the
// hooks-persistence keys derive from resolved path strings — every fs.* call
// lands on the in-memory mock).
const workspaceHarness = createVirtualFsHarness('index');

const workspaceDirectory = (): string => workspaceHarness.workspace().temporaryDirectory;

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

test('should export default plugin factory and register tools and hooks', async () => {
  const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));
  expect(plugin).toBeDefined();
  expect(plugin.tool?.verify_template).toBe(verify_template);
  expect(plugin.tool?.fork_task).toBe(fork_task);
  expect(typeof plugin.config).toBe('function');
  expect(typeof plugin['experimental.session.compacting']).toBe('function');
  expect(typeof plugin['chat.message']).toBe('function');
  expect(typeof plugin['tool.execute.before']).toBe('function');
  expect(typeof plugin.event).toBe('function');
  expect(typeof plugin.dispose).toBe('function');
});

describe('config hook', () => {
  test('should configure skills, commands, and agents from config', async () => {
    const skillsSpy = spyOn(skillsConfig, 'configureSkills').mockImplementation(() => {});
    const commandsSpy = spyOn(commandsConfig, 'configureCommands').mockImplementation(() => {});
    const agentsSpy = spyOn(agentsConfig, 'configureAgents').mockImplementation(() => {});
    const consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));
      const inputConfig = {};

      await plugin.config!(inputConfig);

      expect(skillsSpy).toHaveBeenCalledWith(inputConfig);
      expect(commandsSpy).toHaveBeenCalledWith(inputConfig);
      expect(agentsSpy).toHaveBeenCalledWith(inputConfig);
    } finally {
      skillsSpy.mockRestore();
      commandsSpy.mockRestore();
      agentsSpy.mockRestore();
      consoleLogSpy.mockRestore();
    }
  });
});

describe('experimental.session.compacting hook', () => {
  test('should delegate to rereadOrchestratorState and never dispatch to user hooks', async () => {
    const rereadSpy = spyOn(sessionCompaction, 'rereadOrchestratorState').mockImplementation(async () => {});
    const runHook = mock(async () => {});
    const wrapperSpy = spyOn(hooksWrapperModule, 'default').mockImplementation((() => createMockWrapper({ runHook })) as never);

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));
      const output = { context: [] };
      await plugin['experimental.session.compacting']!({ sessionID: 'sess-1' }, output);

      expect(rereadSpy).toHaveBeenCalledWith(workspaceDirectory(), output);
      expect(runHook).not.toHaveBeenCalled();
    } finally {
      rereadSpy.mockRestore();
      wrapperSpy.mockRestore();
    }
  });
});

describe('chat.message and tool.execute.before hooks', () => {
  test('should track session agent and guard against destructive commands', async () => {
    const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));

    // Non-whitelisted agent
    await plugin['chat.message']!({ sessionID: 'sess-1', agent: 'codebase-analyzer' }, {} as ChatMessageOutput);
    await expect(
      plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-1', callID: 'c-1' }, { args: { command: 'git reset --hard' } }),
    ).rejects.toThrow('Blocked: destructive command not permitted for agent "codebase-analyzer"');

    // Update existing session agent to a whitelisted agent
    await plugin['chat.message']!({ sessionID: 'sess-1', agent: 'task-group-implementer' }, {} as ChatMessageOutput);
    await expect(
      plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-1', callID: 'c-1b' }, { args: { command: 'git reset --hard' } }),
    ).resolves.toBeUndefined();

    // Default to "main" when agent is unspecified
    await plugin['chat.message']!({ sessionID: 'sess-2' }, {} as ChatMessageOutput);
    await expect(
      plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-2', callID: 'c-2' }, { args: { command: 'git stash' } }),
    ).rejects.toThrow('Blocked: destructive command not permitted for agent "main"');
  });

  test("should rethrow 'Blocked:' errors and swallow/warn unexpected errors", async () => {
    const guardSpy = spyOn(beforeTool, 'guardAgainstDestructiveActions').mockImplementation(async () => {
      throw new Error('Unexpected database error');
    });
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));
      await expect(
        plugin['tool.execute.before']!({ tool: 'bash', sessionID: 's-1', callID: 'c-1' }, { args: { command: 'ls' } }),
      ).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('failing open'));
    } finally {
      guardSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe('user hooks: disabled flag', () => {
  test('should return only built-in hooks when OWFLOW_HOOKS_DISABLED=1', async () => {
    const previous = environment['OWFLOW_HOOKS_DISABLED'];
    environment['OWFLOW_HOOKS_DISABLED'] = '1';
    const consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));
      expect(plugin.tool).toBeDefined();
      expect(plugin.config).toBeDefined();
      expect(plugin['tool.execute.before']).toBeDefined();
      expect(plugin.event).toBeUndefined();
      expect(plugin.dispose).toBeUndefined();
      expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('OWFLOW_HOOKS_DISABLED=1'));
    } finally {
      consoleLogSpy.mockRestore();
      if (previous === undefined) delete environment['OWFLOW_HOOKS_DISABLED'];
      else environment['OWFLOW_HOOKS_DISABLED'] = previous;
    }
  });
});

describe('user hooks: gate failure session abort', () => {
  test('should abort session via client when gate hook fails and warn on client abort error', async () => {
    const aborts: Array<{ path: { id: string } }> = [];
    const client = {
      session: {
        abort: async (options: { path: { id: string } }) => {
          aborts.push(options);
          if (options.path.id === 'sess-abort-err') throw new Error('Client network error');
        },
      },
    } as unknown as PluginInput['client'];

    const wrapperSpy = spyOn(hooksWrapperModule, 'default').mockImplementation(
      ((_directory: string, options: ConstructorParameters<typeof hooksWrapperModule.default>[1]) =>
        ({
          runHook: async ({ input }: Parameters<hooksWrapperModule.HooksWrapper['runHook']>[0]) => {
            const sessionID = sessionIDFrom(input);
            if (sessionID && options?.endSession) await options.endSession(sessionID);
            throw new Error('Blocked: gate check failed');
          },
          snapshot: { entries: [] },
          dispose: () => {},
          createHostEventHandlers: () => ({
            'tool.execute.before': async (input: Parameters<NonNullable<Hooks['tool.execute.before']>>[0]) => {
              if (options?.endSession && input?.sessionID) await options.endSession(input.sessionID);
              throw new Error('Blocked: gate check failed');
            },
          }),
        }) as unknown as hooksWrapperModule.HooksWrapper) as never,
    );
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory(), client));
      await expect(
        plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-gate-fail', callID: 'c-1' }, { args: { command: 'ls' } }),
      ).rejects.toThrow('Blocked: gate check failed');

      expect(aborts).toEqual([{ path: { id: 'sess-gate-fail' } }]);

      // When client.session.abort throws, logs a warning
      await expect(
        plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-abort-err', callID: 'c-2' }, { args: { command: 'ls' } }),
      ).rejects.toThrow('Blocked: gate check failed');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('failed to end session sess-abort-err'));
    } finally {
      wrapperSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe('tool.execute.before destructive guard escalation', () => {
  test('should hint on attempts 1-2 without aborting and abort via the client on attempt 3', async () => {
    const aborts: Array<{ path: { id: string } }> = [];
    const client = {
      session: {
        abort: async (options: { path: { id: string } }) => {
          aborts.push(options);
        },
      },
    } as unknown as PluginInput['client'];
    const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory(), client));
    const destructive = (callID: string, command: string) =>
      plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-guard-esc', callID }, { args: { command } });

    // Attempts 1-2: blocked with the attempt marker, session stays alive
    await expect(destructive('c-1', 'git reset --hard')).rejects.toThrow('(attempt 1/3)');
    await expect(destructive('c-2', 'git stash')).rejects.toThrow('(attempt 2/3)');
    expect(aborts).toEqual([]);

    // A user instruction resets the wrapper's escalation counters, never the guard's
    await plugin['chat.message']!({ sessionID: 'sess-guard-esc' }, {} as ChatMessageOutput);

    // Attempt 3: session aborted via the client
    await expect(destructive('c-3', 'rm -rf dist')).rejects.toThrow(
      'Blocked: destructive command attempted 3 times for agent "main". CRITICAL: Halting conversation to prevent repository corruption. Hint: Ask the user for manual intervention.',
    );
    expect(aborts).toEqual([{ path: { id: 'sess-guard-esc' } }]);
  });
});

describe('user hooks: disposal', () => {
  test('should call user dispose and cleanup on dispose', async () => {
    let isWrapperDisposed = false;
    const dispose = () => {
      isWrapperDisposed = true;
    };
    const wrapperSpy = spyOn(hooksWrapperModule, 'default').mockImplementation((() => createMockWrapper({ dispose })) as never);

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));
      await plugin.dispose?.();
      expect(isWrapperDisposed).toBe(true);
    } finally {
      wrapperSpy.mockRestore();
    }
  });
});

describe('user hooks: crash fallback', () => {
  test('should maintain built-in destructive action guard and write crash log when user hooks fail initialization', async () => {
    const crashSpy = spyOn(hooksPersistenceModule, 'writeHookCrashLog').mockImplementation(() => {});
    const wrapperSpy = spyOn(hooksWrapperModule, 'default').mockImplementation((() => {
      throw new Error('SyntaxError in user hook script');
    }) as never);
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

    try {
      const plugin = await OwflowPlugin(mockPluginInput(workspaceDirectory()));

      expect(crashSpy).toHaveBeenCalledWith({
        workspace: workspaceDirectory(),
        source: 'startup_digest_failed',
        error: expect.any(Error),
      });
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('user hooks failed to load'));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('destructive command guard remains ACTIVE'));

      // Plugin is returned in safe-mode
      expect(plugin.tool).toBeDefined();
      expect(plugin['tool.execute.before']).toBeDefined();
      expect(plugin.event).toBeUndefined();

      // Destructive command guard remains 100% active and blocks destructive actions
      await plugin['chat.message']!({ sessionID: 'sess-guard', agent: 'main' }, {} as ChatMessageOutput);
      await expect(
        plugin['tool.execute.before']!({ tool: 'bash', sessionID: 'sess-guard', callID: 'c-crash' }, { args: { command: 'git reset --hard' } }),
      ).rejects.toThrow('Blocked: destructive command not permitted for agent "main"');
    } finally {
      crashSpy.mockRestore();
      wrapperSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
