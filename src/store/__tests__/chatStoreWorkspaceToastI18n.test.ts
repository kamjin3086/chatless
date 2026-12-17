/**
 * The workspace-failure toast is actionable notification text: its title follows the
 * current locale while the runtime error behind it stays verbatim, and the operation
 * behavior (record the error, keep the conversation) is unchanged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Locale, TranslationKey } from '@/i18n/types';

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

const localeState = vi.hoisted(() => ({ locale: 'zh' as Locale }));

const platform = vi.hoisted(() => ({ android: false }));

const db = vi.hoisted(() => ({
  select: vi.fn(async () => []),
  createConversation: vi.fn(async () => {}),
}));

const workspace = vi.hoisted(() => ({
  ensureConversationWorkspace: vi.fn(async () => {
    throw new Error('workspace boom');
  }),
}));

const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock('@/store/localeStore', async () => {
  const { translate } = await import('@/i18n');
  return {
    useLocaleStore: {
      getState: () => ({
        locale: localeState.locale,
        t: (key: TranslationKey) => translate(localeState.locale, key),
      }),
    },
  };
});

vi.mock('@/lib/utils/runtimePlatform', () => ({
  isAndroidTauri: () => platform.android,
}));

vi.mock('@/lib/agentWorkspace/workspaceService', () => workspace);

vi.mock('@/components/ui/sonner', () => ({ toast }));

vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({ select: db.select }),
      getConversationRepository: () => ({ create: db.createConversation }),
      getMessageRepository: () => ({}),
    }),
  },
}));

import { useChatStore } from '../chatStore';
import { useConversationAttachmentStore } from '../conversationAttachmentStore';

beforeEach(() => {
  localeState.locale = 'zh';
  platform.android = false;
  db.select.mockClear();
  db.createConversation.mockClear();
  workspace.ensureConversationWorkspace.mockClear();
  toast.error.mockClear();
  useConversationAttachmentStore.setState({
    mountedDirByConversation: {},
    sessionDirByConversation: {},
    workspaceExistsByConversation: {},
    workspaceErrorByConversation: {},
    archivedConversations: {},
    archivedWorkspaces: {},
    openedWorkspaces: [],
  });
  useChatStore.setState({
    conversations: [],
    currentConversationId: null,
    pendingWorkspace: null,
    inputDrafts: {},
    lastUsedModelPerChat: {},
    _messagesLoaded: {},
  } as never);
});

describe('the workspace-failure toast follows the locale', () => {
  it('renders the English title and keeps the runtime error verbatim', async () => {
    localeState.locale = 'en';
    await useChatStore.getState().createConversation('t', 'model-a');

    expect(workspace.ensureConversationWorkspace).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't prepare the conversation workspace",
      { description: 'workspace boom' },
    );
    expect(
      useConversationAttachmentStore.getState().workspaceErrorByConversation[
        useChatStore.getState().conversations[0].id
      ],
    ).toBe('workspace boom');
  });

  it('renders the Chinese title and keeps the runtime error verbatim', async () => {
    localeState.locale = 'zh';
    await useChatStore.getState().createConversation('t', 'model-a');

    expect(toast.error).toHaveBeenCalledWith('无法准备会话工作目录', {
      description: 'workspace boom',
    });
  });
});
