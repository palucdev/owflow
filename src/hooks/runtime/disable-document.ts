export interface DisableDocument {
  readonly version: 1;
  readonly disables: Record<string, readonly string[]>;
}

// The version-1 pin mirrors parseSnapshotData (hooks-log-reader.ts): any deviation —
// corrupt JSON, a version mismatch, a non-object disables map, or a non-array scope
// list — decodes to undefined so each caller applies its own fail-safe policy
// (tracker: nothing disabled; store: treat-as-empty so the next write self-heals).
export const parseDisableDocument = (rawText: string): DisableDocument | undefined => {
  try {
    const parsed = JSON.parse(rawText) as { version?: unknown; disables?: unknown } | null;
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) {
      return undefined;
    }
    const disables = parsed.disables;
    if (disables === null || typeof disables !== 'object' || Array.isArray(disables)) {
      return undefined;
    }
    const entries: Record<string, readonly string[]> = {};
    for (const [stem, scopes] of Object.entries(disables)) {
      if (!Array.isArray(scopes)) {
        return undefined;
      }
      entries[stem] = scopes.filter((scope): scope is string => typeof scope === 'string');
    }
    return { version: 1, disables: entries };
  } catch {
    return undefined;
  }
};
