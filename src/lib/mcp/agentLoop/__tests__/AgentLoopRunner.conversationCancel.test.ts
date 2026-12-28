/**
 * The cancel before conversation deletion must hit only that conversation's
 * runs (plan A / Runtime).
 *
 * cancelForConversation / cancelAll are the cancel entry points the delete
 * routes reuse: they pick the runs of the named conversation from
 * activeLoops, then go through exactly the same AgentLoopRunner.cancel as the
 * Stop button. These tests verify "only the matching work is cancelled": runs
 * of other conversations are unaffected, and an unknown conversation is a
 * no-op.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamCallbacks, Message } from '@/lib/llm/types';
import { AgentLoopRunner } from '../AgentLoopRunner';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  stream: vi.fn(),
  execute: vi.fn(),
  append: vi.fn(),
  status: vi.fn(),
  loadEvents: vi.fn(),
  capability: vi.fn(),
  cancelMessage: vi.fn(),
  store: {
    conversations: [] as unknown[],
    setAgentRunState: vi.fn(),
    updateMessage: vi.fn(),
    dispatchMessageAction: vi.fn(),
  },
}));
vi.mock('@/lib/llm', () => ({
  streamChat: mocks.stream,
  cancelStream: vi.fn(),
  chat: vi.fn(),
}));
vi.mock('@/lib/llm/ProviderRegistry', () => ({
  ProviderRegistry: { get: () => ({ cancelStream: vi.fn() }) },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/lib/mcp/pipeline', () => ({
  ToolInvocation: class {
    constructor(params: unknown) {
      Object.assign(this, params);
    }
  },
  ToolExecutionPipeline: class {
    run = mocks.execute;
  },
}));
vi.mock('@/lib/mcp/pipeline/adapters', () => ({
  createDefaultAdapters: () => [],
}));
vi.mock('@/lib/mcp/ToolCallCoordinator', () => ({
  ToolCallCoordinator: {
    getInstance: () => ({
      isMessageCancelled: () => false,
      cancelMessage: mocks.cancelMessage,
      markToolCallComplete: vi.fn(),
    }),
  },
}));
vi.mock('@/store/chatStore', () => ({
  useChatStore: { getState: () => mocks.store },
}));
vi.mock('@/store/toolLoadRequestStore', () => ({
  useToolLoadRequestStore: { getState: () => ({ reset: vi.fn() }) },
}));
vi.mock('@/lib/rag/CitationService', () => ({ applyCitations: vi.fn() }));
vi.mock('@/lib/rag/EvidenceRegistry', () => ({
  listEvidence: () => [],
  clearEvidenceRegistry: vi.fn(),
  restoreEvidence: vi.fn(),
}));
vi.mock('@/lib/mcp/promptInjector', () => ({
  buildMcpSystemInjections: async () => ({ useNativeTools: true }),
}));
vi.mock('@/lib/mcp/agentLoop/buildAgentPromptEnvelope', () => ({
  buildAgentPromptEnvelope: () => ({
    prefixMessages: [],
    tools: [{ name: 'fs__write' }],
  }),
}));
vi.mock('@/lib/mcp/agentLoop/resolveAgentToolCapability', () => ({
  resolveAgentToolCapability: mocks.capability,
}));
vi.mock('@/lib/mcp/agentLoop/AgentRunEventStore', () => ({
  AgentRunEventStore: {
    ensureRun: vi.fn(),
    loadEvents: mocks.loadEvents,
    appendEvent: mocks.append,
    setRunStatus: mocks.status,
  },
}));
vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({
        getConnectionUrl: () => 'sqlite:review-only',
        executeTransaction: vi.fn(),
      }),
    }),
  },
}));
vi.mock('@/lib/chat/stream/StreamOrchestrator', () => ({
  StreamOrchestrator: class {
    content = '';
    constructor(private config: any) {}
    getContext() {
      return { content: this.content };
    }
    createCallbacks() {
      return {
        onEvent: async (event: any) => {
          await Promise.resolve();
          if (event.type === 'tool_call') {
            await this.config.onToolCall(event.request);
          }
          if (event.type === 'content_token') this.content += event.content;
        },
        onComplete: vi.fn(),
        onError: this.config.onError,
      };
    }
  },
}));

const baseParams = {
  provider: 'test',
  model: 'model',
  historyForLlm: [{ role: 'user', content: 'write' }] as Message[],
  originalUserContent: 'write',
};

function runParams(assistantMessageId: string, conversationId: string) {
  return { ...baseParams, assistantMessageId, conversationId };
}

function tool(callbacks: StreamCallbacks, id: string) {
  callbacks.onEvent?.({
    type: 'tool_call',
    request: {
      server: 'fs',
      tool: 'write',
      callId: id,
      cardId: id,
      lockKey: id,
      args: { path: id },
    },
  } as any);
}

/** Parks the run inside tool execution until the returned resolver fires. */
function blockedToolRun() {
  let release!: (value: unknown) => void;
  const parked = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  return { release, parked };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  mocks.capability.mockReturnValue({
    track: 'native',
    useNativeTools: true,
    renderMode: 'tool_role',
  });
  mocks.append.mockResolvedValue(undefined);
  mocks.status.mockResolvedValue(undefined);
  mocks.loadEvents.mockResolvedValue([]);
  mocks.store.updateMessage.mockResolvedValue(undefined);
  mocks.store.conversations = [];
  mocks.stream.mockImplementation(async (_p, _m, _history, cb) => {
    cb.onEvent({ type: 'content_token', content: 'done' });
    cb.onComplete?.();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AgentLoopRunner conversation-scoped cancellation', () => {
  it('cancels only the runs of the named conversation', async () => {
    const a = blockedToolRun();
    const b = blockedToolRun();
    mocks.execute
      .mockImplementationOnce(() => a.parked)
      .mockImplementationOnce(() => b.parked);
    mocks.stream
      .mockImplementationOnce(async (_p, _m, _history, cb) => {
        tool(cb, 'a');
        cb.onComplete?.();
      })
      .mockImplementationOnce(async (_p, _m, _history, cb) => {
        tool(cb, 'b');
        cb.onComplete?.();
      });

    const runA = AgentLoopRunner.run(runParams('run-a', 'conv-a'));
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    const runB = AgentLoopRunner.run(runParams('run-b', 'conv-b'));
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(2));

    try {
      const cancelled = AgentLoopRunner.cancelForConversation('conv-a');

      expect(cancelled).toEqual(['run-a']);
      expect(mocks.cancelMessage).toHaveBeenCalledWith('run-a');
      expect(mocks.cancelMessage).not.toHaveBeenCalledWith('run-b');
      expect(mocks.status).toHaveBeenCalledWith('run-a', 'cancelled');

      // The unrelated run is still live: release it and let it finish on its own.
      b.release({ ok: true });
      await runB.catch(() => undefined);
      expect(mocks.cancelMessage).not.toHaveBeenCalledWith('run-b');
    } finally {
      a.release({ ok: true });
      b.release({ ok: true });
      await Promise.allSettled([runA, runB]);
    }
  });

  it('treats an unknown or empty conversation as a no-op', () => {
    expect(
      AgentLoopRunner.cancelForConversation('no-such-conversation'),
    ).toEqual([]);
    expect(AgentLoopRunner.cancelForConversation('')).toEqual([]);
    expect(mocks.cancelMessage).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalledWith(
      expect.anything(),
      'cancelled',
    );
  });

  it('cancelAll stops every active run across conversations', async () => {
    const a = blockedToolRun();
    const b = blockedToolRun();
    mocks.execute
      .mockImplementationOnce(() => a.parked)
      .mockImplementationOnce(() => b.parked);
    mocks.stream
      .mockImplementationOnce(async (_p, _m, _history, cb) => {
        tool(cb, 'a');
        cb.onComplete?.();
      })
      .mockImplementationOnce(async (_p, _m, _history, cb) => {
        tool(cb, 'b');
        cb.onComplete?.();
      });

    const runA = AgentLoopRunner.run(runParams('run-a', 'conv-a'));
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    const runB = AgentLoopRunner.run(runParams('run-b', 'conv-b'));
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(2));

    try {
      const cancelled = AgentLoopRunner.cancelAll();

      expect(cancelled.sort()).toEqual(['run-a', 'run-b']);
      expect(mocks.cancelMessage).toHaveBeenCalledWith('run-a');
      expect(mocks.cancelMessage).toHaveBeenCalledWith('run-b');
    } finally {
      a.release({ ok: true });
      b.release({ ok: true });
      await Promise.allSettled([runA, runB]);
    }
  });
});
