import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Enablement has to survive a restart and reach a picker that is already open, so
 * the seam is the repository: what reaches the store, what comes back after a
 * reload, and who is told when it changes. The store is a fake so "reached the
 * disk" is something the test can read instead of infer.
 */
const store = vi.hoisted(() => ({
  names: new Map<string, string[]>(),
  labels: new Map<string, Record<string, string>>(),
  enablement: new Map<string, Record<string, boolean>>(),
  lastFetchAt: new Map<string, number>(),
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
      getModelsLastFetchAt: async (provider: string) =>
        store.lastFetchAt.has(provider)
          ? (store.lastFetchAt.get(provider) as number)
          : null,
      setModelsLastFetchAt: async (provider: string, at: number) => {
        store.lastFetchAt.set(provider, at);
        return true;
      },
    },
  },
}));

// The built-in seed list is what a model with no record falls back to; a table the
// test owns keeps the fixtures readable.
vi.mock('@/lib/provider/staticModels', () => ({
  getStaticModels: (providerName: string) =>
    (store.staticSeeds.get(providerName) ?? []).map((id: string) => ({
      id,
      label: id,
    })),
}));

import { defaultCacheManager } from '@/lib/cache/CacheManager';
import { modelRepository } from '@/lib/provider/ModelRepository';

const providerName = (caseName: string) =>
  `__test_enablement_${caseName}_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;

const row = (provider: string, name: string, extra?: Record<string, unknown>) =>
  ({ provider, name, aliases: [name], ...(extra || {}) }) as any;

const settled = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

afterEach(async () => {
  await defaultCacheManager.clear();
  store.names.clear();
  store.labels.clear();
  store.enablement.clear();
  store.lastFetchAt.clear();
  store.staticSeeds.clear();
});

describe('model enablement through the repository', () => {
  it('keeps exactly the enabled models of a provider across a reload', async () => {
    const provider = providerName('two_of_five');
    await modelRepository.save(provider, [
      row(provider, 'm1'),
      row(provider, 'm2'),
      row(provider, 'm3'),
      row(provider, 'm4'),
      row(provider, 'm5'),
    ]);

    await modelRepository.setEnablement(provider, { m2: true, m4: true });

    // A reload is a cold read: the in-memory list is gone, only the store is left.
    await defaultCacheManager.evict(`models:${provider}`);
    const rows = await modelRepository.get(provider);
    expect(rows?.map((m: any) => [m.name, m.enabled])).toEqual([
      ['m1', false],
      ['m2', true],
      ['m3', false],
      ['m4', true],
      ['m5', false],
    ]);
    expect(store.enablement.get(provider)).toEqual({ m2: true, m4: true });
  });

  it('enables the built-in seeds with no record and records the tick that turns one off', async () => {
    const provider = providerName('seeds');
    store.staticSeeds.set(provider, ['seed-a', 'seed-b']);
    await modelRepository.save(provider, [
      row(provider, 'seed-a'),
      row(provider, 'seed-b'),
      row(provider, 'fetched-c'),
    ]);

    let rows = await modelRepository.get(provider);
    expect(rows?.map((m: any) => [m.name, m.enabled])).toEqual([
      ['seed-a', true],
      ['seed-b', true],
      ['fetched-c', false],
    ]);
    // Absence is the answer for the seeds too: nothing had to be written for them.
    expect(store.enablement.get(provider)).toBeUndefined();

    await modelRepository.setEnablement(provider, {
      'seed-a': false,
      'fetched-c': true,
    });
    await defaultCacheManager.evict(`models:${provider}`);
    rows = await modelRepository.get(provider);
    expect(rows?.map((m: any) => [m.name, m.enabled])).toEqual([
      ['seed-a', false],
      ['seed-b', true],
      ['fetched-c', true],
    ]);
    expect(store.enablement.get(provider)).toEqual({
      'seed-a': false,
      'fetched-c': true,
    });
  });

  it('writes a tick-only change even though the names are unchanged', async () => {
    const provider = providerName('tick_only');
    await modelRepository.save(provider, [
      row(provider, 'm1', { enabled: true }),
      row(provider, 'm2', { enabled: false }),
    ]);
    expect(store.enablement.get(provider)).toEqual({ m1: true });

    // Same names, same labels, different ticks: still not the same list.
    await modelRepository.save(provider, [
      row(provider, 'm1', { enabled: false }),
      row(provider, 'm2', { enabled: true }),
    ]);

    expect(store.enablement.get(provider)).toEqual({ m1: false, m2: true });
    await defaultCacheManager.evict(`models:${provider}`);
    const rows = await modelRepository.get(provider);
    expect(rows?.map((m: any) => [m.name, m.enabled])).toEqual([
      ['m1', false],
      ['m2', true],
    ]);
  });

  it('tells an open picker about a tick without a reload', async () => {
    const provider = providerName('broadcast');
    await modelRepository.save(provider, [
      row(provider, 'm1'),
      row(provider, 'm2'),
    ]);

    const notified: string[] = [];
    const offAll = modelRepository.subscribeAll((p) => notified.push(p));
    let seen: any[] | undefined;
    const offOne = modelRepository.subscribe(provider, (models) => {
      seen = models as any[];
    });

    await modelRepository.setEnablement(provider, { m1: true });
    await settled();

    offAll();
    offOne();

    expect(notified).toEqual([provider]);
    expect(seen?.map((m: any) => [m.name, m.enabled])).toEqual([
      ['m1', true],
      ['m2', false],
    ]);
  });

  it('keeps the last fetch time per provider', async () => {
    const provider = providerName('last_fetch');
    const other = providerName('last_fetch_other');
    expect(await modelRepository.getLastFetchAt(provider)).toBeNull();

    await modelRepository.setLastFetchAt(provider, 1700000000000);

    expect(await modelRepository.getLastFetchAt(provider)).toBe(1700000000000);
    expect(await modelRepository.getLastFetchAt(other)).toBeNull();
  });
});
