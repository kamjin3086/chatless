import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';

const holder = vi.hoisted(() => ({ locale: 'zh' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: Locale }) => unknown) =>
    select(holder),
}));
vi.mock('@/store/chatStore', () => ({
  useChatStore: (
    select: (state: {
      currentConversationId: string;
      conversations: unknown[];
    }) => unknown,
  ) => select({ currentConversationId: 'conv-1', conversations: [] }),
}));
vi.mock('@/store/conversationAttachmentStore', () => ({
  useConversationAttachmentStore: (
    select: (state: {
      mountedDirByConversation: Record<string, string>;
    }) => unknown,
  ) => select({ mountedDirByConversation: {} }),
}));
vi.mock('@/contexts/SidebarContext', () => ({
  useSidebar: () => ({
    toggleSidebar: vi.fn(),
    isSidebarOpen: true,
    newConversation: vi.fn(),
  }),
}));
vi.mock('@/lib/mcp/chatIntegration', () => ({
  getEnabledConfiguredServers: async () => [],
  getConnectedServers: async () => [],
  getEnabledServersForConversation: async () => [],
  setEnabledServersForConversation: async () => {},
}));
vi.mock('../ModelSelector', () => ({ ModelSelector: () => null }));
vi.mock('../PromptPill', () => ({ PromptPill: () => null }));
vi.mock('../ConversationApprovalControl', () => ({
  ConversationApprovalControl: () => null,
}));
vi.mock('../MessageNavigationMenu', () => ({
  MessageNavigationMenu: () => null,
}));
vi.mock('../ThinkingLevelSwitch', () => ({ ThinkingLevelSwitch: () => null }));
vi.mock('../EditableTitle', () => ({
  EditableTitle: ({ initialTitle }: { initialTitle: string }) =>
    createElement('h1', {}, initialTitle),
}));
vi.mock('../ConversationExportDialog', () => ({
  ConversationExportDialog: () => null,
}));
vi.mock('../DeleteConversationDialog', () => ({
  DeleteConversationDialog: () => null,
}));

import { ChatHeader } from '../ChatHeader';

beforeAll(() => vi.stubGlobal('React', React));

it('renders on Android with the pending-compression selector without a TDZ crash', () => {
  const html = renderToStaticMarkup(
    createElement(ChatHeader, {
      title: '测试会话',
      allMetadata: [],
      catalogMetadata: [],
      currentModelId: null,
      onModelChange: vi.fn(),
      onTitleChange: vi.fn(),
      onDelete: vi.fn(),
    }),
  );
  expect(html).toContain('测试会话');
  expect(html).toContain('aria-label');
});
