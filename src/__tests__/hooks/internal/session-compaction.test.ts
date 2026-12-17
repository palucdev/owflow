import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import path from 'node:path';
import { rereadOrchestratorState } from '../../../hooks/internal/session-compaction.js';
import { createVirtualFsHarness } from '../../fixtures/virtual-fs.js';

const EXPECTED_CONTEXT_WITH_EXISTING_ITEM = 2;
const TASKS_MARKER_CONTENT = 'orchestrator-state marker';

const workspaceHarness = createVirtualFsHarness('session-compaction');

beforeEach(() => {
  workspaceHarness.setup();
});

afterEach(() => {
  mock.restore();
});

describe('rereadOrchestratorState', () => {
  test('should inject workflow state reminder when .owflow/tasks directory exists', async () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'reminder-injected');
    // A seeded marker file makes .owflow/tasks an implicitly existing directory.
    workspace.write(path.join(root, '.owflow', 'tasks', 'marker.yml'), TASKS_MARKER_CONTENT);

    const output = { context: [] as string[] };
    await rereadOrchestratorState(root, output);

    expect(output.context).toHaveLength(1);
    expect(output.context[0]).toContain('## owflow Workflow State');
    expect(output.context[0]).toContain('orchestrator-state.yml');
    expect(output.context[0]).toContain('completed_phases');
  });

  test('should not inject workflow state reminder when .owflow/tasks directory does not exist', async () => {
    const root = path.join(workspaceHarness.workspace().temporaryDirectory, 'no-tasks');

    const output = { context: [] as string[] };
    await rereadOrchestratorState(root, output);

    expect(output.context).toHaveLength(0);
  });

  test('should append to existing context items without overwriting them', async () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'existing-context');
    workspace.write(path.join(root, '.owflow', 'tasks', 'marker.yml'), TASKS_MARKER_CONTENT);

    const output = { context: ['existing context item'] };
    await rereadOrchestratorState(root, output);

    expect(output.context).toHaveLength(EXPECTED_CONTEXT_WITH_EXISTING_ITEM);
    expect(output.context[0]).toBe('existing context item');
    expect(output.context[1]).toContain('## owflow Workflow State');
  });

  test('should leave output.prompt unmodified', async () => {
    const workspace = workspaceHarness.workspace();
    const root = path.join(workspace.temporaryDirectory, 'prompt-untouched');
    workspace.write(path.join(root, '.owflow', 'tasks', 'marker.yml'), TASKS_MARKER_CONTENT);

    const output = { context: [], prompt: 'initial prompt' };
    await rereadOrchestratorState(root, output);

    expect(output.prompt).toBe('initial prompt');
  });
});
