import { HookEventName, type EventName } from '../../types/hook-types.js';
import { appendOutputText } from './tool-failure-escalation.js';

export const POST_TOOL_HINT_LABEL = '[Post-Tool Hint]:';

export interface PostToolHintOptions {
  readonly event: EventName;
  readonly output?: Record<string, unknown>;
  readonly stdout: string;
}

// Slice 5: a successful post-tool hook's plain-text stdout is appended to
// output.output so the hint reaches agent context without interrupting the
// turn. Empty stdout is a no-op; the no-mutation-envelope condition becomes
// meaningful in Slice 8 (mutation envelopes take over the output patch).
export const bridgePostToolHint = (options: PostToolHintOptions): void => {
  if (options.event !== HookEventName.ToolExecuteAfter) return;
  const stdout = options.stdout.trim();
  if (stdout.length === 0) return;
  appendOutputText(options.output, `${POST_TOOL_HINT_LABEL}\n${stdout}`);
};
