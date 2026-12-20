/**
 * The history route's delete contract matches the chatStore route (plan A /
 * Runtime): before the delete commits, cancel the conversation's work; after
 * the commit succeeds, clear the conversation-scoped memory remnants; on
 * failure return false and clean nothing. Batch delete clears only the
 * conversations that actually deleted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
});

const db = vi.hoisted(() => ({
  deleteConversation: vi.fn(),
}));
const runner = vi.hoisted(() => ({
  cancelForConversation: vi.fn(),
  cancelAll: vi.fn(),
}));
const sandbox = vi.hoisted(() => ({
  stopConversationProcesses: vi.fn(),
}));
const modelParams = vi.hoisted(() => ({
  removeSessionParameters: vi.fn(),
  getAllSessionParameterKeys: vi.fn(),
}));
const cleanup = vi.hoisted(() => ({ drain: vi.fn() }));

vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({ select: vi.fn() }),
      getConversationRepository: () => ({ delete: db.deleteConversation }),
      getMessageRepository: () => ({}),
    }),
  },
}));
vi.mock('@/lib/mcp/agentLoop/AgentLoopRunner', () => ({
  AgentLoopRunner: {
    cancelForConversation: runner.cancelForConversation,
    cancelAll: runner.cancelAll,
    cancel: vi.fn(),
  },
}));
vi.mock('@/lib/skills/sandbox', () => ({
  getProcessSandbox: () => ({
    stopConversationProcesses: sandbox.stopConversationProcesses,
  }),
}));
vi.mock('@/lib/model-parameters', () => ({
  ModelParametersService: {
    removeSessionParameters: modelParams.removeSessionParameters,
    getAllSessionParameterKeys: modelParams.getAllSessionParameterKeys,
  },
}));
vi.mock('@/lib/mcp/toolResultCleanup', () => ({
  drainQueuedToolResultCleanupBestEffort: cleanup.drain,
}));

import { historyService } from '../historyService';
import { useChatStore } from '@/store/chatStore';

function conversation(id: string) {
  return {
    id,
    title: `conv ${id}`,
    created_at: 1,
    updated_at: 1,
    messages: [],
    model_id: 'default',
    is_favorite: false,
  } as never;
}

beforeEach(() => {
  db.deleteConversation.mockReset();
  db.deleteConversation.mockResolvedValue(true);
  runner.cancelForConversation.mockReset();
  runner.cancelForConversation.mockReturnValue([]);
  runner.cancelAll.mockReset();
  sandbox.stopConversationProcesses.mockReset();
  sandbox.stopConversationProcesses.mockResolvedValue(0);
  modelParams.removeSessionParameters.mockReset();
  modelParams.removeSessionParameters.mockResolvedValue(undefined);
  modelParams.getAllSessionParameterKeys.mockReset();
  modelParams.getAllSessionParameterKeys.mockResolvedValue([]);
  cleanup.drain.mockReset();
  cleanup.drain.mockResolvedValue(undefined);
  useChatStore.setState({
    conversations: [],
    currentConversationId: null,
    agentRuns: {},
    lastUsedModelPerChat: {},
    _messagesLoaded: {},
    inputDrafts: {},
    lastStreamConvId: null,
  } as never);
});

describe('historyService.deleteConversation', () => {
  it('cancels the conversation work before deleting and clears remnants after', async () => {
    useChatStore.setState({
      conversations: [conversation('A'), conversation('B')],
      currentConversationId: 'A',
      inputDrafts: { A: 'draft-a', B: 'draft-b' },
      agentRuns: {
        'msg-a': { running: true, updatedAt: 1, conversationId: 'A' },
      },
    } as never);

    await expect(historyService.deleteConversation('A')).resolves.toBe(true);

    expect(runner.cancelForConversation).toHaveBeenCalledWith('A');
    expect(
      runner.cancelForConversation.mock.invocationCallOrder[0],
    ).toBeLessThan(db.deleteConversation.mock.invocationCallOrder[0]);
    expect(db.deleteConversation).toHaveBeenCalledWith('A');
    // The committed delete drains the durable cleanup queue exactly once,
    // after the commit.
    expect(cleanup.drain).toHaveBeenCalledTimes(1);
    expect(cleanup.drain.mock.invocationCallOrder[0]).toBeGreaterThan(
      db.deleteConversation.mock.invocationCallOrder[0],
    );
    // After the delete commits, the conversation and its draft disappear from
    // chatStore; the other conversation is untouched.
    const state = useChatStore.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['B']);
    expect(state.inputDrafts).toEqual({ B: 'draft-b' });
    expect(state.agentRuns).toEqual({});
  });

  it('returns false and leaves memory untouched when the delete fails', async () => {
    useChatStore.setState({
      conversations: [conversation('A')],
      currentConversationId: 'A',
      inputDrafts: { A: 'draft-a' },
    } as never);
    db.deleteConversation.mockRejectedValueOnce(new Error('db down'));

    await expect(historyService.deleteConversation('A')).resolves.toBe(false);

    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual([
      'A',
    ]);
    expect(useChatStore.getState().inputDrafts).toEqual({ A: 'draft-a' });
    expect(runner.cancelForConversation).toHaveBeenCalledWith('A');
    expect(modelParams.removeSessionParameters).not.toHaveBeenCalled();
    // Nothing committed, nothing drained.
    expect(cleanup.drain).not.toHaveBeenCalled();
  });
});

describe('historyService.batchDeleteConversations', () => {
  it('cancels every selected conversation and clears only the deleted ones', async () => {
    useChatStore.setState({
      conversations: [conversation('A'), conversation('B'), conversation('C')],
      currentConversationId: 'A',
      inputDrafts: { A: 'draft-a', B: 'draft-b', C: 'draft-c' },
    } as never);
    db.deleteConversation.mockImplementation(async (id: string) => {
      if (id === 'B') throw new Error('db down');
      return true;
    });

    await expect(
      historyService.batchDeleteConversations(['A', 'B', 'C']),
    ).resolves.toBe(false);

    expect(runner.cancelForConversation).toHaveBeenCalledWith('A');
    expect(runner.cancelForConversation).toHaveBeenCalledWith('B');
    expect(runner.cancelForConversation).toHaveBeenCalledWith('C');
    // Partial failure: the deleted A and C are cleaned; the failed B stays
    // as it is. One drain for the whole batch, after the commits.
    expect(cleanup.drain).toHaveBeenCalledTimes(1);
    const state = useChatStore.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['B']);
    expect(state.inputDrafts).toEqual({ B: 'draft-b' });
  });

  it('is a no-op for an empty selection', async () => {
    useChatStore.setState({ conversations: [conversation('A')] } as never);

    await expect(historyService.batchDeleteConversations([])).resolves.toBe(
      true,
    );

    expect(runner.cancelForConversation).not.toHaveBeenCalled();
    expect(db.deleteConversation).not.toHaveBeenCalled();
    expect(cleanup.drain).not.toHaveBeenCalled();
    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual([
      'A',
    ]);
  });
});
