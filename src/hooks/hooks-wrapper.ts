import path from 'node:path';
import type { Hooks } from '@opencode-ai/plugin';
import {
  HookEventName,
  HostEventName,
  toHookEventName,
  type EventName,
  type HookRegistryEntry,
  type HookRunOptions,
  type HookScan,
  type HooksWrapperOptions,
} from '../types/hook-types.js';
import { createDefaultEnvironmentConfig } from '../utils/environment-config.js';
import { hooksDirectory } from '../utils/workflow-paths.js';
import { scanHooks } from './hooks-registry.js';
import { CircuitBreakerTracker } from './runtime/circuit-breaker.js';
import { HookDisableTracker } from './runtime/disable-tracker.js';
import { HookFailureTracker, SessionAbortController } from './runtime/failure-policy.js';
import { createSessionFailureStatePersistence } from './runtime/session-failure-state.js';
import { StatusRecorder } from './runtime/status-recorder.js';
import { writeHookCrashLog, resolveHooksDisableFile } from './hooks-persistence.js';
import { executeHookRun, type HookRunDependencies } from './wrapper/hook-run-executor.js';
import { buildOwflowAttemptContext } from './wrapper/tool-failure-escalation.js';
import { createEventRunSerializer } from './wrapper/event-run-serializer.js';
import {
  buildStdinPayload as composeStdinPayload,
  eventTypeFrom,
  sessionDeletedSessionID,
  sessionIDFrom,
  toOutputRecord,
  type StdinPayloadOptions,
} from './wrapper/payload-builder.js';

export { CircuitBreakerTracker, type CircuitBreakerEntry } from './runtime/circuit-breaker.js';

export {
  SessionAbortController,
  buildCircuitBreakerError,
  buildInterpreterUnavailableError,
  buildSpawnError,
  buildProcessFailureError,
} from './runtime/failure-policy.js';

export { HookSpawnError, executeHookProcess } from './runtime/process-executor.js';

export { NON_SESSION_STREAM_CAP_BYTES, StatusRecorder } from './runtime/status-recorder.js';

const PASSTHROUGH_EVENTS = [
  HookEventName.ToolExecuteAfter,
  HookEventName.ToolDefinition,
  HookEventName.ChatParams,
  HookEventName.ChatHeaders,
  HookEventName.CommandExecuteBefore,
  HookEventName.ShellEnv,
  HookEventName.Dispose,
] as const satisfies readonly EventName[];

interface ReactiveRunOptions {
  readonly event: EventName;
  readonly input: unknown;
  readonly crashSource: string;
}

interface EntryRunOptions {
  readonly event: EventName;
  readonly input: unknown;
  readonly output: unknown;
  readonly entry: HookRegistryEntry;
  readonly sessionID?: string;
  readonly outputRecord?: Record<string, unknown>;
}

class HooksWrapper {
  private readonly statusRecorder: StatusRecorder;
  private readonly abortController: SessionAbortController;
  private readonly circuitBreaker: CircuitBreakerTracker;
  private readonly disableTracker: HookDisableTracker;
  private readonly failureTracker: HookFailureTracker;
  private readonly activeProcesses: Set<ReturnType<typeof Bun.spawn>>;
  private readonly directory: string;
  private runCounter = 0;

  private buildStdinPayload = (options: StdinPayloadOptions): string => composeStdinPayload(options);

  private createRunDependencies = (): HookRunDependencies => ({
    statusRecorder: this.statusRecorder,
    abortController: this.abortController,
    circuitBreaker: this.circuitBreaker,
    disableTracker: this.disableTracker,
    failureTracker: this.failureTracker,
    retryConfig: this.snapshot.retryConfig,
    activeProcesses: this.activeProcesses,
    workspace: this.directory,
  });

  private runHookReactive = async (options: ReactiveRunOptions): Promise<void> => {
    try {
      await this.runHook({ event: options.event, input: options.input });
    } catch (error) {
      writeHookCrashLog({ workspace: this.directory, source: options.crashSource, error });
    }
  };

  // Slice 13: deleting a session removes its failure-state file and counters —
  // dispatcher bookkeeping outside the run serializer, so in-flight dedup and
  // the circuit breaker never suppress it (clearSession is idempotent).
  private cleanupDeletedSessionState = (input: unknown): void => {
    try {
      if (eventTypeFrom(input) !== HostEventName.SessionDeleted) return;
      const sessionID = sessionDeletedSessionID(input);
      if (sessionID !== undefined) {
        this.failureTracker.clearSession(sessionID);
      }
    } catch (error) {
      writeHookCrashLog({ workspace: this.directory, source: 'session_deleted_cleanup', error });
    }
  };

  // D4: the payload is built per entry so each script receives its own
  // plugin-owned attempt context instead of maintaining private state.
  private runEntry = async (options: EntryRunOptions): Promise<void> => {
    this.runCounter += 1;
    const owflow = buildOwflowAttemptContext({
      event: options.event,
      scriptPath: options.entry.path,
      ...(options.sessionID && { sessionID: options.sessionID }),
      tracker: this.failureTracker,
      retryConfig: this.snapshot.retryConfig,
    });
    const stdinText = this.buildStdinPayload({
      event: options.event,
      input: options.input,
      output: options.output,
      ...(options.sessionID && { sessionID: options.sessionID }),
      ...(owflow && { owflow }),
    });
    await executeHookRun({
      dependencies: this.createRunDependencies(),
      entry: options.entry,
      event: options.event,
      ...(options.sessionID && { sessionID: options.sessionID }),
      ...(options.outputRecord && { output: options.outputRecord }),
      stdinText,
      runId: `${options.event}#${this.runCounter}`,
      startedAt: Date.now(),
      hookName: path.basename(options.entry.path, path.extname(options.entry.path)),
    });
  };

  public dispose = (): void => {
    this.statusRecorder.dispose();
    this.failureTracker.clear();
    for (const activeProcess of this.activeProcesses) {
      try {
        activeProcess.kill();
      } catch {
        // The process already exited; cleanup is best-effort.
      }
    }
    this.activeProcesses.clear();
  };

  public runHook = async (options: HookRunOptions): Promise<void> => {
    const { event, input, output } = options;
    const resolvedSessionID = sessionIDFrom(input);

    if (resolvedSessionID && event === HookEventName.ChatMessage) {
      this.abortController.clearSession(resolvedSessionID);
      // D2: one user instruction re-arms every tool-hook escalation loop of the
      // session and clears their last hints — before the no-hooks early-return.
      this.failureTracker.clearSession(resolvedSessionID);
    }

    const hooks = Map.groupBy(this.snapshot.entries, (entry) => entry.event).get(event);
    if (!hooks || hooks.length === 0) return;

    const outputRecord = toOutputRecord(output);
    for (const entry of hooks) {
      await this.runEntry({
        event,
        input,
        output,
        entry,
        ...(resolvedSessionID && { sessionID: resolvedSessionID }),
        ...(outputRecord && { outputRecord }),
      });
    }
  };

  public createHostEventHandlers = (): Hooks => {
    const handlers = Object.fromEntries(
      PASSTHROUGH_EVENTS.map((event) => [event, (input?: unknown, output?: Record<string, unknown>) => this.runHook({ event, input, output })]),
    ) as Hooks;
    const eventSerializer = createEventRunSerializer();

    return {
      ...handlers,
      [HookEventName.Event]: async (input: unknown) => {
        this.cleanupDeletedSessionState(input);
        const hookEventName = toHookEventName(eventTypeFrom(input));
        if (hookEventName && !eventSerializer.has(hookEventName)) {
          await eventSerializer.run(hookEventName, async () => {
            await this.runHookReactive({
              event: hookEventName,
              input,
              crashSource: `reactive_host_event_${hookEventName}`,
            });
          });
        }
        await eventSerializer.run(HookEventName.Event, async () => {
          await this.runHookReactive({ event: HookEventName.Event, input, crashSource: 'catch_all_event_hook' });
        });
      },
    };
  };

  public snapshot: HookScan;

  constructor(directory: string, options: HooksWrapperOptions = {}) {
    this.snapshot = scanHooks(hooksDirectory(directory));
    this.directory = directory;
    this.statusRecorder = new StatusRecorder({
      directory,
      statusFile: options.statusFile,
      logFile: options.logFile,
    });
    this.abortController = new SessionAbortController(options.endSession);
    this.circuitBreaker = new CircuitBreakerTracker();
    this.disableTracker = new HookDisableTracker({ file: options.disableFile ?? resolveHooksDisableFile(directory) });
    this.failureTracker = new HookFailureTracker({
      // D1: the plugin owns the per-session failure state file so counters
      // survive a plugin restart mid-session; scripts stay stateless.
      persistence: createSessionFailureStatePersistence({ workspace: directory, config: this.stateConfig(options) }),
    });
    this.activeProcesses = new Set<ReturnType<typeof Bun.spawn>>();
  }

  private stateConfig(options: HooksWrapperOptions) {
    const config = createDefaultEnvironmentConfig();
    return options.stateDirectory === undefined ? config : { ...config, stateDirectory: options.stateDirectory };
  }
}

export { HooksWrapper };
export default HooksWrapper;
