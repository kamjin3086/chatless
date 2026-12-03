import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelEntity } from '@/lib/provider/types';

/**
 * Ticking a model is the save, so the seam is the use case end to end: what reaches
 * storage, who is told, and what happens to the selections the change invalidates.
 *
 * Three things are promised here. The change lands immediately, because a tick that
 * waits for a save button is a tick the user does not trust. A screen already showing
 * the list hears about it, so it stops offering a model nobody enabled. And if the
 * change turns off the model this conversation is sending with - or the global default
 * - the app stops using one the user just switched off, and reports how many went off
 * so the caller can name the count in one toast.
 *
 * None of it costs a request: turning a model back on is a decision about rows the app
 * already has.
 */
const store = vi.hoisted(() => ({
  names: new Map<string, string[]>(),
  labels: new Map<string, Record<string, string>>(),
  enablement: new Map<string, Record<string, boolean>>(),
  lastFetchAt: new Map<string, number>(),
  defaultPair: null as { provider: string; modelId: string } | null,
  conversationPair: new Map<string, { provider: string; modelId: string }>(),
  removedConversationPairs: [] as string[],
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
      setModelLabel: async () => true,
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
      getLastSelectedModelPair: async () => store.defaultPair,
      setLastSelectedModelPair: async (provider: string, modelId: string) => {
        store.defaultPair = { provider, modelId };
        return true;
      },
      removeLastSelectedModelPair: async () => {
        store.defaultPair = null;
        return true;
      },
      getConversationSelectedModel: async (conversationId: string) =>
        store.conversationPair.get(conversationId) ?? null,
      removeConversationSelectedModel: async (conversationId: string) => {
        store.removedConversationPairs.push(conversationId);
        store.conversationPair.delete(conversationId);
        return true;
      },
    },
  },
}));

vi.mock('@/lib/provider/staticModels', () => ({
  getStaticModels: () => [],
}));

// The fetch entry point. Enablement is a decision about rows already on disk, so nothing
// in this flow may reach it - and a call would be a fetch on a metered connection.
const fetchMocks = vi.hoisted(() => ({
  fetchIfNeeded: vi.fn(async () => {}),
  refreshAutoProviders: vi.fn(async () => {}),
}));
vi.mock('@/lib/provider/services/ProviderModelService', () => ({
  providerModelService: fetchMocks,
}));

const chatMocks = vi.hoisted(() => {
  // A zustand action lives on the state object, which is what `getState()` hands out.
  const updateConversation = vi.fn(async () => {});
  return {
    updateConversation,
    state: {
      currentConversationId: null as string | null,
      conversations: [] as Array<Record<string, unknown>>,
      updateConversation,
    },
  };
});
vi.mock('@/store/chatStore', () => ({
  useChatStore: { getState: () => chatMocks.state },
}));

// The toast copy is the user's only notice that a selection disappeared, so what it must
// do - be there once, name the count - is checked here; the wording belongs to the locale.
const toastMocks = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: toastMocks }));
const localeMocks = vi.hoisted(() => ({ locale: 'zh' as 'zh' | 'en' }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: { getState: () => localeMocks },
}));

import { defaultCacheManager } from '@/lib/cache/CacheManager';
import { modelRepository } from '@/lib/provider/ModelRepository';
import {
  applyModelEnablementUseCase,
  onModelEnablementChanged,
} from '@/lib/provider/usecases/ApplyModelEnablement';
const PROVIDER = 'Gateway';

const settled = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const seed = async (names: string[], ticked: Record<string, boolean> = {}) => {
  await modelRepository.save(
    PROVIDER,
    names.map(
      (name) => ({ provider: PROVIDER, name, aliases: [name] }) as ModelEntity,
    ),
  );
  if (Object.keys(ticked).length) {
    await modelRepository.setEnablement(PROVIDER, ticked);
  }
};

const storedEnablement = () => store.enablement.get(PROVIDER) ?? {};

const usingModelInConversation = (modelId: string, conversationId = 'c1') => {
  chatMocks.state.currentConversationId = conversationId;
  chatMocks.state.conversations = [
    {
      id: conversationId,
      model_id: modelId,
      model_provider: PROVIDER,
      model_full_id: `${PROVIDER}/${modelId}`,
    },
  ];
  store.conversationPair.set(conversationId, { provider: PROVIDER, modelId });
};

beforeEach(() => {
  chatMocks.updateConversation.mockClear();
  fetchMocks.fetchIfNeeded.mockClear();
  fetchMocks.refreshAutoProviders.mockClear();
  toastMocks.info.mockClear();
  store.defaultPair = null;
});

afterEach(async () => {
  await defaultCacheManager.clear();
  store.names.clear();
  store.labels.clear();
  store.enablement.clear();
  store.lastFetchAt.clear();
  store.conversationPair.clear();
  store.removedConversationPairs.length = 0;
  chatMocks.state.currentConversationId = null;
  chatMocks.state.conversations = [];
});

describe('applying a model enablement change', () => {
  it('writes the tick through to storage instead of waiting for a save', async () => {
    await seed(['m1', 'm2'], { m1: true, m2: true });

    await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'models',
      modelIds: ['m2'],
      enabled: false,
    });

    expect(storedEnablement()).toEqual({ m1: true, m2: false });
    await defaultCacheManager.evict(`models:${PROVIDER}`);
    const rows = await modelRepository.get(PROVIDER);
    expect(rows?.map((row: any) => [row.name, row.enabled])).toEqual([
      ['m1', true],
      ['m2', false],
    ]);
  });

  it('tells a screen that is already showing the list', async () => {
    await seed(['m1', 'm2'], { m1: true, m2: true });
    const notified: string[] = [];
    const offRepository = modelRepository.subscribeAll((provider) =>
      notified.push(provider),
    );
    const seen: string[] = [];
    const offEvent = onModelEnablementChanged((detail) =>
      seen.push(detail.providerName),
    );

    await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'models',
      modelIds: ['m2'],
      enabled: false,
    });
    await settled();
    offRepository();
    offEvent();

    expect(notified).toEqual([PROVIDER]);
    expect(seen).toEqual([PROVIDER]);
  });

  it('clears the conversation and the default when the model in use goes off, and says how many', async () => {
    await seed(['m1', 'm2'], { m1: true, m2: true });
    usingModelInConversation('m2');
    store.defaultPair = { provider: PROVIDER, modelId: 'm2' };

    const outcome = await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'models',
      modelIds: ['m2'],
      enabled: false,
    });

    expect(outcome).toEqual({
      turnedOff: ['m2'],
      clearedCurrentModel: true,
      clearedDefault: true,
    });
    expect(chatMocks.updateConversation).toHaveBeenCalledWith('c1', {
      model_id: '',
      model_provider: undefined,
      model_full_id: '',
    });
    expect(store.removedConversationPairs).toEqual(['c1']);
    expect(store.defaultPair).toBeNull();
  });

  it('leaves the selections alone when the model nobody uses goes off', async () => {
    await seed(['m1', 'm2'], { m1: true, m2: true });
    usingModelInConversation('m2');
    store.defaultPair = { provider: PROVIDER, modelId: 'm2' };

    const outcome = await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'models',
      modelIds: ['m1'],
      enabled: false,
    });

    expect(outcome).toEqual({
      turnedOff: ['m1'],
      clearedCurrentModel: false,
      clearedDefault: false,
    });
    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(store.removedConversationPairs).toEqual([]);
    expect(store.defaultPair).toEqual({ provider: PROVIDER, modelId: 'm2' });
    expect(toastMocks.info).not.toHaveBeenCalled();
  });

  it('says it once, and names the count, in either language', async () => {
    for (const locale of ['zh', 'en'] as const) {
      localeMocks.locale = locale;
      toastMocks.info.mockClear();
      await seed(['m1', 'm2'], { m1: true, m2: true });
      usingModelInConversation('m2');

      await applyModelEnablementUseCase.execute(PROVIDER, {
        kind: 'bulk',
        operation: 'none',
      });

      expect({
        locale,
        toasts: toastMocks.info.mock.calls.length,
        text: String(toastMocks.info.mock.calls[0]?.[0] ?? ''),
      }).toEqual({
        locale,
        toasts: 1,
        text: expect.stringContaining('2'),
      });
    }
  });

  it('names every model the change turned off in one count', async () => {
    await seed(['m1', 'm2', 'm3'], { m1: true, m2: true });
    usingModelInConversation('m3');

    // m1 and m2 were on, m3 was already off: only the two that went off are counted,
    // so the toast does not claim a model the user had already switched off.
    const outcome = await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'bulk',
      operation: 'none',
    });

    expect(outcome.turnedOff).toEqual(['m1', 'm2']);
    expect(outcome.clearedCurrentModel).toBe(false);
    expect(storedEnablement()).toEqual({ m1: false, m2: false, m3: false });
  });

  it('keeps a bulk action inside the view it was given', async () => {
    await seed(['m1', 'm2', 'm3'], { m2: true });

    await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'bulk',
      operation: 'none',
      modelIds: ['m1', 'm2'],
    });

    // m3 is outside the filtered view: it keeps the decision it had, which was none.
    expect(storedEnablement()).toEqual({ m1: false, m2: false });
  });

  it('costs no request to turn a model back on', async () => {
    await seed(['m1', 'm2'], { m1: true, m2: false });
    store.lastFetchAt.set(PROVIDER, 1_700_000_000_000);
    const namesBefore = [...(store.names.get(PROVIDER) ?? [])];

    const outcome = await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'models',
      modelIds: ['m2'],
      enabled: true,
    });

    expect(storedEnablement()).toEqual({ m1: true, m2: true });
    expect(outcome.turnedOff).toEqual([]);
    expect(store.names.get(PROVIDER)).toEqual(namesBefore);
    expect(store.lastFetchAt.get(PROVIDER)).toBe(1_700_000_000_000);
    expect(fetchMocks.fetchIfNeeded).not.toHaveBeenCalled();
    expect(fetchMocks.refreshAutoProviders).not.toHaveBeenCalled();
  });

  it('does not clear a selection that belongs to another provider', async () => {
    await seed(['m2'], { m2: true });
    usingModelInConversation('m2');
    chatMocks.state.conversations = [
      {
        id: 'c1',
        model_id: 'm2',
        model_provider: 'Other',
        model_full_id: 'Other/m2',
      },
    ];
    store.defaultPair = { provider: 'Other', modelId: 'm2' };

    const outcome = await applyModelEnablementUseCase.execute(PROVIDER, {
      kind: 'models',
      modelIds: ['m2'],
      enabled: false,
    });

    expect(outcome.clearedCurrentModel).toBe(false);
    expect(outcome.clearedDefault).toBe(false);
    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(store.defaultPair).toEqual({ provider: 'Other', modelId: 'm2' });
  });
});
