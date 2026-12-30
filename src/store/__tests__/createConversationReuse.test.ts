/**
 * 连点"+"不应该堆出一串空会话。
 *
 * 判定"空会话"只能问数据库：store 里的 messages 是懒加载的，重启后每个会话
 * 都挂着空数组（见 chatStore.loadConversations）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
});

const db = vi.hoisted(() => ({
  select: vi.fn(),
  createConversation: vi.fn(async () => {}),
  deleteConversation: vi.fn(async () => true),
  updateConversation: vi.fn(async () => {}),
}));

vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({ select: db.select }),
      getConversationRepository: () => ({
        create: db.createConversation,
        delete: db.deleteConversation,
        update: db.updateConversation,
      }),
      getMessageRepository: () => ({}),
    }),
  },
}));

import { useChatStore } from '../chatStore';
import { useConversationAttachmentStore } from '../conversationAttachmentStore';

function conversation(id: string, title = `新对话 ${id}`) {
  return {
    id,
    title,
    created_at: 1,
    updated_at: 1,
    messages: [],
    model_id: 'default',
    is_favorite: false,
  } as never;
}

/** The query returns the conversations that DO have messages. */
function withMessages(...ids: string[]) {
  db.select.mockResolvedValue(ids.map((conversation_id) => ({ conversation_id })));
}

beforeEach(() => {
  db.select.mockReset();
  db.createConversation.mockClear();
  db.deleteConversation.mockClear();
  db.updateConversation.mockClear();
  useConversationAttachmentStore.setState({ mountedDirByConversation: {}, archivedConversations: {}, archivedWorkspaces: {}, openedWorkspaces: [] });
  useChatStore.setState({
    conversations: [],
    currentConversationId: null,
    pendingWorkspace: null,
    inputDrafts: {},
    lastUsedModelPerChat: {},
    _messagesLoaded: {},
  } as never);
});

describe('creating a conversation', () => {
  it('selects the existing blank conversation instead of adding another one', async () => {
    useChatStore.setState({
      conversations: [conversation('newest'), conversation('older'), conversation('chatted')],
      currentConversationId: 'older',
    } as never);
    withMessages('chatted');

    const id = await useChatStore.getState().createConversation('新对话 16:00', 'model-x');

    expect(id).toBe('newest');
    expect(useChatStore.getState().currentConversationId).toBe('newest');
    // Reusing a blank chat is not permission to delete another chat.
    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual(['newest', 'older', 'chatted']);
    expect(db.deleteConversation).not.toHaveBeenCalled();
    expect(db.createConversation).not.toHaveBeenCalled();
  });

  it('keeps an empty chat with different choices and reuses the new one on repeated taps', async () => {
    const { specializedStorage } = await import('@/lib/storage');
    const { ModelParametersService } = await import('@/lib/model-parameters');
    const model = vi.spyOn(specializedStorage.models, 'getDefaultModelPair').mockResolvedValue({provider:'Local', modelId:'starred'});
    const level = vi.spyOn(specializedStorage.models, 'getDefaultThinkingLevel').mockResolvedValue('high');
    const sessions = new Map<string, unknown>();
    const save = vi.spyOn(specializedStorage.models, 'setSessionParameters').mockImplementation(async (id, params) => { sessions.set(id, params); return true; });
    const read = vi.spyOn(specializedStorage.models, 'getSessionParameters').mockImplementation(async id => sessions.get(id) ?? null);
    try {
      useChatStore.setState({ conversations: [conversation('previous')] });
      withMessages();
      const create = useChatStore.getState().createConversation;
      const id = await create('New', 'default-model');
      expect(id).not.toBe('previous');
      expect(db.createConversation).toHaveBeenCalledWith(expect.objectContaining({model_id:'starred', model_provider:'Local'}));
      expect(await ModelParametersService.getSessionParameters(id)).toEqual({ enableThinkingLevel: true, thinkingLevel: 'high' });
      expect(await create('New','default-model')).toBe(id);
      expect(await create('New','default-model', undefined, undefined, { enableThinkingLevel: true, thinkingLevel: 'high' })).toBe(id);
      level.mockResolvedValue('low');
      expect(await create('New','default-model')).not.toBe(id);
      expect((await ModelParametersService.getSessionParameters(id))?.thinkingLevel).toBe('high');
    } finally {
      for (const spy of [model, level, save, read]) spy.mockRestore();
    }
  });

  it('reuses an empty chat when the initial session draft is an empty object', async () => {
    useChatStore.setState({ conversations: [conversation('previous')] });
    withMessages();
    const id = await useChatStore
      .getState()
      .createConversation('New', 'default-model', undefined, undefined, {});
    expect(id).toBe('previous');
    expect(db.createConversation).not.toHaveBeenCalled();
  });

  it('creates a conversation when nothing is blank', async () => {
    useChatStore.setState({ conversations: [conversation('a')], currentConversationId: 'a' } as never);
    withMessages('a');

    const id = await useChatStore.getState().createConversation('新对话 16:00', 'model-x');

    expect(id).not.toBe('a');
    expect(db.createConversation).toHaveBeenCalledTimes(1);
    expect(db.deleteConversation).not.toHaveBeenCalled();
  });

  it('keeps a blank conversation that holds an unsent draft', async () => {
    useChatStore.setState({
      conversations: [conversation('kept'), conversation('drafted'), conversation('extra')],
      currentConversationId: 'kept',
      inputDrafts: { drafted: '写了一半的话' },
    } as never);
    withMessages();

    const id = await useChatStore.getState().createConversation('新对话 16:00', 'model-x');

    expect(id).toBe('kept');
    expect(useChatStore.getState().conversations.map((c) => c.id)).toEqual(['kept', 'drafted', 'extra']);
    expect(db.deleteConversation).not.toHaveBeenCalled();
  });

  it('creates in the requested directory without reusing another workspace’s blank chat', async () => {
    useChatStore.setState({ conversations: [conversation('default')], currentConversationId: 'default' });
    withMessages();
    const attachments = useConversationAttachmentStore.getState();
    attachments.registerWorkspace('/test/workspace');
    expect(attachments.getMountedDir('default')).toBeUndefined();

    const id = await useChatStore.getState().createConversation('Project', 'model-x', undefined, '/test/workspace');
    expect(id).not.toBe('default');
    expect(attachments.getMountedDir(id)).toBe('/test/workspace');
    expect(attachments.getWorkingDir(id)).toBe('/test/workspace');
    expect(await useChatStore.getState().createConversation('Reuse', 'model-x')).toBe(id);
    expect(attachments.getWorkingDir(id)).toBe('/test/workspace');
    expect(await useChatStore.getState().createConversation('Default', 'model-x', undefined, null)).toBe('default');
    expect(attachments.getWorkingDir('default')).not.toBe('/test/workspace');
    expect(db.deleteConversation).not.toHaveBeenCalled();
  });

  it('targets the newly opened empty workspace without remounting or reusing the old conversation', async () => {
    useChatStore.setState({ conversations: [conversation('old')], currentConversationId: 'old' });
    withMessages();
    const store = useChatStore.getState();
    const attachments = useConversationAttachmentStore.getState();
    attachments.setMountedDir('old', '/projects/previous');
    attachments.registerWorkspace('/projects/opened');
    store.selectWorkspaceForNewConversation('/projects/opened');
    expect(useChatStore.getState().currentConversationId).toBe('old');

    const id = await store.createConversation('新对话', 'model-x');
    expect(id).not.toBe('old');
    expect(attachments.getWorkingDir(id)).toBe('/projects/opened');
    expect(attachments.getMountedDir('old')).toBe('/projects/previous');
    expect(useChatStore.getState().pendingWorkspace).toBeNull();
    expect(await store.createConversation('新对话', 'model-x')).toBe(id);
    expect(db.createConversation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: '新对话' }));
  });

  it('cancels the opened workspace target when selecting an existing conversation', async () => {
    useChatStore.setState({ conversations: [conversation('old')], currentConversationId: 'old' });
    const store = useChatStore.getState();
    useConversationAttachmentStore.getState().setMountedDir('old', '/projects/previous');
    store.selectWorkspaceForNewConversation('/projects/opened');
    store.setCurrentConversation('old');
    expect(useChatStore.getState().pendingWorkspace).toBeNull();
    withMessages();
    expect(await store.createConversation('新对话', 'model-x')).toBe('old');
  });

  it('drops the old timestamp only when reusing a blank default-titled conversation', async () => {
    useChatStore.setState({ conversations: [conversation('old', '新对话 10:31')], currentConversationId: 'old' });
    withMessages();
    const store = useChatStore.getState();
    expect(await store.createConversation('新对话', 'model-x')).toBe('old');
    expect(useChatStore.getState().conversations[0].title).toBe('新对话');
    expect(db.updateConversation).toHaveBeenCalledWith('old', expect.objectContaining({ title: '新对话' }));
    expect(db.createConversation).not.toHaveBeenCalled();
  });

  it('does not reuse an archived blank conversation', async () => {
    useChatStore.setState({ conversations: [conversation('archived')] });
    useConversationAttachmentStore.getState().archiveConversation('archived', true);
    withMessages();
    const id = await useChatStore.getState().createConversation('New', 'model-x');
    expect(id).not.toBe('archived');
    expect(db.deleteConversation).not.toHaveBeenCalled();
  });

  it('falls back to Default when global creation would inherit an archived workspace', async () => {
    const path = '/test/archived';
    useChatStore.setState({ conversations: [conversation('project'), conversation('default')], currentConversationId: 'project' });
    const attachments = useConversationAttachmentStore.getState();
    attachments.setMountedDir('project', path);
    attachments.archiveWorkspace(path, true);
    withMessages();

    const create = useChatStore.getState().createConversation;
    await expect(create('Project', 'model-x', undefined, path)).rejects.toThrow('Restore the workspace');
    expect(await create('New', 'model-x')).toBe('default');
    expect(attachments.getMountedDir('project')).toBe(path);
    expect(db.createConversation).not.toHaveBeenCalled();
    expect(db.deleteConversation).not.toHaveBeenCalled();
  });

  it('retains the conversation and its workspace when deletion cannot be written', async () => {
    useChatStore.setState({ conversations: [conversation('keep')], currentConversationId: 'keep' });
    const attachments = useConversationAttachmentStore.getState();
    attachments.setMountedDir('keep', '/test/workspace');
    db.deleteConversation.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(useChatStore.getState().deleteConversation('keep')).rejects.toThrow('database unavailable');
    expect(useChatStore.getState().currentConversationId).toBe('keep');
    expect(useChatStore.getState().conversations.map((chat) => chat.id)).toEqual(['keep']);
    expect(attachments.getMountedDir('keep')).toBe('/test/workspace');
  });

  it('falls back to creating when the emptiness check fails', async () => {
    useChatStore.setState({ conversations: [conversation('a')] } as never);
    db.select.mockRejectedValue(new Error('database unavailable'));

    const id = await useChatStore.getState().createConversation('新对话 16:00', 'model-x');

    expect(id).not.toBe('a');
    expect(db.createConversation).toHaveBeenCalledTimes(1);
  });
});
