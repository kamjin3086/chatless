import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A model the user types in by hand is a decision to use it (#280), so the add has to
 * record the tick as well as the row - otherwise the id lands in the list unticked and
 * the picker hides it until the user finds the model panel. The store is a fake so the
 * recorded tick is something the test reads instead of infers.
 */
const store = vi.hoisted(() => ({
  names: new Map<string, string[]>(),
  labels: new Map<string, Record<string, string>>(),
  enablement: new Map<string, Record<string, boolean>>(),
  staticSeeds: new Map<string, string[]>(),
}));

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getProviderModels: async (provider: string) =>
        store.names.get(provider) ?? [],
      setProviderModels: async (provider: string, names: string[]) => {
        store.names.set(provider, [...names]);
        return true;
      },
      getModelLabels: async (provider: string) =>
        store.labels.get(provider) ?? {},
      setModelLabel: async (
        provider: string,
        modelId: string,
        label: string,
      ) => {
        const record = store.labels.get(provider) ?? {};
        record[modelId] = label;
        store.labels.set(provider, record);
        return true;
      },
      getModelEnablement: async (provider: string) =>
        store.enablement.get(provider) ?? {},
      setModelEnablement: async (
        provider: string,
        enabled: Record<string, boolean>,
      ) => {
        store.enablement.set(provider, { ...enabled });
        return true;
      },
    },
  },
}));

vi.mock('@/lib/provider/staticModels', () => ({
  getStaticModels: (providerName: string) =>
    (store.staticSeeds.get(providerName) ?? []).map((id: string) => ({
      id,
      label: id,
    })),
}));

import { defaultCacheManager } from '@/lib/cache/CacheManager';
import { mergeManualModels } from '@/lib/provider/manualModelAdd';
import { modelRepository } from '@/lib/provider/ModelRepository';

const providerName = (caseName: string) =>
  `__test_manual_enablement_${caseName}_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;

const row = (provider: string, name: string) => ({
  provider,
  name,
  aliases: [name],
});

/** What the dialog does: read the cached list, merge the typed rows, save it back. */
const addByHand = async (
  provider: string,
  inputs: Array<{ id: string; label: string }>,
) => {
  const existing = (await modelRepository.get(provider)) ?? [];
  await modelRepository.save(
    provider,
    mergeManualModels(provider, existing, inputs),
  );
};

/** A cold read: the in-memory list is gone, so the answer came from what was stored. */
const readBack = async (provider: string) => {
  await defaultCacheManager.evict(`models:${provider}`);
  return (await modelRepository.get(provider)) ?? [];
};

afterEach(async () => {
  await defaultCacheManager.clear();
  store.names.clear();
  store.labels.clear();
  store.enablement.clear();
  store.staticSeeds.clear();
});

describe('a hand-added model id arrives enabled', () => {
  it('records the added id as enabled, with no other row changing state', async () => {
    const provider = providerName('new_id');
    await modelRepository.save(provider, [
      row(provider, 'on-model'),
      row(provider, 'off-model'),
    ]);
    await modelRepository.setEnablement(provider, {
      'on-model': true,
      'off-model': false,
    });

    await addByHand(provider, [{ id: 'some-model-id', label: '' }]);

    expect(store.enablement.get(provider)).toEqual({
      'on-model': true,
      'off-model': false,
      'some-model-id': true,
    });
    // The picker reads the row list, and it sees the tick without a reload too.
    expect(
      (await modelRepository.get(provider))?.map((m) => [m.name, m.enabled]),
    ).toEqual([
      ['on-model', true],
      ['off-model', false],
      ['some-model-id', true],
    ]);
    const rows = await readBack(provider);
    expect(rows.map((m) => [m.name, m.enabled])).toEqual([
      ['on-model', true],
      ['off-model', false],
      ['some-model-id', true],
    ]);
  });

  it('does not tick an existing unchecked id that is added again', async () => {
    const provider = providerName('readd');
    await modelRepository.save(provider, [row(provider, 'qwen-test')]);
    await modelRepository.setEnablement(provider, { 'qwen-test': false });

    await addByHand(provider, [{ id: 'qwen-test', label: '我的模型' }]);

    // The duplicate renames the row; ticking it stays the panel's decision.
    expect(store.enablement.get(provider)).toEqual({ 'qwen-test': false });
    const rows = await readBack(provider);
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe('我的模型');
    expect(rows[0].enabled).toBe(false);
  });
});
