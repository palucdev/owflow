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

type DisableMirror = Map<string, Set<string>>;

const toMirror = (document: DisableDocument): DisableMirror => {
  const mirror: DisableMirror = new Map<string, Set<string>>();
  for (const [stem, scopes] of Object.entries(document.disables)) {
    mirror.set(stem, new Set(scopes));
  }
  return mirror;
};

export class HookDisableTracker {
  private readonly file: string;
  private mirror: DisableMirror = new Map<string, Set<string>>();
  private stamp: DisableFileStamp | undefined;

  constructor(options: HookDisableTrackerOptions) {
    this.file = options.file;
  }

  private adoptNothingDisabled(): void {
    // Fail toward running: every rejected shape also drops the stale mirror and
    // stamp, so a previously-disabled hook cannot stay suppressed on a bad decode.
    this.mirror = new Map<string, Set<string>>();
    this.stamp = undefined;
  }

  private refreshMirrorIfChanged(stat: fs.Stats): void {
    if (this.stamp !== undefined && this.stamp.mtimeMs === stat.mtimeMs && this.stamp.size === stat.size) {
      return;
    }
    // Corrupt content decodes to an empty mirror while the new stamp is kept, so
    // fail-toward-running holds without re-parsing on every dispatch.
    const document = parseDisableDocument(fs.readFileSync(this.file, 'utf8'));
    this.mirror = document === undefined ? new Map<string, Set<string>>() : toMirror(document);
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
      this.refreshMirrorIfChanged(stat);
      return this.mirror.get(lookup.stem)?.has(lookup.sessionID ?? 'global') ?? false;
    } catch {
      this.adoptNothingDisabled();
      return false;
    }
  }
}
