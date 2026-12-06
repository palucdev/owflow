import fs from 'node:fs';

export interface StatusSnapshotEntry {
  readonly event: string;
  readonly status: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly durationMs?: number;
  readonly reason?: string;
  readonly sessionID?: string;
  readonly exitCode?: number;
}

export const writeStatusSnapshot = (statusFile: string, entry: StatusSnapshotEntry): void => {
  const { event, ...entryFields } = entry;
  fs.writeFileSync(
    statusFile,
    JSON.stringify({ version: 1, pid: 1, workspace: '', updatedAt: entry.finishedAt ?? entry.startedAt, hooks: { [event]: entryFields } }),
    'utf8',
  );
};

// Pinned L-1 contract shared by every disable test: the server tracker and the TUI store
// both consume this exact shape, so the schema lives in one fixture instead of each suite.
export const writeDisableFile = (disableFile: string, disables: Record<string, readonly string[]>): void => {
  fs.writeFileSync(disableFile, JSON.stringify({ version: 1, disables }), 'utf8');
};
