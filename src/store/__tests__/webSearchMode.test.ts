import { beforeEach, describe, expect, it, vi } from 'vitest';

const persisted = new Map<string, unknown>();
const flags = { failReads: false, failWrites: false };
let deferredRead: Promise<unknown> | null = null;

const storage = {
  getItemStrict: vi.fn(async (key: string, storeName = 'app-storage.json') => {
    if (deferredRead) {
      const pending = deferredRead;
      deferredRead = null;
      return pending;
    }
    if (flags.failReads) throw new Error('read failed');
    return persisted.has(`${storeName}:${key}`)
      ? persisted.get(`${storeName}:${key}`)
      : null;
  }),
  getItem: vi.fn(async (_key: string, fallback: unknown) => fallback),
  setItem: vi.fn(
    async (key: string, value: unknown, storeName = 'app-storage.json') => {
      if (flags.failWrites) return false;
      persisted.set(`${storeName}:${key}`, value);
      return true;
    },
  ),
};
vi.mock('@/lib/storage', () => ({ default: storage }));

const FILE = 'web-search-settings.json';
const KEY = 'web_search_config';

async function loadStore() {
  vi.resetModules();
  return import('../webSearchStore');
}

function seed(value: unknown) {
  persisted.set(`${FILE}:${KEY}`, value);
}

function persistedConfig() {
  return persisted.get(`${FILE}:${KEY}`) as Record<string, unknown>;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  persisted.clear();
  flags.failReads = false;
  flags.failWrites = false;
  deferredRead = null;
  vi.clearAllMocks();
});

describe('webSearchStore mode', () => {
  it('starts a new install at off / unchosen / disabled once hydrated', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState()).toMatchObject({
      initialized: true,
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
    });
  });

  it('maps a persisted legacy bool to a chosen mode, including false', async () => {
    seed({ isWebSearchEnabled: true, provider: 'brave' });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'smart',
      modeChosen: true,
      isWebSearchEnabled: true,
      provider: 'brave',
    });

    seed({ isWebSearchEnabled: false });
    const reloaded = await loadStore();
    await reloaded.useWebSearchStore.getState()._load();
    expect(reloaded.useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      modeChosen: true,
      isWebSearchEnabled: false,
    });
  });

  it('restores a persisted mode and keeps credentials', async () => {
    seed({
      mode: 'prefer',
      modeChosen: true,
      isWebSearchEnabled: true,
      apiKeyBrave: 'secret',
      tavilyMaxResults: 9,
    });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'prefer',
      modeChosen: true,
      isWebSearchEnabled: true,
      apiKeyBrave: 'secret',
      tavilyMaxResults: 9,
    });
  });

  it('fails closed when persisted mode and legacy bool disagree', async () => {
    for (const saved of [
      { mode: 'prefer', isWebSearchEnabled: false },
      { mode: 'off', isWebSearchEnabled: true },
    ]) {
      seed(saved);
      const { useWebSearchStore } = await loadStore();
      await useWebSearchStore.getState()._load();
      expect(useWebSearchStore.getState()).toMatchObject({
        mode: 'off',
        modeChosen: true,
        isWebSearchEnabled: false,
      });
    }
  });

  it('fails closed on an invalid persisted mode', async () => {
    seed({ mode: 'always', isWebSearchEnabled: true });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      isWebSearchEnabled: false,
    });
  });

  it('keeps initialized false when hydration fails', async () => {
    flags.failReads = true;
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState()).toMatchObject({
      initialized: false,
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
    });
  });

  it('setMode persists mode, legacy bool and credentials and returns true', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    useWebSearchStore.getState().setBraveConfig({ apiKeyBrave: 'k' });
    await flush();

    expect(await useWebSearchStore.getState().setMode('prefer')).toBe(true);
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'prefer',
      modeChosen: true,
      isWebSearchEnabled: true,
    });
    expect(persistedConfig()).toMatchObject({
      mode: 'prefer',
      modeChosen: true,
      isWebSearchEnabled: true,
      apiKeyBrave: 'k',
    });

    const reloaded = await loadStore();
    await reloaded.useWebSearchStore.getState()._load();
    expect(reloaded.useWebSearchStore.getState()).toMatchObject({
      mode: 'prefer',
      modeChosen: true,
      isWebSearchEnabled: true,
      apiKeyBrave: 'k',
    });
  });

  it('setMode waits for async hydration before writing', async () => {
    let resolveRead!: (value: unknown) => void;
    deferredRead = new Promise((resolve) => {
      resolveRead = resolve;
    });
    const { useWebSearchStore } = await loadStore();
    const pending = useWebSearchStore.getState().setMode('smart');
    resolveRead({ isWebSearchEnabled: false });
    expect(await pending).toBe(true);
    expect(useWebSearchStore.getState()).toMatchObject({
      initialized: true,
      mode: 'smart',
      modeChosen: true,
      isWebSearchEnabled: true,
    });
  });

  it('setMode returns false without publishing when the write is not acknowledged', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    storage.setItem.mockResolvedValueOnce(false);
    expect(await useWebSearchStore.getState().setMode('prefer')).toBe(false);
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
    });
    // A failed edit is not carried into the next acknowledged write.
    expect(await useWebSearchStore.getState().setMode('smart')).toBe(true);
    expect(persistedConfig()).toMatchObject({
      mode: 'smart',
      isWebSearchEnabled: true,
    });
  });

  it('serializes concurrent setMode writes so a split failure keeps order', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    storage.setItem.mockResolvedValueOnce(false);
    const first = useWebSearchStore.getState().setMode('prefer');
    const second = useWebSearchStore.getState().setMode('smart');
    expect(await Promise.all([first, second])).toEqual([false, true]);
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'smart',
      modeChosen: true,
      isWebSearchEnabled: true,
    });
    expect(persistedConfig()).toMatchObject({ mode: 'smart' });
  });

  it('rejects an invalid mode at runtime', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(await useWebSearchStore.getState().setMode('always' as never)).toBe(
      false,
    );
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      modeChosen: false,
    });
  });

  it('saving unrelated settings does not auto-consent on a new install', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    useWebSearchStore.getState().setSearchProvider('brave');
    useWebSearchStore.getState().setBraveConfig({ apiKeyBrave: 'k' });
    await flush();
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
      provider: 'brave',
    });
    expect(persistedConfig()).toMatchObject({
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
    });
  });

  it('legacy toggle stays working and marks the mode chosen', async () => {
    seed({ isWebSearchEnabled: false });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    await expect(
      useWebSearchStore.getState().toggleWebSearch(true),
    ).resolves.toBe(true);
    expect(useWebSearchStore.getState()).toMatchObject({
      isWebSearchEnabled: true,
      mode: 'smart',
      modeChosen: true,
    });
    await expect(
      useWebSearchStore.getState().toggleWebSearch(false),
    ).resolves.toBe(true);
    expect(useWebSearchStore.getState()).toMatchObject({
      isWebSearchEnabled: false,
      mode: 'off',
      modeChosen: true,
    });
    expect(persistedConfig()).toMatchObject({
      isWebSearchEnabled: false,
      mode: 'off',
      modeChosen: true,
    });
  });

  it('legacy toggle does not publish when the write is not acknowledged', async () => {
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    storage.setItem.mockResolvedValueOnce(false);
    await expect(
      useWebSearchStore.getState().toggleWebSearch(true),
    ).resolves.toBe(false);
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
    });
    await expect(
      useWebSearchStore.getState().toggleWebSearch(true),
    ).resolves.toBe(true);
    expect(persistedConfig()).toMatchObject({
      mode: 'smart',
      isWebSearchEnabled: true,
    });
  });

  it('keeps modeChosen false on restart after an unrelated save', async () => {
    seed({
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
      provider: 'brave',
      apiKeyBrave: 'k',
    });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState()).toMatchObject({
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
      provider: 'brave',
      apiKeyBrave: 'k',
    });
  });

  it('never enables when persisted modeChosen is false, and rejects corrupt trio values', async () => {
    for (const [saved, expected] of [
      [
        { mode: 'prefer', modeChosen: false, isWebSearchEnabled: true },
        { mode: 'off', modeChosen: false, isWebSearchEnabled: false },
      ],
      [
        { mode: 'prefer', modeChosen: 'yes', isWebSearchEnabled: true },
        { mode: 'off', modeChosen: true, isWebSearchEnabled: false },
      ],
      [
        { mode: 'prefer', modeChosen: true, isWebSearchEnabled: 'true' },
        { mode: 'off', modeChosen: true, isWebSearchEnabled: false },
      ],
      [
        { isWebSearchEnabled: 1 },
        { mode: 'off', modeChosen: true, isWebSearchEnabled: false },
      ],
    ] as const) {
      seed(saved);
      const { useWebSearchStore } = await loadStore();
      await useWebSearchStore.getState()._load();
      expect(useWebSearchStore.getState()).toMatchObject(expected);
    }
  });

  it('does not overwrite persisted settings when hydration failed', async () => {
    seed({
      provider: 'brave',
      apiKeyBrave: 'keep-me',
      mode: 'smart',
      modeChosen: true,
      isWebSearchEnabled: true,
    });
    flags.failReads = true;
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    useWebSearchStore.getState().setSearchProvider('bing');
    useWebSearchStore.getState().setBraveConfig({ apiKeyBrave: 'clobbered' });
    await flush();
    expect(useWebSearchStore.getState()).toMatchObject({ initialized: false });
    expect(persistedConfig()).toMatchObject({
      provider: 'brave',
      apiKeyBrave: 'keep-me',
    });
  });

  it('applies a patch queued during hydration instead of letting the late read clobber it', async () => {
    let resolveRead!: (value: unknown) => void;
    deferredRead = new Promise((resolve) => {
      resolveRead = resolve;
    });
    const { useWebSearchStore } = await loadStore();
    useWebSearchStore.getState().setSearchProvider('brave');
    resolveRead({
      provider: 'duckduckgo',
      mode: 'off',
      modeChosen: false,
      isWebSearchEnabled: false,
    });
    await flush();
    expect(useWebSearchStore.getState()).toMatchObject({
      initialized: true,
      provider: 'brave',
      modeChosen: false,
    });
    expect(persistedConfig()).toMatchObject({
      provider: 'brave',
      mode: 'off',
      modeChosen: false,
    });
  });

  it('does not silently switch recipients after a damaged conversation selection', async () => {
    seed({
      provider: 'duckduckgo',
      conversationProviders: { c: 'unknown' },
      mode: 'smart',
      modeChosen: true,
      isWebSearchEnabled: true,
    });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    expect(useWebSearchStore.getState().isWebSearchEnabled).toBe(false);
  });

  it('sanitizes persisted field types and drops unknown keys', async () => {
    seed({
      mode: 'smart',
      modeChosen: true,
      isWebSearchEnabled: true,
      provider: 'bogus',
      apiKeyBrave: 123,
      tavilyMaxResults: '9',
      extraFn: () => 'leak',
    });
    const { useWebSearchStore } = await loadStore();
    await useWebSearchStore.getState()._load();
    const state = useWebSearchStore.getState();
    // Never send to a fallback service when the configured recipient is invalid.
    expect(state).toMatchObject({
      mode: 'off',
      isWebSearchEnabled: false,
      apiKeyBrave: '',
      tavilyMaxResults: 5,
    });
    expect('extraFn' in state).toBe(false);
  });
});
