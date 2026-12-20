/**
 * Conversation deletion (sidebar/header and privacy clear-all routes) must
 * first stop the conversation's work, and clear the conversation-scoped memory
 * remnants only after the delete commits; other conversations are unaffected,
 * and a failed delete leaves no half-done state.
 * (plan A / Runtime; the history route's same contract is covered by the
 * historyService tests.)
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
  select: vi.fn(),
  deleteConversation: vi.fn(),
  clearAll: vi.fn(),
  updateConversation: vi.fn(),
  updateMessage: vi.fn(),
  createMessage: vi.fn(),
}));
const runner = vi.hoisted(() => ({
  cancelForConversation: vi.fn(),
  cancelAll: vi.fn(),
  cancel: vi.fn(),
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
      getDbManager: () => ({ select: db.select }),
      getConversationRepository: () => ({
        delete: db.deleteConversation,
        clearAllConversations: db.clearAll,
        update: db.updateConversation,
      }),
      getMessageRepository: () => ({
        update: db.updateMessage,
        create: db.createMessage,
      }),
    }),
  },
}));
vi.mock('@/lib/mcp/agentLoop/AgentLoopRunner', () => ({
  AgentLoopRunner: {
    cancelForConversation: runner.cancelForConversation,
    cancelAll: runner.cancelAll,
    cancel: runner.cancel,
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

import { useChatStore } from '../chatStore';
import { useConversationAttachmentStore } from '../conversationAttachmentStore';
import { useConversationAccessStore } from '../conversationAccessStore';
import { useContextCompactionStore } from '../contextCompactionStore';

function conversation(id: string, messages: unknown[] = []) {
  return {
    id,
    title: `conv ${id}`,
    created_at: 1,
    updated_at: 1,
    messages,
    model_id: 'default',
    is_favorite: false,
  } as never;
}

function seedTwoConversations() {
  useChatStore.setState({
    conversations: [conversation('A'), conversation('B')],
    currentConversationId: 'A',
    agentRuns: {
      'msg-a': { running: true, updatedAt: 1, conversationId: 'A' },
      'msg-b': { running: true, updatedAt: 1, conversationId: 'B' },
    },
    lastUsedModelPerChat: { A: 'model-a', B: 'model-b' },
    _messagesLoaded: { A: true, B: true },
    inputDrafts: { A: 'draft-a', B: 'draft-b' },
    lastStreamConvId: 'A',
  } as never);
  const attachments = useConversationAttachmentStore.getState();
  attachments.setWorkingDir('A', '/w/a');
  attachments.setMountedDir('A', '/m/a');
  attachments.setKnowledgeBase('A', { id: 'kb', name: 'kb' });
  attachments.setWorkspaceError('A', 'boom');
  attachments.archiveConversation('A', true);
  attachments.setWorkingDir('B', '/w/b');
  useConversationAccessStore.setState({
    conversations: {
      A: { automatic: false, tools: ['shell'], directories: [], levels: {} },
      B: { automatic: true, tools: [], directories: [], levels: {} },
    },
    revisions: {},
  });
  useContextCompactionStore.getState().setNotice({
    messageId: 'msg-a',
    conversationId: 'A',
    coveredMessages: 1,
    summary: 's',
    reused: false,
    at: 1,
  });
  useContextCompactionStore.getState().setNotice({
    messageId: 'msg-b',
    conversationId: 'B',
    coveredMessages: 1,
    summary: 's',
    reused: false,
    at: 2,
  });
}

beforeEach(() => {
  db.select.mockReset();
  db.deleteConversation.mockReset();
  db.deleteConversation.mockResolvedValue(true);
  db.clearAll.mockReset();
  db.clearAll.mockResolvedValue(undefined);
  db.updateConversation.mockReset();
  db.updateConversation.mockResolvedValue(undefined);
  db.updateMessage.mockReset();
  db.updateMessage.mockResolvedValue(undefined);
  db.createMessage.mockReset();
  db.createMessage.mockResolvedValue(undefined);
  runner.cancelForConversation.mockReset();
  runner.cancelForConversation.mockReturnValue([]);
  runner.cancelAll.mockReset();
  runner.cancelAll.mockReturnValue([]);
  runner.cancel.mockReset();
  sandbox.stopConversationProcesses.mockReset();
  sandbox.stopConversationProcesses.mockResolvedValue(0);
  modelParams.removeSessionParameters.mockReset();
  modelParams.removeSessionParameters.mockResolvedValue(undefined);
  modelParams.getAllSessionParameterKeys.mockReset();
  modelParams.getAllSessionParameterKeys.mockResolvedValue([]);
  cleanup.drain.mockReset();
  cleanup.drain.mockResolvedValue(undefined);
  useConversationAttachmentStore.setState({
    sessionDirByConversation: {},
    workspaceExistsByConversation: {},
    mountedDirByConversation: {},
    workspaceErrorByConversation: {},
    knowledgeBaseByConversation: {},
    archivedConversations: {},
  });
  useConversationAccessStore.setState({ conversations: {}, revisions: {} });
  useContextCompactionStore.setState({ notices: {} });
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

describe('deleting a single conversation', () => {
  it('cancels the conversation work before its rows are deleted', async () => {
    seedTwoConversations();

    await useChatStore.getState().deleteConversation('A');

    expect(runner.cancelForConversation).toHaveBeenCalledWith('A');
    expect(sandbox.stopConversationProcesses).toHaveBeenCalledWith('A');
    // The cancel must precede the delete commit: late stream callbacks cannot
    // write back into a deleted conversation.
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
  });

  it('clears the deleted conversation remnants and leaves the other untouched', async () => {
    seedTwoConversations();

    await useChatStore.getState().deleteConversation('A');

    const state = useChatStore.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['B']);
    expect(state.currentConversationId).toBe('B');
    expect(state.inputDrafts).toEqual({ B: 'draft-b' });
    expect(state._messagesLoaded).toEqual({ B: true });
    expect(state.agentRuns).toEqual({
      'msg-b': { running: true, updatedAt: 1, conversationId: 'B' },
    });
    expect(state.lastUsedModelPerChat).toEqual({ B: 'model-b' });
    expect(state.lastStreamConvId).toBe(null);

    const attachments = useConversationAttachmentStore.getState();
    expect(attachments.getSessionDir('A')).toBeUndefined();
    expect(attachments.getMountedDir('A')).toBeUndefined();
    expect(attachments.getKnowledgeBase('A')).toBeUndefined();
    expect(attachments.getWorkspaceError('A')).toBeUndefined();
    expect(attachments.archivedConversations['A']).toBeUndefined();
    expect(attachments.getSessionDir('B')).toBe('/w/b');

    expect(
      useConversationAccessStore.getState().conversations['A'],
    ).toBeUndefined();
    expect(
      useConversationAccessStore.getState().conversations['B'],
    ).toBeDefined();

    const notices = useContextCompactionStore.getState().notices;
    expect(notices['msg-a']).toBeUndefined();
    expect(notices['msg-b']).toBeDefined();

    expect(modelParams.removeSessionParameters).toHaveBeenCalledWith('A');
  });

  it('keeps everything when the database delete fails', async () => {
    seedTwoConversations();
    db.deleteConversation.mockRejectedValueOnce(new Error('db down'));

    await expect(
      useChatStore.getState().deleteConversation('A'),
    ).rejects.toThrow('db down');

    const state = useChatStore.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['A', 'B']);
    expect(state.currentConversationId).toBe('A');
    expect(state.inputDrafts).toEqual({ A: 'draft-a', B: 'draft-b' });
    expect(state.agentRuns?.['msg-a']).toBeDefined();
    // The cancel happens before the delete; a failed delete does not roll it
    // back.
    expect(runner.cancelForConversation).toHaveBeenCalledWith('A');
    expect(modelParams.removeSessionParameters).not.toHaveBeenCalled();
    // Nothing committed, nothing drained.
    expect(cleanup.drain).not.toHaveBeenCalled();
  });

  it('keeps the committed delete when the cleanup drain fails', async () => {
    seedTwoConversations();
    cleanup.drain.mockRejectedValue(new Error('drain boom'));

    // The drain is best-effort: its failure must not turn a committed delete
    // into an error for the user.
    await expect(
      useChatStore.getState().deleteConversation('A'),
    ).resolves.toBeUndefined();
    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual([
      'B',
    ]);
  });

  it('does not let a late run-end callback resurrect the deleted run state', async () => {
    seedTwoConversations();
    await useChatStore.getState().deleteConversation('A');

    // The run-end callback arrives after the delete: the conversation is gone
    // from the list, so the run state must not be written again.
    useChatStore.getState().setAgentRunState({
      assistantMessageId: 'msg-a',
      running: false,
      conversationId: 'A',
    });
    expect(useChatStore.getState().agentRuns?.['msg-a']).toBeUndefined();

    // Control: a run-state update for a conversation that still exists is
    // written as usual.
    useChatStore.getState().setAgentRunState({
      assistantMessageId: 'msg-b',
      running: false,
      conversationId: 'B',
    });
    expect(useChatStore.getState().agentRuns?.['msg-b']?.running).toBe(false);

    // A late message update must not bring the deleted conversation back
    // either.
    await useChatStore.getState().updateMessage('msg-a', { status: 'sent' });
    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual([
      'B',
    ]);
  });

  it('keeps agent runs that cannot be tied to the deleted conversation', async () => {
    useChatStore.setState({
      conversations: [
        conversation('A', [{ id: 'msg-in-a', role: 'assistant' }]),
        conversation('B'),
      ],
      agentRuns: {
        'msg-a': { running: true, updatedAt: 1, conversationId: 'A' },
        'msg-b': { running: true, updatedAt: 1, conversationId: 'B' },
        'msg-in-a': { running: true, updatedAt: 1 },
        'msg-unknown': { running: true, updatedAt: 1 },
      },
    } as never);

    await useChatStore.getState().deleteConversation('A');

    const runs = useChatStore.getState().agentRuns;
    // Tied to A by conversationId, and by message membership: both gone.
    expect(runs?.['msg-a']).toBeUndefined();
    expect(runs?.['msg-in-a']).toBeUndefined();
    // The other conversation, and a run whose message is unknown: kept.
    expect(runs?.['msg-b']).toEqual({
      running: true,
      updatedAt: 1,
      conversationId: 'B',
    });
    expect(runs?.['msg-unknown']).toEqual({ running: true, updatedAt: 1 });
  });

  it('drops a draft written after its conversation was deleted', async () => {
    seedTwoConversations();
    await useChatStore.getState().deleteConversation('A');

    // A stream-error or send-failure restore can land after the delete;
    // it must not resurrect a draft for a gone conversation.
    useChatStore.getState().setInputDraft('A', 'late draft');
    expect(useChatStore.getState().inputDrafts?.['A']).toBeUndefined();

    // Control: a draft for a live conversation still writes.
    useChatStore.getState().setInputDraft('B', 'draft-b2');
    expect(useChatStore.getState().inputDrafts?.['B']).toBe('draft-b2');
  });

  it('drops a message addressed to a conversation deleted mid-send', async () => {
    seedTwoConversations();
    await useChatStore.getState().deleteConversation('A');

    // The send flow's addMessage can land after the delete commit; it must
    // not recreate the conversation shell, and must not write its row.
    const dropped = await useChatStore.getState().addMessage({
      id: 'msg-late',
      conversation_id: 'A',
      role: 'user',
      content: 'late message',
    } as never);
    expect(dropped).toBeNull();
    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual([
      'B',
    ]);
    expect(db.createMessage).not.toHaveBeenCalled();

    // Control: a message for a live conversation is still added and saved.
    const added = await useChatStore.getState().addMessage({
      id: 'msg-live',
      conversation_id: 'B',
      role: 'user',
      content: 'live message',
    } as never);
    expect(added?.id).toBe('msg-live');
    expect(db.createMessage).toHaveBeenCalledTimes(1);
    expect(
      useChatStore.getState().conversations.find((c) => c.id === 'B')?.messages,
    ).toHaveLength(1);
  });
});

describe('clearing all conversations', () => {
  it('cancels every run, clears the database, then clears every remnant', async () => {
    seedTwoConversations();
    modelParams.getAllSessionParameterKeys.mockResolvedValue([
      'session_A_params',
      'session_B_params',
    ]);

    await useChatStore.getState().clearAllConversations();

    expect(runner.cancelAll).toHaveBeenCalledTimes(1);
    expect(runner.cancelForConversation).not.toHaveBeenCalled();
    expect(db.clearAll).toHaveBeenCalledTimes(1);
    // One drain for the whole clear, after the commits.
    expect(cleanup.drain).toHaveBeenCalledTimes(1);
    expect(cleanup.drain.mock.invocationCallOrder[0]).toBeGreaterThan(
      db.clearAll.mock.invocationCallOrder[0],
    );
    expect(sandbox.stopConversationProcesses).toHaveBeenCalledWith('A');
    expect(sandbox.stopConversationProcesses).toHaveBeenCalledWith('B');

    const state = useChatStore.getState();
    expect(state.conversations).toEqual([]);
    expect(state.currentConversationId).toBe(null);
    expect(state.inputDrafts).toEqual({});
    expect(state.agentRuns).toEqual({});
    expect(state._messagesLoaded).toEqual({});
    expect(state.lastUsedModelPerChat).toEqual({});

    const attachments = useConversationAttachmentStore.getState();
    expect(attachments.getSessionDir('A')).toBeUndefined();
    expect(attachments.getSessionDir('B')).toBeUndefined();
    expect(useConversationAccessStore.getState().conversations).toEqual({});
    expect(useContextCompactionStore.getState().notices).toEqual({});

    expect(modelParams.removeSessionParameters).toHaveBeenCalledWith('A');
    expect(modelParams.removeSessionParameters).toHaveBeenCalledWith('B');
  });

  it('parses session-parameter keys strictly instead of by substring', async () => {
    seedTwoConversations();
    modelParams.getAllSessionParameterKeys.mockResolvedValue([
      'session_A_params',
      // An id that itself contains the suffix must survive strict parsing.
      'session_a_params_b_params',
      // Not a session-parameter key at all: skipped, never guessed at.
      'legacy_key',
    ]);

    await useChatStore.getState().clearAllConversations();

    expect(modelParams.removeSessionParameters).toHaveBeenCalledWith('A');
    expect(modelParams.removeSessionParameters).toHaveBeenCalledWith(
      'a_params_b',
    );
    // A substring replace would have named these wrong owners.
    expect(modelParams.removeSessionParameters).not.toHaveBeenCalledWith(
      'a_b_params',
    );
    expect(modelParams.removeSessionParameters).not.toHaveBeenCalledWith(
      'legacy_key',
    );
  });

  it('keeps conversations when the database clear fails', async () => {
    seedTwoConversations();
    db.clearAll.mockRejectedValueOnce(new Error('db down'));

    await expect(
      useChatStore.getState().clearAllConversations(),
    ).rejects.toThrow('db down');

    const state = useChatStore.getState();
    expect(state.conversations.map((c) => c.id)).toEqual(['A', 'B']);
    expect(state.inputDrafts).toEqual({ A: 'draft-a', B: 'draft-b' });
    expect(runner.cancelAll).toHaveBeenCalledTimes(1);
    // Nothing committed, nothing drained.
    expect(cleanup.drain).not.toHaveBeenCalled();
  });
});
