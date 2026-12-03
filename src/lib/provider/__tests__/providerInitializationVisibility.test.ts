import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(async () => [] as unknown[]),
  saveAll: vi.fn(async (_list: unknown[]) => {}),
}));

vi.mock('../ProviderRepository', () => ({
  providerRepository: {
    getAll: mocks.getAll,
    saveAll: mocks.saveAll,
  },
}));
vi.mock('../ModelRepository', () => ({
  modelRepository: { get: async () => [], save: async () => {} },
}));
vi.mock('@/lib/llm/KeyManager', () => ({
  KeyManager: { getProviderKey: async () => null },
}));
vi.mock('../staticModels', () => ({ getStaticModels: () => [] }));
vi.mock('@/lib/llm', () => ({
  initializeLLM: async () => true,
  PROVIDER_ORDER: ['LM Studio', 'Ollama', 'DeepSeek', 'Google AI'],
  ProviderRegistry: {
    allInOrder: (order: string[]) =>
      order.map((name) => ({
        name,
        baseUrl: `https://api.test/${name}`,
        strategy: 'openai',
      })),
  },
}));

import { providerInitializationService } from '../services/ProviderInitializationService';

type Seeded = Array<{ name: string; isVisible: boolean }>;

/**
 * Nothing is pre-checked on a fresh install: a built-in provider that arrives already enabled
 * reads as the app recommending it. The whitelist this replaces was the whole difference
 * between "the app suggested these four" and "the app suggests nothing", so the seam is held
 * by a test rather than by a comment.
 */
describe('what a fresh provider list starts out showing', () => {
  beforeEach(() => {
    mocks.getAll.mockResolvedValue([]);
    mocks.saveAll.mockClear();
  });

  it('seeds every built-in provider but enables none of them', async () => {
    await providerInitializationService.saveInitialProviders();
    const list = mocks.saveAll.mock.calls[0][0] as Seeded;
    expect(list.map((p) => p.name)).toEqual([
      'LM Studio',
      'Ollama',
      'DeepSeek',
      'Google AI',
    ]);
    expect(list.filter((p) => p.isVisible)).toEqual([]);
  });

  it('leaves a choice the user already made alone', async () => {
    mocks.getAll.mockResolvedValue([
      { name: 'LM Studio', url: 'http://localhost:1234/v1', isVisible: true },
      { name: 'Ollama', url: 'http://localhost:11434', isVisible: false },
    ]);
    await providerInitializationService.saveInitialProviders();
    const list = mocks.saveAll.mock.calls[0][0] as Seeded;
    const visible = list.filter((p) => p.isVisible).map((p) => p.name);
    expect(visible).toEqual(['LM Studio']);
  });
});
