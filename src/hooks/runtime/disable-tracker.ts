import fs from 'node:fs';
import { parseDisableDocument, type DisableDocument } from './disable-document.js';

export interface HookDisableLookup {
  readonly stem: string;
  readonly sessionID?: string;
}

export interface HookDisableTrackerOptions {
  readonly file: string;
}

interface DisableFileStamp {
  readonly mtimeMs: number;
  readonly size: number;
}

type DisableCache = Map<string, Set<string>>;

const toCache = (document: DisableDocument): DisableCache => {
  const cache: DisableCache = new Map<string, Set<string>>();
  for (const [stem, scopes] of Object.entries(document.disables)) {
    cache.set(stem, new Set(scopes));
  }
  return cache;
};

export class HookDisableTracker {
  private readonly file: string;
  private cache: DisableCache = new Map<string, Set<string>>();
  private stamp: DisableFileStamp | undefined;

  constructor(options: HookDisableTrackerOptions) {
    this.file = options.file;
  }

  private adoptNothingDisabled(): void {
    // Fail toward running: every rejected shape also clears the stale cache and
    // stamp, so a previously-disabled hook cannot stay suppressed on a bad decode.
    this.cache = new Map<string, Set<string>>();
    this.stamp = undefined;
  }

  private refreshCacheIfChanged(stat: fs.Stats): void {
    if (this.stamp !== undefined && this.stamp.mtimeMs === stat.mtimeMs && this.stamp.size === stat.size) {
      return;
    }
    // Corrupt content decodes to an empty cache while the new stamp is kept, so
    // fail-toward-running holds without re-parsing on every dispatch.
    const document = parseDisableDocument(fs.readFileSync(this.file, 'utf8'));
    this.cache = document === undefined ? new Map<string, Set<string>>() : toCache(document);
    this.stamp = { mtimeMs: stat.mtimeMs, size: stat.size };
  }

  isDisabled(lookup: HookDisableLookup): boolean {
    try {
      // lstatSync (not the poller's statSync) so a symlinked bridge file is rejected
      // instead of followed; one cheap stat per dispatch, a full parse only on change.
      const stat = fs.lstatSync(this.file);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        this.adoptNothingDisabled();
        return false;
      }
      this.refreshCacheIfChanged(stat);
      return this.cache.get(lookup.stem)?.has(lookup.sessionID ?? 'global') ?? false;
    } catch {
      this.adoptNothingDisabled();
      return false;
    }
  }
}
