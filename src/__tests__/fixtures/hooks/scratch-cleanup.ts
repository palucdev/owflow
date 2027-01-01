import fs from 'node:fs';
import path from 'node:path';

const SCRATCH_BASE = path.join(process.cwd(), '.test-scratch');
const INTERRUPT_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];

// Sweeps the whole scratch base: on first import (the run's first integration
// suite) it clears orphans from a previously killed run, and on interrupt it
// replaces the afterAll cleanup that a killed run never reaches. Suites clean
// their own root in afterAll; this module carries the cross-run guarantees.
const sweepScratchBase = (): void => {
  fs.rmSync(SCRATCH_BASE, { recursive: true, force: true });
};

sweepScratchBase();

const registerInterruptCleanup = (): void => {
  for (const signal of INTERRUPT_SIGNALS) {
    process.once(signal, () => {
      sweepScratchBase();
      for (const registered of INTERRUPT_SIGNALS) {
        process.removeAllListeners(registered);
      }
      process.kill(process.pid, signal);
    });
  }
};

registerInterruptCleanup();

export const removeScratchDirectory = (fileScratchRoot: string): void => {
  fs.rmSync(fileScratchRoot, { recursive: true, force: true });
  try {
    fs.rmdirSync(SCRATCH_BASE);
  } catch {
    // The scratch base may still be in use by another test file, or may already be removed.
  }
};
