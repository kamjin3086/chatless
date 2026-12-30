import { beforeEach, expect, it, vi } from 'vitest';
import { useModelSelection } from '../useModelSelection';

// A deterministic effect scheduler exercises the real hook without a DOM or a new
// test dependency (same harness shape as useKnowledgeBaseSelection.test.ts). It
// retains state, compares deps and runs effect cleanup.
const harness = vi.hoisted(() => ({
  cells: [] as Array<{
    value?: unknown;
    deps?: unknown[];
    cleanup?: () => void;
  }>,
  cursor: 0,
  dirty: false,
  pending: [] as Array<() => void>,
  /** The provider list `providerMetaStore` hands the hook, as the chooser sees it. */
  metaList: [] as unknown[],
  conversationSelected: null as null | { provider: string; modelId: string },
  lastPair: null as null | { provider: string; modelId: string },
  defaultPair: null as null | { provider: string; modelId: string },
  chatState: {
    currentConversationId: 'chat-1' as string | null,
    conversations: [{ id: 'chat-1', model_provider: 'Local', model_id: 'off' }],
    lastUsedModelPerChat: {} as Record<string, string>,
    setLastUsedModelForChat: vi.fn(),
    updateConversation: vi.fn(),
  },
}));

vi.mock('react', () => {
  function cell(index: number) {
    return (harness.cells[index] ??= {});
  }
  function recomputed(index: number, deps: unknown[]): boolean {
    const current = cell(index);
    if (
      current.deps &&
      !deps.some((dep, i) => !Object.is(dep, current.deps?.[i]))
    ) {
      return false;
    }
    current.deps = deps;
    return true;
  }
  return {
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      const state = (harness.cells[index] ??= { value: initial });
      return [
        state.value,
        (next: unknown) => {
          if (Object.is(state.value, next)) return;
          state.value = next;
          harness.dirty = true;
        },
      ];
    },
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      return (harness.cells[index] ??= { value: initial });
    },
    useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) {
        harness.pending.push(() => {
          current.cleanup?.();
          current.cleanup = effect();
        });
      }
    },
    useMemo: (factory: () => unknown, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) current.value = factory();
      return current.value;
    },
    useCallback: (fn: unknown, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) current.value = fn;
      return current.value;
    },
  };
});

vi.mock('@/store/providerMetaStore', () => ({
  useProviderMetaStore: (selector: (state: { list: unknown[] }) => unknown) =>
    selector({ list: harness.metaList }),
}));

vi.mock('@/store/providerStore', () => {
  const state = {
    // One provider is enough for the hook to consider the store initialised.
    providers: [{ name: 'Local' }],
    isLoading: false,
    init: vi.fn(async () => {}),
  };
  return {
    useProviderStore: Object.assign(
      (selector: (value: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

vi.mock('@/store/chatStore', () => {
  const state = harness.chatState;
  return {
    useChatStore: Object.assign(
      (selector: (value: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

vi.mock('@/lib/llm', () => ({
  // An already-built interpreter short-circuits the LLM bootstrap to "ready".
  getInterpreter: () => ({}),
  initializeLLM: vi.fn(async () => true),
}));

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getRecentModels: async () => [],
      setRecentModels: vi.fn(),
      getLastSelectedModelPair: async () => harness.lastPair,
      getDefaultModelPair: async () => harness.defaultPair,
      setLastSelectedModelPair: vi.fn(),
      getConversationSelectedModel: async () => harness.conversationSelected,
      setConversationSelectedModel: vi.fn(),
    },
  },
}));

beforeEach(() => {
  harness.cells = [];
  harness.pending = [];
  harness.cursor = 0;
  harness.dirty = false;
  harness.metaList = [];
  harness.conversationSelected = null;
  harness.lastPair = null;
  harness.defaultPair = null;
  harness.chatState.currentConversationId = 'chat-1';
  harness.chatState.lastUsedModelPerChat = {};
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

type HookResult = ReturnType<typeof useModelSelection>;

function setup() {
  let result: HookResult;
  function render() {
    harness.cursor = 0;
    harness.dirty = false;
    result = useModelSelection();
    for (const run of harness.pending.splice(0)) run();
  }
  async function flush() {
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
      if (harness.dirty) render();
    }
    return result;
  }
  render();
  return { render, flush };
}

const enabled = (name: string) => ({ name, aliases: [], enabled: true });
const disabled = (name: string) => ({ name, aliases: [], enabled: false });

it('hands every model decision a list without the models the user turned off', async () => {
  harness.metaList = [
    {
      name: 'Local',
      requiresApiKey: false,
      models: [disabled('off'), enabled('on')],
    },
    { name: 'Empty', requiresApiKey: false, models: [] },
    { name: 'Off', requiresApiKey: false, models: [disabled('off-only')] },
    {
      name: 'Hidden',
      requiresApiKey: false,
      isVisible: false,
      models: [enabled('hidden-model')],
    },
  ];
  const { flush } = setup();
  const result = await flush();

  expect(
    result.allMetadata.map((provider) => ({
      name: provider.name,
      models: provider.models.map((model) => model.name),
    })),
  ).toEqual([
    { name: 'Local', models: ['on'] },
    { name: 'Empty', models: [] },
    { name: 'Off', models: [] },
  ]);
});

it('selects an enabled model instead of the one the conversation was using', async () => {
  harness.metaList = [
    {
      name: 'Local',
      requiresApiKey: false,
      models: [disabled('off'), enabled('on')],
    },
  ];
  // The conversation and the persisted pair both still point at the disabled model.
  harness.conversationSelected = { provider: 'Local', modelId: 'off' };
  harness.lastPair = { provider: 'Local', modelId: 'off' };
  const { flush } = setup();

  expect((await flush()).selectedModelId).toBe('on');
});

it('falls back to the first enabled model when the first provider has none', async () => {
  harness.metaList = [
    { name: 'Off', requiresApiKey: false, models: [disabled('off-only')] },
    { name: 'Cloud', requiresApiKey: false, models: [enabled('cloud-on')] },
  ];
  const { flush } = setup();

  expect((await flush()).selectedModelId).toBe('cloud-on');
});

it('keeps the model stored on an existing conversation when the star changes', async () => {
  harness.metaList = [
    {
      name: 'Local',
      requiresApiKey: false,
      models: [enabled('off'), enabled('second')],
    },
  ];
  harness.defaultPair = { provider: 'Local', modelId: 'second' };
  const { flush } = setup();
  expect((await flush()).selectedModelId).toBe('off');
});

it('opens a conversation with no saved choice on the explicit default model', async () => {
  harness.metaList = [
    {
      name: 'Local',
      requiresApiKey: false,
      models: [enabled('first'), enabled('second')],
    },
  ];
  // 设为默认 writes the explicit pair; a new conversation must open on it,
  // not on the first enabled row.
  harness.defaultPair = { provider: 'Local', modelId: 'second' };
  const { flush } = setup();

  expect((await flush()).selectedModelId).toBe('second');
});

it('opens a new conversation on the explicit default even when a last pair exists', async () => {
  // A real profile always has a last pair - every pick writes one - so this is
  // the state 设为默认 has to win in, not the pair-less one above.
  harness.metaList = [
    {
      name: 'Local',
      requiresApiKey: false,
      models: [enabled('first'), enabled('second')],
    },
  ];
  harness.lastPair = { provider: 'Local', modelId: 'first' };
  harness.defaultPair = { provider: 'Local', modelId: 'second' };
  const { flush } = setup();

  expect((await flush()).selectedModelId).toBe('second');
});

it('re-evaluates the ladder when the conversation changes', async () => {
  harness.metaList = [
    {
      name: 'Local',
      requiresApiKey: false,
      models: [enabled('first'), enabled('second')],
    },
  ];
  harness.defaultPair = { provider: 'Local', modelId: 'second' };
  const { flush, render } = setup();
  expect((await flush()).selectedModelId).toBe('second');

  // A pick inside this conversation must survive: the guard exists for exactly
  // this, and must not be what a conversation switch leans on.
  await flush();
  (await flush()).handleModelChange('Local::first');
  expect((await flush()).selectedModelId).toBe('first');

  harness.chatState.currentConversationId = 'chat-2';
  render();
  expect((await flush()).selectedModelId).toBe('second');
});

it('leaves no model selected when every provider has nothing enabled', async () => {
  harness.metaList = [
    { name: 'Off', requiresApiKey: false, models: [disabled('off-only')] },
    { name: 'Never fetched', requiresApiKey: false, models: [] },
  ];
  harness.conversationSelected = { provider: 'Off', modelId: 'off-only' };
  const { flush } = setup();

  expect((await flush()).selectedModelId).toBeNull();
});

/**
 * #214: `catalogMetadata` keeps every visible row and its flag for the count
 * lines and the panel; `allMetadata` stays narrowed to the rows the user left
 * on. A provider whose models are all off must not read as one with no models.
 */
it('keeps the canonical catalog whole beside the pickable chooser list', async () => {
  const fetched = Array.from({ length: 30 }, (_, index) =>
    disabled(`fetched-${index}`),
  );
  harness.metaList = [
    { name: 'LM Studio', requiresApiKey: false, models: fetched },
    {
      name: 'Mixed',
      requiresApiKey: false,
      models: [disabled('off'), enabled('on')],
    },
    {
      name: 'Hidden',
      requiresApiKey: false,
      isVisible: false,
      models: [enabled('hidden-model')],
    },
  ];
  const { flush } = setup();
  const result = await flush();

  // The chooser list keeps its rule: only rows the user left on.
  expect(
    result.allMetadata.map((provider) => ({
      name: provider.name,
      models: provider.models.map((model) => model.name),
    })),
  ).toEqual([
    { name: 'LM Studio', models: [] },
    { name: 'Mixed', models: ['on'] },
  ]);

  // The catalog keeps everything the endpoint is known for, flags included,
  // and the same visibility lens as the chooser list.
  expect(
    result.catalogMetadata.map((provider) => ({
      name: provider.name,
      models: provider.models.map((model) => ({
        name: model.name,
        enabled: model.enabled,
      })),
    })),
  ).toEqual([
    {
      name: 'LM Studio',
      models: fetched.map((model) => ({ name: model.name, enabled: false })),
    },
    {
      name: 'Mixed',
      models: [
        { name: 'off', enabled: false },
        { name: 'on', enabled: true },
      ],
    },
  ]);
});
