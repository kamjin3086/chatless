import { beforeEach, expect, it, vi } from 'vitest';
import { ProviderRegistry } from '@/lib/llm/ProviderRegistry';
import { OpenAICompatibleProvider } from '@/lib/llm/providers/OpenAICompatibleProvider';
import { GoogleAIProvider } from '@/lib/llm/providers/GoogleAIProvider';
import { resolveRunProtocol } from '../resolveAgentToolCapability';
import { useToolCallPreferences as preferences } from '@/store/toolCallPreferences';
const state = vi.hoisted(() => ({
  strategy: 'openai-compatible',
  key: false,
  override: '',
  storage: new Map<string, unknown>(),
}));
vi.mock('@/lib/llm/index', async () => ({
  initializeLLM: async () => true,
  ProviderRegistry: (await import('@/lib/llm/ProviderRegistry'))
    .ProviderRegistry,
}));
vi.mock('@/lib/provider/ProviderRepository', () => ({
  providerRepository: {
    getAll: async () => [
      { name: 'local', strategy: state.strategy, requiresKey: state.key },
    ],
  },
}));
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getModelStrategy: async (_p: string, m: string) =>
        m === 'alias-high' ? 'gemini' : state.override,
      getProviderDefaultStrategy: async () => null,
    },
  },
  default: {
    getItem: async () => null,
    getItemStrict: async (k: string) => state.storage.get(k) ?? null,
    setItem: async (k: string, v: unknown) => {
      state.storage.set(k, v);
      return true;
    },
  },
}));
const model = 'Qwen4-35B-A3B';
const base = 'https://example.invalid/v1';
const adapter = new OpenAICompatibleProvider(base, undefined, 'local');
beforeEach(async () => {
  state.key = false;
  state.override = '';
  state.strategy = 'openai-compatible';
  ProviderRegistry.register(adapter);
  await preferences.getState().ensureReady();
  await preferences.getState().removeProviderOverride('local');
});
it('keeps a frozen decision across a preference edit and validates the final destination', async () => {
  const snapshot = await resolveRunProtocol('local', model, {});
  expect(snapshot).toMatchObject({
    adapter: 'openai-compatible',
    track: 'native',
    scope: 'auto',
  });
  expect(() => snapshot.assertRoute(adapter, model)).not.toThrow();
  expect(() =>
    snapshot.assertRoute(
      new OpenAICompatibleProvider('https://changed.invalid'),
      model,
    ),
  ).toThrow();
  expect(() => snapshot.assertRoute(adapter, 'changed')).toThrow();
  await preferences
    .getState()
    .setProviderOverride('local', { strategy: 'disabled', enabled: true });
  expect(snapshot.track).toBe('native');
  expect(await resolveRunProtocol('local', model, {})).toMatchObject({
    track: 'disabled',
    scope: 'provider',
  });
});
it.each([
  [true, 'openai-compatible', 'gemini'],
  [false, 'multi', 'gemini'],
  [false, 'openai-compatible', 'openai-compatible'],
] as const)(
  'respects keyless and multi delegation %s %s',
  async (key, strategy, expected) => {
    state.key = key;
    state.strategy = strategy;
    state.override = 'gemini';
    const decision = await resolveRunProtocol('local', model, {});
    expect(decision.adapter).toBe(expected);
    if (expected === 'gemini')
      expect(() =>
        decision.assertRoute(new GoogleAIProvider(base), model),
      ).not.toThrow();
  },
);
it('resolves the actual multi delegate when effort selects a model alias', async () => {
  const { createProviderInstance } = await import('@/lib/llm/strategy-factory');
  const multi = createProviderInstance(
    {
      name: 'local',
      id: 'local',
      requiresKey: false,
      defaultUrl: base,
      strategy: 'multi',
    },
    base,
  );
  ProviderRegistry.register(multi);
  state.strategy = 'multi';
  const decision = await resolveRunProtocol('local', 'alias', {
    thinkingLevel: 'high',
    thinkingModelSuffixes: { high: '-high' },
  });
  expect(decision.adapter).toBe('gemini');
  expect(() =>
    decision.assertRoute(new GoogleAIProvider(base), 'alias-high'),
  ).not.toThrow();
  expect(() => decision.assertRoute(adapter, 'alias-high')).toThrow();
});
it('preserves HTTP status for thrown protocol errors', async () => {
  const { LLMInterpreter } = await import('@/lib/llm/interpreter');
  const spy = vi
    .spyOn(adapter, 'chatStream')
    .mockRejectedValueOnce(
      Object.assign(new Error('tools are not supported'), { status: 422 }),
    );
  try {
    await expect(
      new LLMInterpreter().streamChat(
        'local',
        model,
        [{ role: 'user', content: 'test' }],
        {},
      ),
    ).rejects.toMatchObject({ status: 422 });
  } finally {
    spy.mockRestore();
  }
});
it('uses the final reasoning model on the wire', async () => {
  const decision = await resolveRunProtocol('local', model, {
    thinkingLevel: 'high',
    thinkingModelSuffixes: { high: '-high' },
  });
  expect(() => decision.assertRoute(adapter, model + '-high')).not.toThrow();
  expect(() => decision.assertRoute(adapter, model)).toThrow();
});
