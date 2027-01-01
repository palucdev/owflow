import { describe, expect, test } from 'bun:test';
import { bridgePostToolHint, POST_TOOL_HINT_LABEL } from '../../../hooks/wrapper/tool-failure-escalation.js';
import { HookEventName } from '../../../types/hook-types.js';

describe('tool-output-bridge (post-tool hint success path)', () => {
  test('appends the hint block after the existing tool output', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: 'Consider running tests.\n' });

    expect(output.output).toBe(`Tool executed\n\n${POST_TOOL_HINT_LABEL}\nConsider running tests.`);
  });

  test('sets the hint block when output.output is empty or absent', () => {
    const output: Record<string, unknown> = {};
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: 'Consider running tests.' });
    expect(output.output).toBe(`${POST_TOOL_HINT_LABEL}\nConsider running tests.`);
  });

  test('replaces a non-string output.output instead of crashing', () => {
    const output: Record<string, unknown> = { output: true };
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: 'Consider running tests.' });

    expect(output.output).toBe(`${POST_TOOL_HINT_LABEL}\nConsider running tests.`);
  });

  test('empty or whitespace-only stdout is a no-op', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: '' });
    expect(output.output).toBe('Tool executed');

    bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output, stdout: '  \n\t ' });
    expect(output.output).toBe('Tool executed');
  });

  test('events other than tool.execute.after never bridge', () => {
    const output: Record<string, unknown> = { output: 'Tool executed' };
    bridgePostToolHint({ event: HookEventName.ToolExecuteBefore, output, stdout: 'Consider running tests.' });
    expect(output.output).toBe('Tool executed');

    bridgePostToolHint({ event: HookEventName.ChatMessage, output, stdout: 'Consider running tests.' });
    expect(output.output).toBe('Tool executed');
  });

  test('an absent output record is tolerated', () => {
    expect(() => bridgePostToolHint({ event: HookEventName.ToolExecuteAfter, output: undefined, stdout: 'hint' })).not.toThrow();
  });
});
