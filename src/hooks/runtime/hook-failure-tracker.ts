import { type SessionFailureCounter, type SessionFailureCounters, type SessionFailureStatePersistence } from './session-failure-state.js';

export interface FailureTrackerEntry {
  readonly event: string;
  readonly checkKey: string;
  readonly sessionID?: string;
}

export interface HookFailureTrackerOptions {
  readonly persistence?: SessionFailureStatePersistence;
}

interface TrackedFailure {
  count: number;
  lastHint?: string;
}

const GLOBAL_SESSION_BUCKET = 'global';
const KEY_SEPARATOR = '::';

const resolveSessionID = (entry: FailureTrackerEntry): string | undefined => {
  const { sessionID } = entry;
  return sessionID !== undefined && sessionID.length > 0 ? sessionID : undefined;
};

const formatTrackerKey = (entry: FailureTrackerEntry): string => {
  const sessionID = resolveSessionID(entry) ?? GLOBAL_SESSION_BUCKET;
  return `${entry.event}${KEY_SEPARATOR}${entry.checkKey}${KEY_SEPARATOR}${sessionID}`;
};

const normalizeHint = (hint: string | undefined): string | undefined => {
  const trimmed = hint?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
};

const advanceTrackedFailure = (previous: TrackedFailure | undefined, lastHint?: string): TrackedFailure => {
  const hint = normalizeHint(lastHint) ?? previous?.lastHint;
  const count = (previous?.count ?? 0) + 1;
  return hint === undefined ? { count } : { count, lastHint: hint };
};

const toPersistedCounter = (tracked: TrackedFailure): SessionFailureCounter =>
  tracked.lastHint === undefined ? { count: tracked.count } : { count: tracked.count, lastHint: tracked.lastHint };

export class HookFailureTracker {
  private readonly failures = new Map<string, TrackedFailure>();
  private readonly hydratedSessions = new Set<string>();
  private readonly persistence?: SessionFailureStatePersistence;

  constructor(options: HookFailureTrackerOptions = {}) {
    this.persistence = options.persistence;
  }

  private deleteSessionKeys(sessionID: string): void {
    const suffix = `${KEY_SEPARATOR}${sessionID}`;
    for (const key of this.failures.keys()) {
      if (key.endsWith(suffix)) {
        this.failures.delete(key);
      }
    }
  }

  private hydrateSession(sessionID: string | undefined): void {
    if (sessionID === undefined || this.persistence === undefined || this.hydratedSessions.has(sessionID)) {
      return;
    }
    this.hydratedSessions.add(sessionID);
    this.adoptPersistedCounters(sessionID, this.persistence.loadCounters(sessionID));
  }

  private adoptPersistedCounters(sessionID: string, counters: SessionFailureCounters): void {
    for (const [counterKey, counter] of Object.entries(counters)) {
      const fullKey = `${counterKey}${KEY_SEPARATOR}${sessionID}`;
      if (!this.failures.has(fullKey)) {
        this.failures.set(fullKey, { count: counter.count, lastHint: counter.lastHint });
      }
    }
  }

  private persistSessionCounters(sessionID: string | undefined): void {
    if (sessionID === undefined || this.persistence === undefined) {
      return;
    }
    const counters = this.collectSessionCounters(sessionID);
    if (Object.keys(counters).length === 0) {
      this.persistence.deleteState(sessionID);
      return;
    }
    this.persistence.saveCounters(sessionID, counters);
  }

  private collectSessionCounters(sessionID: string): SessionFailureCounters {
    const suffix = `${KEY_SEPARATOR}${sessionID}`;
    const entries: [string, SessionFailureCounter][] = [];
    for (const [fullKey, tracked] of this.failures) {
      if (fullKey.endsWith(suffix)) {
        entries.push([fullKey.slice(0, fullKey.length - suffix.length), toPersistedCounter(tracked)]);
      }
    }
    return Object.fromEntries(entries);
  }

  recordFailure(entry: FailureTrackerEntry, lastHint?: string): number {
    const sessionID = resolveSessionID(entry);
    this.hydrateSession(sessionID);
    const tracked = advanceTrackedFailure(this.failures.get(formatTrackerKey(entry)), lastHint);
    this.failures.set(formatTrackerKey(entry), tracked);
    this.persistSessionCounters(sessionID);
    return tracked.count;
  }

  recordSuccess(entry: FailureTrackerEntry): void {
    const sessionID = resolveSessionID(entry);
    this.hydrateSession(sessionID);
    this.failures.delete(formatTrackerKey(entry));
    this.persistSessionCounters(sessionID);
  }

  getCount(entry: FailureTrackerEntry): number {
    this.hydrateSession(resolveSessionID(entry));
    return this.failures.get(formatTrackerKey(entry))?.count ?? 0;
  }

  getLastHint(entry: FailureTrackerEntry): string | undefined {
    this.hydrateSession(resolveSessionID(entry));
    return this.failures.get(formatTrackerKey(entry))?.lastHint;
  }

  clearSession(sessionID: string): void {
    if (sessionID.length === 0) {
      return;
    }
    this.deleteSessionKeys(sessionID);
    this.hydratedSessions.add(sessionID);
    this.persistence?.deleteState(sessionID);
  }

  clear(): void {
    this.failures.clear();
    this.hydratedSessions.clear();
  }
}
