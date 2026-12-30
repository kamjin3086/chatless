/**
 * Agent run settings for the reliability design (docs/superpowers/specs/2026-12-28-agent-reliability-design.md).
 *
 * Persisted as a validated partial under a dedicated key in `mcp-settings.json`,
 * next to (but never sharing) the MCP authorization and experience configs.
 * Reads merge the stored partial over DEFAULT_RUN_SETTINGS field by field, so a
 * missing, corrupted or out-of-range stored value can never hand a broken budget
 * to the runner. Writes validate before they persist and serialize through a
 * module-level chain so two concurrent saves cannot lose an update; a failed
 * storage write throws instead of reporting success.
 */
import StorageUtil from '@/lib/storage';

export const RUN_SETTINGS_STORAGE_KEY = 'agent_run_settings';
const SETTINGS_FILE = 'mcp-settings.json';

export type RunSettings = {
  /** Committed tool-call batches allowed per run before the runner must stop and ask to continue. */
  maxToolRounds: number;
  /** Whether transient model disconnects retry at the uncommitted step. */
  retryEnabled: boolean;
  /** Additional retry attempts after the first failure (0 disables further retries when enabled). */
  maxRetries: number;
  /** Fixed delay between retry attempts, in milliseconds. */
  retryDelayMs: number;
  /** Finite execution deadline per tool dispatch, in milliseconds. */
  toolTimeoutMs: number;
  /** Whether the runner compacts context automatically near the input budget. */
  autoCompact: boolean;
  /** Percentage of the available input budget that triggers automatic compaction. */
  compactThreshold: number;
  /** How long the turn-process row waits after a reply completes before auto-folding, in milliseconds. */
  processFoldDelayMs: number;
};

export const DEFAULT_RUN_SETTINGS: RunSettings = {
  maxToolRounds: 50,
  retryEnabled: true,
  maxRetries: 4,
  retryDelayMs: 5000,
  toolTimeoutMs: 1800000,
  autoCompact: true,
  compactThreshold: 80,
  processFoldDelayMs: 1500,
};

type NumericBound = { min: number; max: number; integer: boolean };

const NUMERIC_BOUNDS: Record<
  Exclude<keyof RunSettings, 'retryEnabled' | 'autoCompact'>,
  NumericBound
> = {
  maxToolRounds: { min: 1, max: 500, integer: true },
  maxRetries: { min: 0, max: 10, integer: true },
  retryDelayMs: { min: 0, max: 300000, integer: true },
  toolTimeoutMs: { min: 1000, max: 86400000, integer: true },
  compactThreshold: { min: 1, max: 100, integer: false },
  processFoldDelayMs: { min: 500, max: 3000, integer: true },
};

const BOOLEAN_FIELDS = ['retryEnabled', 'autoCompact'] as const;

function checkNumericField(
  key: keyof RunSettings,
  value: unknown,
): value is number {
  const bound = NUMERIC_BOUNDS[key as keyof typeof NUMERIC_BOUNDS];
  if (!bound || typeof value !== 'number' || !Number.isFinite(value))
    return false;
  if (bound.integer && !Number.isInteger(value)) return false;
  return value >= bound.min && value <= bound.max;
}

function isKnownKey(key: string): key is keyof RunSettings {
  return Object.hasOwn(DEFAULT_RUN_SETTINGS, key);
}

/**
 * Read the persisted partial and merge it over the defaults. Any stored value
 * that is not a valid RunSettings field falls back to its default individually.
 */
export async function getRunSettings(): Promise<RunSettings> {
  const stored = await StorageUtil.getItem<Partial<RunSettings> | null>(
    RUN_SETTINGS_STORAGE_KEY,
    null,
    SETTINGS_FILE,
  );
  const settings: RunSettings = { ...DEFAULT_RUN_SETTINGS };
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    return settings;
  for (const [key, value] of Object.entries(stored)) {
    if (!isKnownKey(key)) continue;
    if (BOOLEAN_FIELDS.includes(key as (typeof BOOLEAN_FIELDS)[number])) {
      if (typeof value === 'boolean')
        (settings as Record<string, unknown>)[key] = value;
    } else if (checkNumericField(key, value)) {
      (settings as Record<string, unknown>)[key] = value;
    }
  }
  return settings;
}

/**
 * Validate a patch field by field, then persist it merged over the current
 * settings. Throws when any field is invalid (nothing is written) or when the
 * storage write fails. Saves are chained so concurrent callers each merge over
 * the state the previous save produced.
 */
export const RUN_SETTINGS_CHANGED = 'chatless:run-settings-changed';
function notifySettingsChanged() {
  if (typeof window !== 'undefined')
    window.dispatchEvent(new Event(RUN_SETTINGS_CHANGED));
}

let saveChain: Promise<unknown> = Promise.resolve();

export function setRunSettings(
  patch: Partial<RunSettings>,
): Promise<RunSettings> {
  const run = saveChain.then(async () => {
    for (const [key, value] of Object.entries(patch)) {
      if (!isKnownKey(key)) throw new Error(`Unknown run setting key: ${key}`);
      if (value === undefined) continue;
      const valid = BOOLEAN_FIELDS.includes(
        key as (typeof BOOLEAN_FIELDS)[number],
      )
        ? typeof value === 'boolean'
        : checkNumericField(key, value);
      if (!valid)
        throw new Error(
          `Invalid value for run setting "${key}": ${String(value)}`,
        );
    }
    const current = await getRunSettings();
    const next: RunSettings = { ...current, ...patch } as RunSettings;
    const ok = await StorageUtil.setItem(
      RUN_SETTINGS_STORAGE_KEY,
      next,
      SETTINGS_FILE,
    );
    if (!ok) throw new Error('Failed to persist agent run settings');
    notifySettingsChanged();
    return next;
  });
  // Keep the chain alive even when a save fails; the next caller still merges
  // over whatever actually reached storage.
  saveChain = run.catch(() => undefined);
  return run;
}

/** Remove the stored key so subsequent reads answer the defaults. Throws on storage failure. */
export function resetRunSettings(): Promise<void> {
  const reset = saveChain.then(async () => {
    const ok = await StorageUtil.removeItem(
      RUN_SETTINGS_STORAGE_KEY,
      SETTINGS_FILE,
    );
    if (!ok) throw new Error('Failed to reset agent run settings');
    notifySettingsChanged();
  });
  saveChain = reset.catch(() => undefined);
  return reset;
}
