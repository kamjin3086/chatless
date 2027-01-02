import { beforeEach, expect, it, vi } from 'vitest';
import { useChatActions } from '../useChatActions';
import { toast } from '@/components/ui/sonner';
import { AgentLoopRunner } from '@/lib/mcp/agentLoop';

// The send guard lives at the top of handleSendMessage / handleRetryMessage, so
// the hook is exercised through the same deterministic effect scheduler the
// other hook tests use (see useModelSelectionEnablement.test.ts): no DOM, no
// new test dependency. Every store and runtime module the hook touches is
// mocked here; the guard's own rule (`resolveSendTarget`) runs for real.
const harness = vi.hoisted(() => {
  let idCounter = 0;
  return {
    cells: [] as Array<{
      value?: unknown;
      deps?: unknown[];
      cleanup?: () => void;
    }>,
    cursor: 0,
    dirty: false,
    pending: [] as Array<() => void>,
    /** The provider list `providerMetaStore` hands the guard, as the picker sees it. */
    metaList: [] as unknown[],
    /** The globally last-selected pair; a same-id collision must never reroute a send. */
    lastPair: null as null | { provider: string; modelId: string },
    chat: {} as Record<string, any>,
    nextId: () => `uuid-${++idCounter}`,
  };
});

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
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (!('value' in current)) current.value = { current: initial };
      return current.value;
    },
  };
});

vi.mock('@/store/chatStore', () => ({
  useChatStore: Object.assign(
    (selector: (state: Record<string, any>) => unknown) =>
      selector(harness.chat),
    { getState: () => harness.chat },
  ),
}));

vi.mock('@/store/localeStore', () => {
  const state = { locale: 'en-US', t: (key: string) => key };
  return {
    useLocaleStore: Object.assign(
      (selector: (s: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

vi.mock('@/store/providerMetaStore', () => ({
  useProviderMetaStore: Object.assign(
    (selector: (s: { list: unknown[] }) => unknown) =>
      selector({ list: harness.metaList }),
    { getState: () => ({ list: harness.metaList }) },
  ),
}));

vi.mock('@/store/promptStore', () => ({
  usePromptStore: Object.assign(
    (selector: (s: Record<string, any>) => unknown) => selector({}),
    { getState: () => ({}) },
  ),
}));

vi.mock('@/store/authorizationStore', () => ({
  useAuthorizationStore: Object.assign(
    (selector: (s: Record<string, any>) => unknown) => selector({}),
    { getState: () => ({}) },
  ),
}));

vi.mock('@/store/conversationAttachmentStore', () => ({
  useConversationAttachmentStore: {
    getState: () => ({
      getKnowledgeBase: () => null,
      clearKnowledgeBase: vi.fn(),
      setKnowledgeBase: vi.fn(),
    }),
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

vi.mock('@/lib/chat/showSendErrorToast', () => ({
  showSendErrorToast: vi.fn(),
}));

vi.mock('@/lib/chat/TitleGenerator', () => ({
  NEW_CONVERSATION_TITLE: 'New conversation',
}));

vi.mock('@/lib/prompts/SystemPrompts', () => ({
  ConversationPrompts: { continueStoppedRun: 'Continue the stopped run.' },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('uuid', () => ({ v4: () => harness.nextId() }));

vi.mock('@/lib/chat/HistoryBuilder', () => ({
  HistoryBuilder: class {
    addMany = vi.fn();
    addUser = vi.fn();
    take = vi.fn(() => []);
  },
}));

vi.mock('@/lib/chat/MessageVersionHelper', () => ({
  getLatestVersionMessages: vi.fn((messages: unknown[]) => messages),
  addVersionToConversation: vi.fn(),
}));

vi.mock('@/lib/model-parameters', () => ({
  ModelParametersService: {
    getModelParameters: vi.fn(async () => ({})),
    applyOutputBudget: vi.fn((base: unknown) => base),
    resolveBudgetParameters: vi.fn(() => ({})),
    getSessionParameters: vi.fn(async () => null),
  },
}));

vi.mock('@/lib/chat/sendParameterMerge', () => ({
  resolveConversationParameters: vi.fn(async () => ({})),
  mergeSessionParameterOptions: vi.fn((modelParams: unknown) => modelParams),
}));

vi.mock('@/lib/chat/OptionComposer', () => ({
  composeChatOptions: vi.fn(async () => ({})),
}));

vi.mock('@/lib/chat/idleGenerationWatch', () => ({
  startIdleGenerationWatch: vi.fn(() => ({ stop: vi.fn() })),
}));

vi.mock('@/lib/mcp/ToolCallCoordinator', () => ({
  ToolCallCoordinator: {
    getInstance: () => ({ cancelMessage: vi.fn(), cancelToolCard: vi.fn() }),
  },
}));

vi.mock('@/lib/mcp/agentLoop', () => ({
  AgentLoopRunner: {
    run: vi.fn(async () => null),
    steer: vi.fn(async () => false),
  },
}));

vi.mock('@/lib/performance/PerformanceMonitor', () => ({
  performanceMonitor: { start: vi.fn(), end: vi.fn() },
}));

vi.mock('@/lib/skills/sandbox', () => ({
  getProcessSandbox: vi.fn(() => ({ cancel: vi.fn() })),
}));

vi.mock('@/lib/android/androidPhotoSend', () => ({
  AndroidPhotoSendRejection: class AndroidPhotoSendRejection extends Error {
    constructor(public reason: string) {
      super(reason);
    }
  },
  guardAndroidPhotoSend: vi.fn(async () => {}),
  resolveAndroidPhotoRoute: vi.fn(),
}));

vi.mock('@/lib/chat/actions/download', () => ({
  exportConversationMarkdown: vi.fn(),
}));

vi.mock('@/lib/prompt/render', () => ({
  renderPromptContent: vi.fn((content: string) => content),
}));

// The key check inside both callbacks resolves through these; `requiresKey:
// false` keeps a configured provider's key check green so a valid pair reaches
// the runtime and an invalid one never gets there.
vi.mock('@/lib/provider/ProviderRepository', () => ({
  providerRepository: {
    getAll: vi.fn(async () => [
      { name: 'Local', strategy: 'openai', url: 'http://local' },
    ]),
  },
}));

vi.mock('@/lib/provider/catalog', () => ({ AVAILABLE_PROVIDERS_CATALOG: [] }));

vi.mock('@/lib/provider/keyRequirement', () => ({
  resolveRequiresKey: vi.fn(() => ({ requiresKey: false })),
}));

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getLastSelectedModelPair: vi.fn(async () => harness.lastPair),
      getConversationSelectedModel: vi.fn(async () => null),
      setConversationSelectedModel: vi.fn(async () => {}),
      setLastSelectedModelPair: vi.fn(async () => {}),
      getRecentModels: vi.fn(async () => []),
      setRecentModels: vi.fn(async () => {}),
      setModelEnablement: vi.fn(async () => {}),
    },
  },
}));

vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

function makeChat(overrides: Record<string, any> = {}) {
  return {
    currentConversationId: null,
    conversations: [],
    agentRuns: {},
    addMessage: vi.fn(async () => {}),
    updateMessage: vi.fn(async () => {}),
    deleteMessage: vi.fn(async () => {}),
    updateConversation: vi.fn(async () => {}),
    setInputDraft: vi.fn(),
    notifyStreamStart: vi.fn(),
    renameConversation: vi.fn(async () => {}),
    deleteConversation: vi.fn(async () => {}),
    createConversation: vi.fn(async () => 'new-conv'),
    setLastUsedModelForChat: vi.fn(),
    ...overrides,
  };
}

/** A conversation with one user turn and one finished assistant turn. */
function conversationWith(id: string, modelId: string, provider?: string) {
  return {
    id,
    title: 't',
    created_at: 0,
    updated_at: 0,
    is_favorite: false,
    model_id: modelId,
    model_provider: provider,
    messages: [
      {
        id: 'user-1',
        role: 'user',
        content: 'hi',
        created_at: 0,
        updated_at: 0,
        status: 'sent',
      },
      {
        id: 'asst-1',
        role: 'assistant',
        content: 'hello',
        created_at: 1,
        updated_at: 1,
        status: 'complete',
      },
    ],
  };
}

type HookResult = ReturnType<typeof useChatActions>;

function setup(
  selectedModelId: string | null,
  currentProviderName: string,
): HookResult {
  harness.cursor = 0;
  harness.dirty = false;
  const result = useChatActions(
    selectedModelId,
    currentProviderName,
    undefined,
  );
  for (const run of harness.pending.splice(0)) run();
  return result;
}

beforeEach(() => {
  harness.cells = [];
  harness.pending = [];
  harness.cursor = 0;
  harness.dirty = false;
  harness.metaList = [];
  harness.lastPair = null;
  harness.chat = makeChat();
  vi.mocked(toast.error).mockClear();
  vi.mocked(AgentLoopRunner.run).mockClear();
});

// Two providers offer the same id `qwen`: Local's row is off, Other's is on.
// A send qualified for (Local, qwen) must not ride on Other's row.
const collidingMeta = [
  { name: 'Local', models: [{ name: 'qwen', enabled: false }] },
  { name: 'Other', models: [{ name: 'qwen', enabled: true }] },
];

it('refuses a retry whose conversation model is disabled under its own provider, before any side effect', async () => {
  harness.metaList = collidingMeta;
  harness.chat = makeChat({
    currentConversationId: 'conv-1',
    conversations: [conversationWith('conv-1', 'qwen', 'Local')],
  });
  const result = setup('current-pick', 'Other');

  await result.handleRetryMessage('asst-1');

  expect(toast.error).toHaveBeenCalledWith('chatSendError.noModel.title', {
    description: 'chatSendError.noModel.description',
  });
  // No version group, no version message, no history, no runtime dispatch.
  expect(harness.chat.updateMessage).not.toHaveBeenCalled();
  expect(harness.chat.addMessage).not.toHaveBeenCalled();
  expect(AgentLoopRunner.run).not.toHaveBeenCalled();
});

it('refuses a retry of a retired conversation model even though another provider offers the same id', async () => {
  harness.metaList = [
    { name: 'Local', models: [{ name: 'another', enabled: true }] },
    { name: 'Other', models: [{ name: 'qwen', enabled: true }] },
  ];
  harness.chat = makeChat({
    currentConversationId: 'conv-1',
    conversations: [conversationWith('conv-1', 'qwen', 'Local')],
  });
  const result = setup('qwen', 'Other');

  await result.handleRetryMessage('asst-1');

  expect(toast.error).toHaveBeenCalledWith('chatSendError.noModel.title', {
    description: 'chatSendError.noModel.description',
  });
  expect(harness.chat.addMessage).not.toHaveBeenCalled();
  expect(AgentLoopRunner.run).not.toHaveBeenCalled();
});

it('retries a valid conversation with the conversation provider and model, never the globally last pair', async () => {
  harness.metaList = [
    { name: 'Local', models: [{ name: 'qwen', enabled: true }] },
    { name: 'Other', models: [{ name: 'qwen', enabled: true }] },
  ];
  // The last pair collides on the id with another provider: a retry must not
  // be re-pointed at it, and must not follow the composer's selection either.
  harness.lastPair = { provider: 'Other', modelId: 'qwen' };
  harness.chat = makeChat({
    currentConversationId: 'conv-1',
    conversations: [conversationWith('conv-1', 'qwen', 'Local')],
  });
  const result = setup('some-other-model', 'Other');

  await result.handleRetryMessage('asst-1');

  expect(AgentLoopRunner.run).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: 'conv-1',
      provider: 'Local',
      model: 'qwen',
    }),
  );
  expect(toast.error).not.toHaveBeenCalled();
});

it('refuses a send whose explicit pair is no longer offered, before any side effect', async () => {
  harness.metaList = collidingMeta;
  harness.chat = makeChat({
    currentConversationId: 'conv-1',
    conversations: [conversationWith('conv-1', 'qwen', 'Local')],
  });
  const result = setup('qwen', 'Local');

  await result.handleSendMessage('hi');

  expect(toast.error).toHaveBeenCalledWith('chatSendError.noModel.title', {
    description: 'chatSendError.noModel.description',
  });
  expect(harness.chat.createConversation).not.toHaveBeenCalled();
  expect(harness.chat.addMessage).not.toHaveBeenCalled();
  expect(AgentLoopRunner.run).not.toHaveBeenCalled();
});

it('detaches an image after user-message storage, before the first response, without a late global clear', async () => {
  harness.metaList = [
    { name: 'Local', models: [{ name: 'qwen', enabled: true }] },
  ];
  harness.chat = makeChat({
    currentConversationId: 'conv-1',
    conversations: [conversationWith('conv-1', 'qwen', 'Local')],
  });
  const result = setup('qwen', 'Local');
  const stored = vi.fn();
  const accepted = vi.fn();
  vi.mocked(AgentLoopRunner.run).mockImplementationOnce(async (run) => {
    run.runtimeHooks?.onStreamEvent?.(
      { type: 'content_token', content: 'ok', timestamp: 1 },
      { assistantMessageId: 'a', conversationId: 'conv-1', round: 1 },
    );
  });
  await result.handleSendMessage('hi', undefined, undefined, {
    images: ['photo'],
    onAttachmentStored: stored,
    onAttachmentAccepted: accepted,
  });
  expect(stored).toHaveBeenCalledExactlyOnceWith('conv-1');
  expect(stored).toHaveBeenCalledAfter(vi.mocked(harness.chat.addMessage));
  expect(stored).toHaveBeenCalledBefore(vi.mocked(AgentLoopRunner.run));
  expect(accepted).toHaveBeenCalledExactlyOnceWith('conv-1');
  expect(harness.chat.notifyStreamStart).not.toHaveBeenCalled();
});

it('sends with the composer explicit pair even when the last pair names another provider for the same id', async () => {
  harness.metaList = [
    { name: 'Local', models: [{ name: 'qwen', enabled: true }] },
    { name: 'Other', models: [{ name: 'qwen', enabled: true }] },
  ];
  harness.lastPair = { provider: 'Other', modelId: 'qwen' };
  harness.chat = makeChat({
    currentConversationId: 'conv-1',
    conversations: [conversationWith('conv-1', 'qwen', 'Local')],
  });
  const result = setup('qwen', 'Local');

  await result.handleSendMessage('hi');

  expect(AgentLoopRunner.run).toHaveBeenCalledWith(
    expect.objectContaining({ provider: 'Local', model: 'qwen' }),
  );
});
