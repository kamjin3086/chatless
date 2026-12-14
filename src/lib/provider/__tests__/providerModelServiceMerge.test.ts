import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The seam is `ProviderModelService.fetchIfNeeded` with a mocked provider answer:
 * what ends up stored, what gets deleted, what is kept, and what has to be
 * confirmed first. The endpoint, the store and the cache all stand in, so every
 * assertion is something an outside caller could observe - the list that comes
 * back, the side records, the per-model key, the removal set still waiting for an
 * answer - and none of them reaches inside the service.
 */
const mocks = vi.hoisted(() => ({
  /** what the mocked endpoint answers; `null` stands for "no answer at all" */
  answer: null as null | Array<{ name: string; label?: string }>,
  providers: [] as Array<Record<string, unknown>>,
  names: new Map<string, string[]>(),
  labels: new Map<string, Record<string, string>>(),
  enablement: new Map<string, Record<string, boolean>>(),
  lastFetchAt: new Map<string, number>(),
  strategies: new Map<string, string>(),
  parameters: new Map<string, unknown>(),
  capabilities: new Map<string, Record<string, boolean>>(),
  apiKeys: new Map<string, string>(),
  seeds: new Map<string, string[]>(),
  /** the global default the selections may point at */
  defaultPair: null as { provider: string; modelId: string } | null,
  /** conversation ids whose per-conversation pick a retirement removed */
  removedConversationPairs: [] as string[],
  /** when set, every write to the enablement record fails */
  failEnablementWrites: false,
}));

// The chat store stands in for the conversation row a retirement has to clear:
// the clear writes through `updateConversation`, and the row it patches is what
// the assertions read back.
const chatMocks = vi.hoisted(() => {
  const state = {
    currentConversationId: null as string | null,
    conversations: [] as Array<Record<string, unknown>>,
    updateConversation: null as
      | null
      | ((
          conversationId: string,
          patch: Record<string, unknown>,
        ) => Promise<void>),
  };
  const updateConversation = vi.fn(
    async (conversationId: string, patch: Record<string, unknown>) => {
      const conversation = state.conversations.find(
        (item) => item.id === conversationId,
      );
      if (conversation) Object.assign(conversation, patch);
    },
  );
  state.updateConversation = updateConversation;
  return { state, updateConversation };
});
vi.mock('@/store/chatStore', () => ({
  useChatStore: { getState: () => chatMocks.state },
}));

vi.mock('@/lib/provider/ProviderRepository', () => ({
  providerRepository: { getAll: async () => mocks.providers },
}));

// The provider's own list call: the service is tested against its answer, not
// against a transport.
vi.mock('@/lib/llm', () => ({
  ProviderRegistry: {
    get: () => ({
      baseUrl: 'http://gateway.test/v1',
      fetchModels: async () => mocks.answer,
    }),
  },
  syncDynamicProviders: async () => {},
}));

vi.mock('@/lib/provider/staticModels', () => ({
  getStaticModels: (provider: string) =>
    (mocks.seeds.get(provider) ?? []).map((id: string) => ({ id, label: id })),
}));

vi.mock('@/lib/storage', () => {
  // The store these tests watch is `specializedStorage`. `StorageUtil` is both a
  // named and the default export, and the request layer reads it while importing,
  // so it is stubbed rather than left out.
  const storageUtil = {
    getItem: async (_key: string, fallback: unknown) => fallback,
    setItem: async () => true,
    removeItem: async () => true,
    keys: async () => [],
  };
  return {
    StorageUtil: storageUtil,
    default: storageUtil,
    specializedStorage: {
      llm: {
        setApiKey: async (key: string, value: string) => {
          mocks.apiKeys.set(key, value);
          return true;
        },
        getApiKey: async (key: string) => mocks.apiKeys.get(key) ?? null,
        removeApiKey: async (key: string) => {
          mocks.apiKeys.delete(key);
          return true;
        },
      },
      models: {
        getProviderModels: async (provider: string) =>
          mocks.names.get(provider) ?? [],
        setProviderModels: async (provider: string, names: string[]) => {
          mocks.names.set(provider, [...names]);
          return true;
        },
        getModelLabels: async (provider: string) =>
          mocks.labels.get(provider) ?? {},
        setModelLabel: async (
          provider: string,
          modelId: string,
          label: string,
        ) => {
          const record = mocks.labels.get(provider) ?? {};
          record[modelId] = label;
          mocks.labels.set(provider, record);
          return true;
        },
        removeModelLabel: async (provider: string, modelId: string) => {
          const record = mocks.labels.get(provider) ?? {};
          delete record[modelId];
          mocks.labels.set(provider, record);
          return true;
        },
        getModelEnablement: async (provider: string) =>
          mocks.enablement.get(provider) ?? {},
        setModelEnablement: async (
          provider: string,
          enabled: Record<string, boolean>,
        ) => {
          if (mocks.failEnablementWrites) {
            throw new Error('enablement record is read-only');
          }
          mocks.enablement.set(provider, { ...enabled });
          return true;
        },
        getModelsLastFetchAt: async (provider: string) =>
          mocks.lastFetchAt.get(provider) ?? null,
        setModelsLastFetchAt: async (provider: string, at: number) => {
          mocks.lastFetchAt.set(provider, at);
          return true;
        },
        getLastSelectedModelPair: async () => mocks.defaultPair,
        removeLastSelectedModelPair: async () => {
          mocks.defaultPair = null;
          return true;
        },
        removeConversationSelectedModel: async (conversationId: string) => {
          mocks.removedConversationPairs.push(conversationId);
          return true;
        },
        // No debug fetch rule: the service takes its answer from the provider.
        getProviderFetchDebugRule: async () => null,
        getModelStrategy: async (provider: string, modelId: string) =>
          mocks.strategies.get(`${provider}/${modelId}`) ?? null,
        setModelStrategy: async (
          provider: string,
          modelId: string,
          strategy: string,
        ) => {
          mocks.strategies.set(`${provider}/${modelId}`, strategy);
          return true;
        },
        removeModelStrategy: async (provider: string, modelId: string) => {
          mocks.strategies.delete(`${provider}/${modelId}`);
          return true;
        },
        getModelParameters: async (provider: string, modelId: string) =>
          mocks.parameters.get(`${provider}/${modelId}`) ?? null,
        setModelParameters: async (
          provider: string,
          modelId: string,
          parameters: unknown,
        ) => {
          mocks.parameters.set(`${provider}/${modelId}`, parameters);
          return true;
        },
        removeModelParameters: async (provider: string, modelId: string) => {
          mocks.parameters.delete(`${provider}/${modelId}`);
          return true;
        },
        getModelCapabilityOverrides: async (
          provider: string,
          modelId: string,
        ) => mocks.capabilities.get(`${provider}/${modelId}`) ?? {},
        setModelCapabilityOverride: async (
          provider: string,
          modelId: string,
          capability: string,
          value: boolean | null,
        ) => {
          const record = mocks.capabilities.get(`${provider}/${modelId}`) ?? {};
          if (value === null) delete record[capability];
          else record[capability] = value;
          mocks.capabilities.set(`${provider}/${modelId}`, record);
          return true;
        },
        removeModelCapabilityOverrides: async (
          provider: string,
          modelId: string,
        ) => {
          mocks.capabilities.delete(`${provider}/${modelId}`);
          return true;
        },
      },
    },
  };
});

import { defaultCacheManager } from '@/lib/cache/CacheManager';
import { KeyManager } from '@/lib/llm/KeyManager';
import { modelRepository } from '@/lib/provider/ModelRepository';
import {
  getModelCapabilityOverrides,
  setModelCapabilityOverride,
} from '@/lib/provider/modelCapabilityOverrides';
import { providerModelService } from '@/lib/provider/services/ProviderModelService';
import { specializedStorage } from '@/lib/storage';

const PROVIDER = 'Gateway';

const row = (name: string) =>
  ({ provider: PROVIDER, name, aliases: [name] }) as any;

/** The ids on the stored list, in its own order. */
const storedNames = async (): Promise<string[]> =>
  mocks.names.get(PROVIDER) ?? [];

/** The stored list as `id -> ticked`, ordered so the assertion does not depend on the sorter. */
const ticks = async (): Promise<Record<string, boolean>> => {
  const rows = (await modelRepository.get(PROVIDER)) ?? [];
  return Object.fromEntries(
    rows
      .map((m: any) => [m.name, m.enabled] as [string, boolean])
      .sort(([a], [b]) => a.localeCompare(b)),
  );
};

/**
 * The removal set the service is holding, in a fixed order: the planner reports
 * ids in stored-list order, which the list sorter decides, and it is the set - not
 * its order - that a panel shows.
 */
const pendingIds = (): string[] =>
  [...providerModelService.getPendingRemovals(PROVIDER)].sort();

/** The current conversation is sending with `modelId` under `provider`. */
const usingModelInConversation = (provider: string, modelId: string) => {
  chatMocks.state.currentConversationId = 'c1';
  chatMocks.state.conversations = [
    {
      id: 'c1',
      model_id: modelId,
      model_provider: provider,
      model_full_id: `${provider}/${modelId}`,
    },
  ];
};

/** The model the conversation row is sending with, as the clear leaves it. */
const currentModelOf = (conversationId: string) =>
  chatMocks.state.conversations.find((item) => item.id === conversationId)
    ?.model_id;

beforeEach(() => {
  mocks.answer = null;
  mocks.providers = [
    {
      name: PROVIDER,
      url: 'http://gateway.test/v1',
      requiresKey: false,
      strategy: 'openai-compatible',
    },
  ];
  mocks.defaultPair = null;
  mocks.removedConversationPairs.length = 0;
  mocks.failEnablementWrites = false;
  chatMocks.updateConversation.mockClear();
  chatMocks.state.currentConversationId = null;
  chatMocks.state.conversations = [];
});

afterEach(async () => {
  await defaultCacheManager.clear();
  mocks.answer = null;
  mocks.names.clear();
  mocks.labels.clear();
  mocks.enablement.clear();
  mocks.lastFetchAt.clear();
  mocks.strategies.clear();
  mocks.parameters.clear();
  mocks.capabilities.clear();
  mocks.apiKeys.clear();
  mocks.seeds.clear();
  mocks.defaultPair = null;
  mocks.removedConversationPairs.length = 0;
  mocks.failEnablementWrites = false;
  chatMocks.state.currentConversationId = null;
  chatMocks.state.conversations = [];
});

describe('merging a fetched model list into the stored one', () => {
  it('adds an id the endpoint offers that the list does not have, unticked', async () => {
    await modelRepository.save(PROVIDER, [row('gpt-4o')]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4o': true });

    mocks.answer = [{ name: 'gpt-4o' }, { name: 'gpt-4o-mini' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'applied',
      added: ['gpt-4o-mini'],
      removed: [],
    });
    expect(await ticks()).toEqual({ 'gpt-4o': true, 'gpt-4o-mini': false });
    // A new id arrives unticked by absence: nothing was written for it, so the
    // tick the user did set is all the record holds.
    expect(mocks.enablement.get(PROVIDER)).toEqual({ 'gpt-4o': true });
  });

  it('retires an id the endpoint stopped offering, together with what was recorded about it', async () => {
    await modelRepository.save(PROVIDER, [row('gpt-4o'), row('gpt-4-mini')]);
    await modelRepository.setEnablement(PROVIDER, {
      'gpt-4o': true,
      'gpt-4-mini': true,
    });
    await specializedStorage.models.setModelLabel(
      PROVIDER,
      'gpt-4-mini',
      '小Mini',
    );
    await specializedStorage.models.setModelStrategy(
      PROVIDER,
      'gpt-4-mini',
      'openai',
    );
    await specializedStorage.models.setModelParameters(PROVIDER, 'gpt-4-mini', {
      temperature: 0.3,
    });
    await setModelCapabilityOverride(PROVIDER, 'gpt-4-mini', 'vision', true);
    await KeyManager.setModelKey(PROVIDER, 'gpt-4-mini', 'sk-retired');

    mocks.answer = [{ name: 'gpt-4o' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'applied',
      added: [],
      removed: ['gpt-4-mini'],
    });
    expect(await storedNames()).toEqual(['gpt-4o']);
    // Every record that describes behaviour is keyed by the model id, so a reused
    // id must not inherit any of them.
    expect(await specializedStorage.models.getModelLabels(PROVIDER)).toEqual(
      {},
    );
    expect(
      await specializedStorage.models.getModelStrategy(PROVIDER, 'gpt-4-mini'),
    ).toBeNull();
    expect(
      await specializedStorage.models.getModelParameters(
        PROVIDER,
        'gpt-4-mini',
      ),
    ).toBeNull();
    expect(await getModelCapabilityOverrides(PROVIDER, 'gpt-4-mini')).toEqual(
      {},
    );
    // A retired id is dropped from the record rather than remembered as a tick.
    expect(mocks.enablement.get(PROVIDER)).toEqual({ 'gpt-4o': true });
    // The key stays: a stored secret cannot misbehave, and losing one only costs a retype.
    expect(await KeyManager.getModelKey(PROVIDER, 'gpt-4-mini')).toBe(
      'sk-retired',
    );
  });

  it('never removes a built-in seed the endpoint does not offer', async () => {
    mocks.seeds.set(PROVIDER, ['gpt-4o', 'seed-only']);
    await modelRepository.save(PROVIDER, [
      row('gpt-4o'),
      row('seed-only'),
      row('gpt-4-mini'),
    ]);

    mocks.answer = [{ name: 'gpt-4o' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'applied',
      removed: ['gpt-4-mini'],
    });
    expect(await storedNames()).toEqual(['gpt-4o', 'seed-only']);
    // A seed needs no record to read as enabled - that is what makes a provider
    // usable the moment it is switched on.
    expect(await ticks()).toEqual({ 'gpt-4o': true, 'seed-only': true });
    expect(mocks.enablement.get(PROVIDER)).toBeUndefined();
  });

  it('keeps the list when the endpoint answers with no models at all', async () => {
    await modelRepository.save(PROVIDER, [row('gpt-4o')]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4o': true });

    mocks.answer = [];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toEqual({ status: 'empty' });
    expect(await storedNames()).toEqual(['gpt-4o']);
    expect(await ticks()).toEqual({ 'gpt-4o': true });
    // An empty answer is not a successful pull, so the panel still says "never".
    expect(await modelRepository.getLastFetchAt(PROVIDER)).toBeNull();
  });

  it('stamps when the list was last pulled, and only on a real answer', async () => {
    mocks.answer = [{ name: 'gpt-4o' }];
    await providerModelService.fetchIfNeeded(PROVIDER, { force: true });

    const stamp = await modelRepository.getLastFetchAt(PROVIDER);
    expect(typeof stamp).toBe('number');

    // No answer at all: the list stays, and so does the previous stamp.
    mocks.answer = null;
    const failed = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(failed).toEqual({ status: 'failed' });
    expect(await storedNames()).toEqual(['gpt-4o']);
    expect(await modelRepository.getLastFetchAt(PROVIDER)).toBe(stamp);
  });

  it('holds a removal that takes most of the list until it is confirmed', async () => {
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);
    await modelRepository.setEnablement(PROVIDER, {
      m1: true,
      m2: true,
      m3: true,
      m4: true,
      m5: true,
    });

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }, { name: 'newcomer' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'needs-confirmation',
      added: ['newcomer'],
      removed: ['m3', 'm4', 'm5'],
    });
    // The arrival is already in; the three retirements wait for an answer, and so
    // does the tick each retired id still carries.
    expect(await storedNames()).toEqual([
      'm1',
      'm2',
      'm3',
      'm4',
      'm5',
      'newcomer',
    ]);
    expect((await ticks()).m5).toBe(true);

    if (result.status !== 'needs-confirmation') {
      throw new Error(`expected a confirmation first, got ${result.status}`);
    }
    await result.confirmRemovals();

    expect(await storedNames()).toEqual(['m1', 'm2', 'newcomer']);
    expect(mocks.enablement.get(PROVIDER)).toEqual({ m1: true, m2: true });
  });
});

describe('holding a big-diff removal as state', () => {
  it('reads the pending removals as data, and applies them with their side records', async () => {
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);
    await modelRepository.setEnablement(PROVIDER, {
      m1: true,
      m2: true,
      m3: true,
      m4: true,
      m5: true,
    });
    await specializedStorage.models.setModelLabel(PROVIDER, 'm5', '小M');
    await specializedStorage.models.setModelStrategy(PROVIDER, 'm5', 'openai');
    await specializedStorage.models.setModelParameters(PROVIDER, 'm5', {
      temperature: 0.2,
    });
    await setModelCapabilityOverride(PROVIDER, 'm5', 'vision', true);

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }, { name: 'newcomer' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'needs-confirmation',
      removed: ['m3', 'm4', 'm5'],
    });
    // The set is readable as data - a count line and three checkboxes are drawn
    // from it - while the list itself is untouched.
    expect(pendingIds()).toEqual(['m3', 'm4', 'm5']);
    expect(await storedNames()).toEqual([
      'm1',
      'm2',
      'm3',
      'm4',
      'm5',
      'newcomer',
    ]);

    await providerModelService.applyPendingRemovals(PROVIDER);

    expect(await storedNames()).toEqual(['m1', 'm2', 'newcomer']);
    expect(mocks.enablement.get(PROVIDER)).toEqual({ m1: true, m2: true });
    expect(await specializedStorage.models.getModelLabels(PROVIDER)).toEqual(
      {},
    );
    expect(
      await specializedStorage.models.getModelStrategy(PROVIDER, 'm5'),
    ).toBeNull();
    expect(
      await specializedStorage.models.getModelParameters(PROVIDER, 'm5'),
    ).toBeNull();
    expect(await getModelCapabilityOverrides(PROVIDER, 'm5')).toEqual({});
    expect(pendingIds()).toEqual([]);
  });

  it('replaces the pending set when a second fetch lands before it is applied', async () => {
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }, { name: 'newcomer' }];
    const first = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(first).toMatchObject({ status: 'needs-confirmation' });
    expect(pendingIds()).toEqual(['m3', 'm4', 'm5']);

    // The next answer re-offers one of the pending ids, retires a different set,
    // and brings six arrivals of its own. What was waiting is replaced rather than
    // stacked, so m3 is back and the first answer's arrival is now on the way out.
    mocks.answer = [
      { name: 'm1' },
      { name: 'm3' },
      { name: 'x1' },
      { name: 'x2' },
      { name: 'x3' },
      { name: 'x4' },
      { name: 'x5' },
      { name: 'x6' },
    ];
    const second = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(second).toMatchObject({
      status: 'needs-confirmation',
      added: ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'],
      removed: ['m2', 'm4', 'm5', 'newcomer'],
    });
    expect(pendingIds()).toEqual(['m2', 'm4', 'm5', 'newcomer']);

    await providerModelService.applyPendingRemovals(PROVIDER);

    // m3 was in the first set and survived it, because the answer that replaced the
    // set offered it again: only the latest answer is ever applied.
    expect([...(await storedNames())].sort()).toEqual([
      'm1',
      'm3',
      'x1',
      'x2',
      'x3',
      'x4',
      'x5',
      'x6',
    ]);
    expect(pendingIds()).toEqual([]);
  });

  it('changes nothing when the pending set is applied twice', async () => {
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);
    await modelRepository.setEnablement(PROVIDER, {
      m1: true,
      m2: true,
      m3: true,
      m4: true,
      m5: true,
    });

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }, { name: 'newcomer' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    if (result.status !== 'needs-confirmation') {
      throw new Error(`expected a confirmation first, got ${result.status}`);
    }
    // The wrapper and the call are the same thing: one pending set, one path.
    await result.confirmRemovals();

    const names = await storedNames();
    const record = { ...(mocks.enablement.get(PROVIDER) ?? {}) };
    expect(pendingIds()).toEqual([]);

    await providerModelService.applyPendingRemovals(PROVIDER);
    await result.confirmRemovals();

    expect(await storedNames()).toEqual(names);
    expect(mocks.enablement.get(PROVIDER)).toEqual(record);
  });

  it('retires the waiting set of the provider a confirmation names, and no other', async () => {
    // Two providers each hold a waiting set; the confirmation answers for the
    // provider the answer came from, and must not reach for the other's set.
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);
    mocks.providers.push({
      name: 'Beta',
      url: 'http://beta.test/v1',
      requiresKey: false,
      strategy: 'openai-compatible',
    });
    await modelRepository.save(
      'Beta',
      ['b1', 'b2', 'b3'].map(
        (name) => ({ provider: 'Beta', name, aliases: [name] }) as any,
      ),
    );

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }];
    const first = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });
    expect(first).toMatchObject({
      status: 'needs-confirmation',
      removed: ['m3', 'm4', 'm5'],
    });

    mocks.answer = [{ name: 'b1' }];
    const second = await providerModelService.fetchIfNeeded('Beta', {
      force: true,
    });
    expect(second).toMatchObject({
      status: 'needs-confirmation',
      removed: ['b2', 'b3'],
    });

    // The confirmation's ids are the first provider's own waiting set: they are
    // retired, and only that provider's set and list move.
    const retired = await providerModelService.applyPendingRemovals(PROVIDER, [
      'm3',
      'm4',
      'm5',
    ]);
    expect(retired).toEqual(['m3', 'm4', 'm5']);
    expect(pendingIds()).toEqual([]);
    expect(await storedNames()).toEqual(['m1', 'm2']);

    // The other provider keeps its waiting set and its own list untouched.
    expect(providerModelService.getPendingRemovals('Beta')).toEqual([
      'b2',
      'b3',
    ]);
    expect(await modelRepository.get('Beta')).toHaveLength(3);
  });

  it('refuses a confirmation whose ids are no longer the waiting set', async () => {
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }];
    const first = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });
    expect(first).toMatchObject({
      status: 'needs-confirmation',
      removed: ['m3', 'm4', 'm5'],
    });

    // A newer answer retires a different set and replaces the waiting one.
    mocks.answer = [{ name: 'm1' }];
    const second = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });
    expect(second).toMatchObject({
      status: 'needs-confirmation',
      removed: ['m2', 'm3', 'm4', 'm5'],
    });
    expect(pendingIds()).toEqual(['m2', 'm3', 'm4', 'm5']);

    // The first answer's confirmation names ids the waiting set no longer holds
    // as a set: it is refused - nothing is retired, and the newer set stays
    // waiting rather than being consumed by the stale answer.
    const refused = await providerModelService.applyPendingRemovals(PROVIDER, [
      'm3',
      'm4',
      'm5',
    ]);
    expect(refused).toEqual([]);
    expect(pendingIds()).toEqual(['m2', 'm3', 'm4', 'm5']);
    expect(await storedNames()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);

    // The same ids listed in another order are the same set: consumed.
    const retired = await providerModelService.applyPendingRemovals(PROVIDER, [
      'm5',
      'm4',
      'm3',
      'm2',
    ]);
    expect(retired).toEqual(['m2', 'm3', 'm4', 'm5']);
    expect(pendingIds()).toEqual([]);
  });

  it("holds a result's confirmRemovals to that result's own set", async () => {
    await modelRepository.save(PROVIDER, [
      row('m1'),
      row('m2'),
      row('m3'),
      row('m4'),
      row('m5'),
    ]);

    mocks.answer = [{ name: 'm1' }, { name: 'm2' }];
    const first = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });
    if (first.status !== 'needs-confirmation') {
      throw new Error(`expected a confirmation first, got ${first.status}`);
    }
    expect(pendingIds()).toEqual(['m3', 'm4', 'm5']);

    // A newer answer replaces the waiting set while the caller still holds the
    // first result.
    mocks.answer = [{ name: 'm1' }];
    const second = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });
    expect(second).toMatchObject({ status: 'needs-confirmation' });
    expect(pendingIds()).toEqual(['m2', 'm3', 'm4', 'm5']);

    // The stale result answers for its own set, which is no longer waiting: the
    // call retires nothing and leaves the newer set alone.
    await first.confirmRemovals();
    expect(pendingIds()).toEqual(['m2', 'm3', 'm4', 'm5']);
    expect(await storedNames()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);

    // The no-argument apply - the trusted caller that reads the set from the
    // service in the same breath - still consumes what is waiting.
    const retired = await providerModelService.applyPendingRemovals(PROVIDER);
    expect(retired).toEqual(['m2', 'm3', 'm4', 'm5']);
    expect(pendingIds()).toEqual([]);
  });
});

/**
 * #273: a retirement resolves the selections at the save that retires the id -
 * the same handling unchecking gets - and only then. A set still waiting for an
 * answer, a confirmation never given, an answer that retires nothing, a failed
 * write and an identically named model under another provider all leave the
 * selections alone.
 */
describe('resolving the selections a retirement invalidates', () => {
  it('clears the selections that were using an id it retired right away', async () => {
    await modelRepository.save(PROVIDER, [
      row('gpt-4o'),
      row('gpt-4-mini'),
      row('gpt-4o-mini'),
    ]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4-mini': true });
    await KeyManager.setModelKey(PROVIDER, 'gpt-4-mini', 'sk-retired');
    usingModelInConversation(PROVIDER, 'gpt-4-mini');
    mocks.defaultPair = { provider: PROVIDER, modelId: 'gpt-4-mini' };

    mocks.answer = [{ name: 'gpt-4o' }, { name: 'gpt-4o-mini' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    // One id gone, and the answer names exactly that one - the count the notice
    // will name.
    expect(result).toMatchObject({
      status: 'applied',
      removed: ['gpt-4-mini'],
    });
    // The retirement is the save, and the selections resolve at that save: the
    // conversation stops sending with the id, and its per-conversation pick goes.
    expect(chatMocks.updateConversation).toHaveBeenCalledTimes(1);
    expect(currentModelOf('c1')).toBe('');
    expect(mocks.removedConversationPairs).toEqual(['c1']);
    // The global default pointed at the same id, so it goes too - one id used
    // twice still produces one conversation update, not two.
    expect(mocks.defaultPair).toBeNull();
    // The per-model key is the one record a retirement keeps.
    expect(await KeyManager.getModelKey(PROVIDER, 'gpt-4-mini')).toBe(
      'sk-retired',
    );
  });

  it('clears the same selections when the retirement waits for a confirmation', async () => {
    await modelRepository.save(PROVIDER, [
      row('gpt-4o'),
      row('gpt-4-mini'),
      row('gpt-4o-nano'),
    ]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4-mini': true });
    usingModelInConversation(PROVIDER, 'gpt-4-mini');
    mocks.defaultPair = { provider: PROVIDER, modelId: 'gpt-4-mini' };

    // Two of three gone: more than half the list, so the answer waits.
    mocks.answer = [{ name: 'gpt-4o' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });
    if (result.status !== 'needs-confirmation') {
      throw new Error(`expected a confirmation first, got ${result.status}`);
    }

    // While the confirmation is pending, nothing about the selections moves.
    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(mocks.removedConversationPairs).toEqual([]);
    expect(currentModelOf('c1')).toBe('gpt-4-mini');
    expect(mocks.defaultPair).toEqual({
      provider: PROVIDER,
      modelId: 'gpt-4-mini',
    });

    // The apply returns the ids it really retired - the count the notice names.
    const removed = await providerModelService.applyPendingRemovals(PROVIDER);
    expect([...removed].sort()).toEqual(['gpt-4-mini', 'gpt-4o-nano']);
    expect(pendingIds()).toEqual([]);
    expect(chatMocks.updateConversation).toHaveBeenCalledTimes(1);
    expect(currentModelOf('c1')).toBe('');
    expect(mocks.removedConversationPairs).toEqual(['c1']);
    expect(mocks.defaultPair).toBeNull();
    expect(await storedNames()).toEqual(['gpt-4o']);

    // The wrapper stays a Promise<void>, and a second answer finds nothing
    // pending: it resolves without retiring, updating or clearing anything.
    await expect(result.confirmRemovals()).resolves.toBeUndefined();
    expect(chatMocks.updateConversation).toHaveBeenCalledTimes(1);
    expect(await storedNames()).toEqual(['gpt-4o']);
  });

  it('leaves the selections alone while the removal set is still waiting', async () => {
    await modelRepository.save(PROVIDER, [
      row('gpt-4o'),
      row('gpt-4-mini'),
      row('gpt-4o-nano'),
    ]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4-mini': true });
    usingModelInConversation(PROVIDER, 'gpt-4-mini');
    mocks.defaultPair = { provider: PROVIDER, modelId: 'gpt-4-mini' };

    mocks.answer = [{ name: 'gpt-4o' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result.status).toBe('needs-confirmation');
    // A pending set is not a retirement, and a confirmation the user never gives
    // is not an answer either: the service holds the ids, the list keeps them,
    // and the selections stay.
    expect(pendingIds()).toEqual(['gpt-4-mini', 'gpt-4o-nano']);
    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(mocks.removedConversationPairs).toEqual([]);
    expect(currentModelOf('c1')).toBe('gpt-4-mini');
    expect(mocks.defaultPair).toEqual({
      provider: PROVIDER,
      modelId: 'gpt-4-mini',
    });
    expect([...(await storedNames())].sort()).toEqual([
      'gpt-4-mini',
      'gpt-4o',
      'gpt-4o-nano',
    ]);
  });

  it('clears nothing when the answer retires nothing', async () => {
    await modelRepository.save(PROVIDER, [row('gpt-4o'), row('gpt-4-mini')]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4-mini': true });
    usingModelInConversation(PROVIDER, 'gpt-4-mini');
    mocks.defaultPair = { provider: PROVIDER, modelId: 'gpt-4-mini' };

    mocks.answer = [
      { name: 'gpt-4o' },
      { name: 'gpt-4-mini' },
      { name: 'gpt-5' },
    ];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({ status: 'applied', removed: [] });
    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(mocks.removedConversationPairs).toEqual([]);
    expect(currentModelOf('c1')).toBe('gpt-4-mini');
    expect(mocks.defaultPair).toEqual({
      provider: PROVIDER,
      modelId: 'gpt-4-mini',
    });
  });

  it('leaves the selections alone when the retirement write fails', async () => {
    await modelRepository.save(PROVIDER, [row('gpt-4o'), row('gpt-4-mini')]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4-mini': true });
    usingModelInConversation(PROVIDER, 'gpt-4-mini');
    mocks.defaultPair = { provider: PROVIDER, modelId: 'gpt-4-mini' };

    mocks.answer = [{ name: 'gpt-4o' }];
    // The retirement's own write to the enablement record fails: the retirement
    // never reaches its final save, so the selections stay as they were.
    mocks.failEnablementWrites = true;
    await expect(
      providerModelService.fetchIfNeeded(PROVIDER, { force: true }),
    ).rejects.toThrow('enablement record is read-only');

    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(mocks.removedConversationPairs).toEqual([]);
    expect(currentModelOf('c1')).toBe('gpt-4-mini');
    expect(mocks.defaultPair).toEqual({
      provider: PROVIDER,
      modelId: 'gpt-4-mini',
    });
  });

  it('does not clear a selection that belongs to another provider', async () => {
    await modelRepository.save(PROVIDER, [row('gpt-4o'), row('gpt-4-mini')]);
    await modelRepository.setEnablement(PROVIDER, { 'gpt-4-mini': true });
    // The same id, under a different provider: the conversation and the default
    // keep using it, because this retirement is about this provider's list.
    usingModelInConversation('Other', 'gpt-4-mini');
    mocks.defaultPair = { provider: 'Other', modelId: 'gpt-4-mini' };

    mocks.answer = [{ name: 'gpt-4o' }];
    const result = await providerModelService.fetchIfNeeded(PROVIDER, {
      force: true,
    });

    expect(result).toMatchObject({
      status: 'applied',
      removed: ['gpt-4-mini'],
    });
    expect(chatMocks.updateConversation).not.toHaveBeenCalled();
    expect(mocks.removedConversationPairs).toEqual([]);
    expect(currentModelOf('c1')).toBe('gpt-4-mini');
    expect(mocks.defaultPair).toEqual({
      provider: 'Other',
      modelId: 'gpt-4-mini',
    });
  });
});
