import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
const flags = { failReads: false, failWrites: false };
const storage = {
  getItemStrict: vi.fn(async (key: string, storeName = 'app-storage.json') => {
    if (flags.failReads) throw new Error('read failed');
    return store.has(`${storeName}:${key}`)
      ? store.get(`${storeName}:${key}`)
      : null;
  }),
  getItem: vi.fn(async (_key: string, fallback: unknown) => fallback),
  setItem: vi.fn(
    async (key: string, value: unknown, storeName = 'app-storage.json') => {
      if (flags.failWrites) return false;
      store.set(`${storeName}:${key}`, value);
      return true;
    },
  ),
};
vi.mock('@/lib/storage', () => ({ default: storage }));

const FILE = 'tool-call-preferences.json';

async function loadStore() {
  vi.resetModules();
  return import('../toolCallPreferences');
}

beforeEach(() => {
  store.clear();
  flags.failReads = false;
  flags.failWrites = false;
  vi.clearAllMocks();
});

describe('toolCallPreferences storage', () => {
  it('a second window sees durable changes and fails closed on a corrupt snapshot', async () => {
    const { useToolCallPreferences: p } = await loadStore();
    await p.getState().ensureReady();
    store.set(`${FILE}:toolcall_preferences_v2`, {
      globalStrategy: 'disabled',
      providerOverrides: {},
      modelOverrides: {},
    });
    await p.getState().ensureReady();
    expect(p.getState().resolvePreference('custom').strategy).toBe('disabled');
    store.set(`${FILE}:toolcall_preferences_v2`, { bad: true });
    await p.getState().ensureReady();
    expect(p.getState().status).toBe('error');
  });
  it('never publishes unacknowledged settings or carries a failed edit into another write', async () => {
    const { useToolCallPreferences: p } = await loadStore();
    await p.getState().ensureReady();
    storage.setItem.mockResolvedValueOnce(false);
    const a = p
      .getState()
      .setProviderOverride('A', { strategy: 'native', enabled: true });
    const b = p
      .getState()
      .setProviderOverride('B', { strategy: 'disabled', enabled: true });
    expect(p.getState().providerOverrides).toEqual({});
    expect(await Promise.all([a, b])).toEqual([false, true]);
    expect(p.getState().providerOverrides).toEqual({
      B: { strategy: 'disabled', enabled: true },
    });
    const restarted = await loadStore();
    await restarted.useToolCallPreferences.getState().ensureReady();
    expect(
      restarted.useToolCallPreferences.getState().providerOverrides,
    ).toEqual(p.getState().providerOverrides);
  });
  it('rejects invalid rules and preserves unusual exact keys', async () => {
    const { useToolCallPreferences: p } = await loadStore();
    await p.getState().ensureReady();
    expect(
      await p.getState().setModelOverride('a', {
        providerId: 'A',
        modelPattern: '[',
        strategy: 'native',
        enabled: true,
      }),
    ).toBe(false);
    expect(
      await p.getState().setProviderOverride('__proto__', {
        strategy: 'disabled',
        enabled: true,
      }),
    ).toBe(true);
    const restarted = await loadStore();
    await restarted.useToolCallPreferences.getState().ensureReady();
    expect(
      restarted.useToolCallPreferences.getState().resolvePreference('__proto__')
        .strategy,
    ).toBe('disabled');
  });
  it('starts idle and becomes ready after ensureReady loads exact and legacy maps separately', async () => {
    store.set(`${FILE}:toolcall_preferences_v2`, {
      globalStrategy: 'auto',
      modelOverrides: {},
      providerOverrides: { 'My OpenAI': { strategy: 'prompt', enabled: true } },
    });
    store.set(`${FILE}:toolcall_provider_overrides`, {
      openai: { strategy: 'native', enabled: true },
    });
    const { useToolCallPreferences } = await loadStore();
    // The module auto-starts loading on import; ensureReady awaits the same load.
    await useToolCallPreferences.getState().ensureReady();
    expect(useToolCallPreferences.getState()).toMatchObject({
      status: 'ready',
      initialized: true,
      pendingLegacy: true,
      providerOverrides: { 'My OpenAI': { strategy: 'prompt', enabled: true } },
      legacyProviderOverrides: {
        openai: { strategy: 'native', enabled: true },
      },
    });
  });

  it('fails closed to disabled/legacy for an ambiguous inferred-family native entry', async () => {
    store.set(`${FILE}:toolcall_provider_overrides`, {
      openai: { strategy: 'native', enabled: true },
    });
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    expect(
      useToolCallPreferences.getState().resolvePreference('Another OpenAI'),
    ).toEqual({
      strategy: 'disabled',
      scope: 'legacy',
    });
    expect(
      useToolCallPreferences.getState().resolvePreference('Unrelated'),
    ).toEqual({
      strategy: 'auto',
      scope: 'auto',
    });
  });

  it('lets an explicit per-instance selection, including auto, win over legacy', async () => {
    store.set(`${FILE}:toolcall_provider_overrides`, {
      openai: { strategy: 'native', enabled: true },
    });
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    expect(
      await useToolCallPreferences
        .getState()
        .setProviderOverride('Another OpenAI', {
          strategy: 'auto',
          enabled: true,
        }),
    ).toBe(true);
    expect(
      useToolCallPreferences.getState().resolvePreference('Another OpenAI'),
    ).toEqual({
      strategy: 'auto',
      scope: 'provider',
    });
    // Legacy entry is not copied or cleared by the explicit selection.
    expect(store.get(`${FILE}:toolcall_provider_overrides`)).toEqual({
      openai: { strategy: 'native', enabled: true },
    });
  });

  it('persists exact overrides under v2 keys and reports acknowledged writes', async () => {
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    expect(
      await useToolCallPreferences.getState().setProviderOverride('Acme', {
        strategy: 'native',
        enabled: true,
      }),
    ).toBe(true);
    expect(
      (store.get(`${FILE}:toolcall_preferences_v2`) as any).providerOverrides,
    ).toEqual({
      Acme: { strategy: 'native', enabled: true },
    });
    expect(
      await useToolCallPreferences.getState().removeProviderOverride('Acme'),
    ).toBe(true);
    expect(useToolCallPreferences.getState().providerOverrides).toEqual({});
  });

  it('returns false and leaves state unchanged when a write is not acknowledged', async () => {
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    flags.failWrites = true;
    expect(
      await useToolCallPreferences.getState().setProviderOverride('Acme', {
        strategy: 'native',
        enabled: true,
      }),
    ).toBe(false);
    expect(useToolCallPreferences.getState().providerOverrides).toEqual({});
  });

  it('reports error status when initial reads fail', async () => {
    flags.failReads = true;
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    expect(useToolCallPreferences.getState()).toMatchObject({
      status: 'error',
      initialized: false,
    });
  });

  it('forgetProvider removes only that exact instance provider and model overrides', async () => {
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    await useToolCallPreferences
      .getState()
      .setProviderOverride('Acme', { strategy: 'native', enabled: true });
    await useToolCallPreferences
      .getState()
      .setProviderOverride('Beta', { strategy: 'prompt', enabled: true });
    await useToolCallPreferences.getState().setModelOverride('Acme:gpt-.*', {
      providerId: 'Acme',
      modelPattern: 'gpt-.*',
      strategy: 'disabled',
      enabled: true,
    });
    await useToolCallPreferences.getState().setModelOverride('Beta:gpt-.*', {
      providerId: 'Beta',
      modelPattern: 'gpt-.*',
      strategy: 'disabled',
      enabled: true,
    });
    expect(await useToolCallPreferences.getState().forgetProvider('Acme')).toBe(
      true,
    );
    expect(useToolCallPreferences.getState().providerOverrides).toEqual({
      Beta: { strategy: 'prompt', enabled: true },
    });
    expect(
      Object.keys(useToolCallPreferences.getState().modelOverrides),
    ).toEqual(['Beta:gpt-.*']);
  });

  it('resolves exact model, then provider, then global, then auto', async () => {
    const { useToolCallPreferences } = await loadStore();
    await useToolCallPreferences.getState().ensureReady();
    await useToolCallPreferences.getState().setGlobalStrategy('prompt');
    expect(useToolCallPreferences.getState().resolvePreference('Acme')).toEqual(
      {
        strategy: 'prompt',
        scope: 'global',
      },
    );
    await useToolCallPreferences
      .getState()
      .setProviderOverride('Acme', { strategy: 'native', enabled: true });
    expect(useToolCallPreferences.getState().resolvePreference('Acme')).toEqual(
      {
        strategy: 'native',
        scope: 'provider',
      },
    );
    await useToolCallPreferences.getState().setModelOverride('Acme:gpt-.*', {
      providerId: 'Acme',
      modelPattern: 'gpt-.*',
      strategy: 'disabled',
      enabled: true,
    });
    expect(
      useToolCallPreferences.getState().resolvePreference('Acme', 'gpt-4'),
    ).toEqual({
      strategy: 'disabled',
      scope: 'model',
    });
  });
});
