export const CRITICAL_SIGNAL_MARKER = 'CRITICAL:';

export interface CriticalSignalOptions {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly reason?: string;
}

export const hasCriticalSignal = (options: CriticalSignalOptions): boolean =>
  [options.stdout, options.stderr, options.reason].some((source) => typeof source === 'string' && source.includes(CRITICAL_SIGNAL_MARKER));
