/**
 * #173: the parameter boundary in the real `storage.ts` must not swallow a failed read.
 * The generic `getItem` hands back its default on any error, which is indistinguishable
 * from "nothing stored" - for a parameter bag the migration and the guarded writer act on
 * what a read returns, so a failed read that looks like an empty store would let a save
 * overwrite a record nobody saw. These tests drive the real `specializedStorage.models`
 * over a fake Tauri store: a failed read rejects, a working read answers, and a context
 * with no store at all (server-side rendering) still answers null.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { Store } from '@tauri-apps/plugin-store';

const rows = new Map<string, unknown>();

const fakeStore = {
  get: vi.fn(async (key: string) => rows.get(key) ?? null),
  set: vi.fn(async () => {}),
  delete: vi.fn(async () => {}),
  save: vi.fn(async () => {}),
  keys: vi.fn(async () => [...rows.keys()]),
  has: vi.fn(async (key: string) => rows.has(key)),
  clear: vi.fn(async () => {}),
  length: vi.fn(async () => rows.size),
};

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: { load: vi.fn() },
}));

import { specializedStorage } from '@/lib/storage';

describe('a context with no store at all', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('answers null, because nothing is stored there by design', async () => {
    // No window: server-side rendering. "No store" is the truth there, not a failure.
    expect(
      await specializedStorage.models.getModelParameters('openai', 'gpt-ssr'),
    ).toBeNull();
    expect(
      await specializedStorage.models.getSessionParameters('conv-ssr'),
    ).toBeNull();
  });
});

describe('the parameter boundary is strict', () => {
  beforeAll(() => {
    vi.mocked(Store.load).mockResolvedValue(fakeStore as never);
  });

  beforeEach(() => {
    rows.clear();
    (globalThis as { window?: unknown }).window = {};
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('refuses to answer "nothing stored" when the store failed to load', async () => {
    // This runs before anything is cached: a load failure is a failed read, not an empty
    // store. (The store cache in StorageUtil is only filled by a successful load.)
    vi.mocked(Store.load).mockRejectedValueOnce(new Error('store load failed'));
    await expect(
      specializedStorage.models.getModelParameters('openai', 'gpt-nostore'),
    ).rejects.toThrow();
  });

  it('rejects a model read the underlying store failed', async () => {
    vi.mocked(fakeStore.get).mockRejectedValueOnce(new Error('disk on fire'));
    await expect(
      specializedStorage.models.getModelParameters('openai', 'gpt-fail'),
    ).rejects.toThrow('disk on fire');
  });

  it('rejects a session read the underlying store failed', async () => {
    vi.mocked(fakeStore.get).mockRejectedValueOnce(new Error('disk on fire'));
    await expect(
      specializedStorage.models.getSessionParameters('conv-fail'),
    ).rejects.toThrow('disk on fire');
  });

  it('answers the stored record when the read works', async () => {
    const record = { schemaVersion: 2, parameters: {} };
    rows.set('openai_gptok_params', record);
    expect(
      await specializedStorage.models.getModelParameters('openai', 'gptok'),
    ).toEqual(record);
    rows.set('session_convok_params', record);
    expect(
      await specializedStorage.models.getSessionParameters('convok'),
    ).toEqual(record);
  });

  it('answers null for a key the store does not hold', async () => {
    expect(
      await specializedStorage.models.getModelParameters('openai', 'gpt-empty'),
    ).toBeNull();
  });
});
