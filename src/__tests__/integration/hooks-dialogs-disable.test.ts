import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import * as hookLogs from '../../hooks/hooks-persistence.js';
import { HookEventName, HookRunState } from '../../types/hook-types.js';
import { registerActiveHooksSidebar } from '../../tui.js';
import { resolveSessionRecords } from '../../tui/hooks-dialogs-records.js';
import { formatHookRunSummary } from '../../tui/hooks-presenter.js';
import { statusSnapshotContent } from '../fixtures/virtual-fs.js';
import { openDetailFor, openLogsFrom } from '../tui/hook-drivers.js';
import { collectText, makeFakeApi, makeLogRecord, makeSolid, renderSidebarSlot, type FakeNode } from '../tui/primitives.js';
import { createWorkspaceHarness } from '../tui/workspace.js';

const SESSION_SLOT = 'ses-slot';
const DISABLED_STARTED_AT_MS = 2000;
const DISABLED_FINISHED_AT_MS = 2100;
const DISABLED_DURATION_MS = 100;
const DISABLED_LOGS_STDOUT = 'disabled hook stdout line';
const EXPECTED_LOGS_DIALOG_COUNT = 2;

const workspaceHarness = createWorkspaceHarness('tui-dialogs-disable');

const writeToolExecuteBeforeHook = (): void => {
  const { hooksDirectory } = workspaceHarness.workspace();
  fs.writeFileSync(path.join(hooksDirectory, 'tool-execute-before.sh'), '');
};

beforeEach(() => {
  workspaceHarness.setup();
  writeToolExecuteBeforeHook();
});

afterEach(() => {
  mock.restore();
  workspaceHarness.teardown();
});

describe('disabled snapshot record append', () => {
  test("should append a DISABLED snapshot entry as a runtime record in the row's log records", () => {
    const { temporaryDirectory, statusFile } = workspaceHarness.workspace();
    fs.writeFileSync(
      statusFile,
      statusSnapshotContent({
        event: HookEventName.ToolExecuteBefore,
        status: HookRunState.DISABLED,
        startedAt: DISABLED_STARTED_AT_MS,
        finishedAt: DISABLED_FINISHED_AT_MS,
        durationMs: DISABLED_DURATION_MS,
        sessionID: SESSION_SLOT,
      }),
    );

    const records = resolveSessionRecords({
      logFile: path.join(temporaryDirectory, 'missing-logs.jsonl'),
      row: { name: 'tool-execute-before', event: HookEventName.ToolExecuteBefore },
      notBefore: 0,
      sessionID: SESSION_SLOT,
      statusFile,
    });

    expect(records).toHaveLength(1);
    const [runtimeRecord] = records;
    expect(runtimeRecord?.status).toBe(HookRunState.DISABLED);
    expect(runtimeRecord?.sessionID).toBe(SESSION_SLOT);
    expect(runtimeRecord?.runId).toBe(`${HookEventName.ToolExecuteBefore}#${HookRunState.DISABLED}`);
  });
});

describe('disabled record surfaces', () => {
  test('should render Status: Disabled in the detail summary for a DISABLED record', () => {
    const summary = formatHookRunSummary(makeLogRecord({ status: HookRunState.DISABLED }));
    expect(summary).toContain('Status: Disabled');
  });

  test('should list a DISABLED JSONL record in the logs body', async () => {
    const { temporaryDirectory, statusFile } = workspaceHarness.workspace();
    const logFile = path.join(temporaryDirectory, 'hook-logs.jsonl');
    const disabledRecord = makeLogRecord({ status: HookRunState.DISABLED, stdout: DISABLED_LOGS_STDOUT });
    fs.writeFileSync(logFile, `${JSON.stringify(disabledRecord)}\n`, 'utf8');
    spyOn(hookLogs, 'resolveHooksStatusFile').mockReturnValue(statusFile);
    spyOn(hookLogs, 'resolveHooksLogFile').mockReturnValue(logFile);
    spyOn(Date, 'now').mockReturnValue(0);

    const { api, slots, dialogCalls } = makeFakeApi(temporaryDirectory);
    const { runtime } = makeSolid();
    await registerActiveHooksSidebar({ api, directory: temporaryDirectory, loadSolid: async () => runtime });

    openDetailFor(renderSidebarSlot({ slots }), { name: 'tool-execute-before' });
    expect(dialogCalls).toHaveLength(1);
    const detail = dialogCalls[0]!.render() as FakeNode;
    expect(collectText(detail)).toContain('Status: Disabled');

    openLogsFrom(detail);
    expect(dialogCalls).toHaveLength(EXPECTED_LOGS_DIALOG_COUNT);
    const logsView = dialogCalls[1]!.render() as FakeNode;
    expect(collectText(logsView)).toContain(DISABLED_LOGS_STDOUT);
  });
});
