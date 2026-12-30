/**
 * Run settings persistence for the agent-reliability design:
 * - defaults come from DEFAULT_RUN_SETTINGS,
 * - a stored partial is merged over the defaults field by field,
 * - invalid stored values fall back to their default (a corrupted store must never
 *   hand a broken budget to the runner),
 * - saves validate first, then persist under the dedicated `agent_run_settings` key
 *   in `mcp-settings.json` (a separate key: the MCP authorization and experience
 *   configs live in the same file and must not be touched),
 * - concurrent saves are serialized so two writes cannot lose an update,
 * - a failed storage write surfaces as an error instead of a silent success,
 * - reset removes the stored key so reads answer the defaults again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rows = new Map<string, unknown>();

const storageMock = vi.hoisted(() => ({
  getItem: vi.fn(
    async (_key: string, defaultValue: unknown = null, _storeName?: string) =>
      defaultValue,
  ),
  setItem: vi.fn(
    async (_key: string, _value: unknown, _storeName?: string) => true,
  ),
  removeItem: vi.fn(async (_key: string, _storeName?: string) => true),
}));

vi.mock('@/lib/storage', () => ({
  default: {
    getItem: (...args: Parameters<typeof storageMock.getItem>) => {
      const [key, defaultValue, storeName] = args;
      if (storeName !== 'mcp-settings.json') {
        throw new Error(`unexpected store file: ${String(storeName)}`);
      }
      return storageMock.getItem(key, defaultValue, storeName);
    },
    setItem: (...args: Parameters<typeof storageMock.setItem>) => {
      const [key, value, storeName] = args;
      if (storeName !== 'mcp-settings.json') {
        throw new Error(`unexpected store file: ${String(storeName)}`);
      }
      return storageMock.setItem(key, value);
    },
    removeItem: storageMock.removeItem,
  },
}));

import {
  DEFAULT_RUN_SETTINGS,
  getRunSettings,
  resetRunSettings,
  setRunSettings,
  RUN_SETTINGS_STORAGE_KEY,
} from '../runSettings';

const SETTINGS_FILE = 'mcp-settings.json';

function seedStored(partial: unknown) {
  rows.set(RUN_SETTINGS_STORAGE_KEY, partial);
}

beforeEach(() => {
  rows.clear();
  storageMock.getItem.mockImplementation(
    async (key: string, defaultValue: unknown = null, _storeName?: string) =>
      rows.has(key) ? rows.get(key) : defaultValue,
  );
  storageMock.setItem.mockImplementation(
    async (key: string, value: unknown) => {
      rows.set(key, value);
      return true;
    },
  );
  storageMock.removeItem.mockImplementation(async (key: string) => {
    rows.delete(key);
    return true;
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('getRunSettings', () => {
  it('answers the defaults when nothing is stored', async () => {
    expect(await getRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
  });

  it('defaults processFoldDelayMs to 1500', async () => {
    expect(DEFAULT_RUN_SETTINGS.processFoldDelayMs).toBe(1500);
    expect((await getRunSettings()).processFoldDelayMs).toBe(1500);
  });

  it('accepts a stored processFoldDelayMs at the bounds of its range', async () => {
    seedStored({ processFoldDelayMs: 500 });
    expect((await getRunSettings()).processFoldDelayMs).toBe(500);
    seedStored({ processFoldDelayMs: 3000 });
    expect((await getRunSettings()).processFoldDelayMs).toBe(3000);
  });

  it('falls back to the default for an out-of-range or non-integer processFoldDelayMs', async () => {
    for (const bad of [400, 3100, 1500.5]) {
      seedStored({ processFoldDelayMs: bad });
      expect((await getRunSettings()).processFoldDelayMs).toBe(
        DEFAULT_RUN_SETTINGS.processFoldDelayMs,
      );
    }
  });

  it('merges a stored partial over the defaults', async () => {
    seedStored({ maxToolRounds: 20, retryEnabled: false });
    expect(await getRunSettings()).toEqual({
      ...DEFAULT_RUN_SETTINGS,
      maxToolRounds: 20,
      retryEnabled: false,
    });
  });

  it('falls back to defaults for corrupted stored values', async () => {
    seedStored({
      maxToolRounds: -5,
      retryEnabled: 'yes',
      maxRetries: Number.NaN,
      retryDelayMs: 'fast',
      toolTimeoutMs: 0,
      autoCompact: 1,
      compactThreshold: 250,
    });
    expect(await getRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
  });

  it('keeps valid stored values even when siblings are corrupted', async () => {
    seedStored({ maxToolRounds: 12, compactThreshold: 'nope' });
    const settings = await getRunSettings();
    expect(settings.maxToolRounds).toBe(12);
    expect(settings.compactThreshold).toBe(
      DEFAULT_RUN_SETTINGS.compactThreshold,
    );
  });
});

describe('setRunSettings', () => {
  it('persists a validated patch merged over the current settings', async () => {
    seedStored({ maxToolRounds: 10 });
    const saved = await setRunSettings({ maxRetries: 2 });
    expect(saved).toEqual({
      ...DEFAULT_RUN_SETTINGS,
      maxToolRounds: 10,
      maxRetries: 2,
    });
    expect(rows.get(RUN_SETTINGS_STORAGE_KEY)).toEqual(saved);
  });

  it('rejects an invalid patch and writes nothing', async () => {
    await expect(setRunSettings({ maxToolRounds: 0 })).rejects.toThrow();
    expect(storageMock.setItem).not.toHaveBeenCalled();
    expect(await getRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
  });

  it('rejects an out-of-range or non-integer processFoldDelayMs and writes nothing', async () => {
    for (const bad of [400, 3100, 1500.5]) {
      await expect(
        setRunSettings({ processFoldDelayMs: bad }),
      ).rejects.toThrow();
    }
    expect(storageMock.setItem).not.toHaveBeenCalled();
  });

  it('surfaces a failed storage write instead of reporting success', async () => {
    storageMock.setItem.mockResolvedValueOnce(false);
    await expect(setRunSettings({ maxToolRounds: 30 })).rejects.toThrow();
  });

  it('serializes concurrent saves so neither update is lost', async () => {
    const [a, b] = await Promise.all([
      setRunSettings({ maxToolRounds: 7 }),
      setRunSettings({ maxRetries: 1 }),
    ]);
    // Serialized: the second save merged over the first, so the final state holds both.
    expect(a.maxToolRounds).toBe(7);
    expect(b).toEqual({
      ...DEFAULT_RUN_SETTINGS,
      maxToolRounds: 7,
      maxRetries: 1,
    });
    expect(rows.get(RUN_SETTINGS_STORAGE_KEY)).toEqual(b);
  });
});

describe('resetRunSettings', () => {
  it('orders reset after an in-flight save', async () => {
    await Promise.all([
      setRunSettings({ maxToolRounds: 4 }),
      resetRunSettings(),
    ]);
    expect(await getRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
  });
  it('removes the stored key and answers the defaults again', async () => {
    await setRunSettings({ maxToolRounds: 3 });
    seedStored({ maxToolRounds: 3 });
    await resetRunSettings();
    expect(await getRunSettings()).toEqual(DEFAULT_RUN_SETTINGS);
    expect(rows.has(RUN_SETTINGS_STORAGE_KEY)).toBe(false);
  });

  it('surfaces a failed reset', async () => {
    storageMock.removeItem.mockResolvedValueOnce(false);
    await expect(resetRunSettings()).rejects.toThrow();
  });
});

describe('storage layout', () => {
  it('uses a dedicated key inside mcp-settings.json', async () => {
    await getRunSettings();
    expect(storageMock.getItem).toHaveBeenCalledWith(
      RUN_SETTINGS_STORAGE_KEY,
      null,
      SETTINGS_FILE,
    );
  });
});
