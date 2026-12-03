import { describe, expect, it } from 'vitest';
import { defaultCacheManager } from '@/lib/cache/CacheManager';
import { modelRepository } from '@/lib/provider/ModelRepository';

/**
 * "Identical" used to mean name + label + context window. Enablement is part of the
 * list now, so a tick has to count as a change - otherwise the early return drops it
 * before it reaches the disk. A row that carries no enablement opinion at all is not
 * a change: it defers to whatever is stored, so legacy save paths stay quiet.
 */
describe('ModelRepository.save skips identical lists', () => {
  it('does not notify subscribers when names, labels and ticks are unchanged', async () => {
    const provider = `__test_same_list_${Date.now()}`;
    const models = [
      { provider, name: 'a', aliases: ['a'], label: 'A' },
      { provider, name: 'b', aliases: ['b'], label: 'B' },
    ] as any;

    await modelRepository.save(provider, models);

    let notifies = 0;
    const off = modelRepository.subscribeAll(() => {
      notifies += 1;
    });

    await modelRepository.save(provider, [
      { provider, name: 'a', aliases: ['a'], label: 'A' },
      { provider, name: 'b', aliases: ['b'], label: 'B' },
    ] as any);

    off();
    await defaultCacheManager.evict(`models:${provider}`);

    expect(notifies).toBe(0);
  });

  it('notifies when only the enablement of a model changed', async () => {
    const provider = `__test_ticked_list_${Date.now()}`;
    await modelRepository.save(provider, [
      { provider, name: 'a', aliases: ['a'], label: 'A' },
      { provider, name: 'b', aliases: ['b'], label: 'B' },
    ] as any);

    let notifies = 0;
    const off = modelRepository.subscribeAll(() => {
      notifies += 1;
    });

    // Same names, same labels: only the ticks differ.
    await modelRepository.save(provider, [
      { provider, name: 'a', aliases: ['a'], label: 'A', enabled: true },
      { provider, name: 'b', aliases: ['b'], label: 'B', enabled: false },
    ] as any);

    off();
    await defaultCacheManager.evict(`models:${provider}`);

    expect(notifies).toBe(1);
  });

  it('does not treat a list without enablement opinions as a change', async () => {
    const provider = `__test_no_opinion_${Date.now()}`;
    const ticked = [
      { provider, name: 'a', aliases: ['a'], label: 'A', enabled: true },
    ] as any;
    await modelRepository.save(provider, ticked);

    let notifies = 0;
    const off = modelRepository.subscribeAll(() => {
      notifies += 1;
    });

    await modelRepository.save(provider, [
      { provider, name: 'a', aliases: ['a'], label: 'A' },
    ] as any);

    off();
    await defaultCacheManager.evict(`models:${provider}`);

    expect(notifies).toBe(0);
  });

  it('notifies when the model set actually changes', async () => {
    const provider = `__test_changed_list_${Date.now()}`;
    await modelRepository.save(provider, [
      { provider, name: 'a', aliases: ['a'], label: 'A' },
    ] as any);

    let notifies = 0;
    const off = modelRepository.subscribeAll(() => {
      notifies += 1;
    });

    await modelRepository.save(provider, [
      { provider, name: 'a', aliases: ['a'], label: 'A' },
      { provider, name: 'c', aliases: ['c'], label: 'C' },
    ] as any);

    off();
    await defaultCacheManager.evict(`models:${provider}`);

    expect(notifies).toBe(1);
  });
});
