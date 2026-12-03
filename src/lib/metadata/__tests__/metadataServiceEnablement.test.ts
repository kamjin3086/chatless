import { describe, expect, it, vi } from 'vitest';

/**
 * The chooser asks the metadata projection which models a provider offers, so a
 * tick that does not survive this projection never reaches the conversation. The
 * two repositories are the seam: the projection is judged by what it hands out.
 */
const mocks = vi.hoisted(() => ({
  providers: [] as unknown[],
  models: new Map<string, unknown[]>(),
  modelListChanged: null as null | (() => void),
}));

vi.mock('@/lib/provider/ProviderRepository', () => ({
  providerRepository: {
    getAll: async () => mocks.providers,
    subscribe: () => () => {},
  },
}));

vi.mock('@/lib/provider/ModelRepository', () => ({
  modelRepository: {
    get: async (provider: string) => mocks.models.get(provider) ?? [],
    subscribeAll: (cb: (provider: string) => void) => {
      mocks.modelListChanged = () => cb('any');
      return () => {};
    },
  },
}));

// Avatars are a browser concern; this test is about the model rows.
vi.mock('@/lib/utils/logoService', () => ({ getAvatarSync: () => 'data:,' }));

import { metadataService } from '@/lib/metadata/MetadataService';

const settled = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe('the chooser projection carries model enablement', () => {
  it('lists only the enabled models as enabled for a provider', async () => {
    mocks.providers = [
      { name: 'OpenAI', url: 'https://api.test', requiresKey: true },
    ];
    mocks.models.set('OpenAI', [
      { name: 'gpt-4o', aliases: ['gpt-4o'], label: 'GPT-4o', enabled: true },
      {
        name: 'gpt-4o-mini',
        aliases: [],
        label: 'GPT-4o mini',
        enabled: false,
      },
      { name: 'o3', aliases: [] },
    ]);

    mocks.modelListChanged?.();
    await settled();

    const provider = metadataService.get().find((p) => p.name === 'OpenAI');
    expect(provider?.models.map((m) => [m.name, m.enabled])).toEqual([
      ['gpt-4o', true],
      ['gpt-4o-mini', false],
      ['o3', undefined],
    ]);
    // The fields the chooser already relied on stay put.
    expect(provider?.models[0].label).toBe('GPT-4o');
  });

  it('re-projects the list when the model list changes again', async () => {
    mocks.models.set('OpenAI', [
      { name: 'gpt-4o', aliases: ['gpt-4o'], label: 'GPT-4o', enabled: false },
    ]);

    mocks.modelListChanged?.();
    await settled();

    const provider = metadataService.get().find((p) => p.name === 'OpenAI');
    expect(provider?.models.map((m) => [m.name, m.enabled])).toEqual([
      ['gpt-4o', false],
    ]);
  });
});
