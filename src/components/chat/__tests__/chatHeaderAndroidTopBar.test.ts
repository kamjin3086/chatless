/**
 * The phone chat top bar: the model selector owns the flexible center, the
 * conversation title is not drawn (rename remains in the drawer),
 * and the drawer, thinking and more controls keep stable 44px touch targets.
 * The desktop header must keep its visible title and centering spacer.
 */
import React, {
  createElement,
  type PropsWithChildren,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { AndroidChatNavigationContext } from '../androidChatNavigation';

const holder = vi.hoisted(() => ({ locale: 'zh' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: Locale }) => unknown) =>
    select(holder),
}));
vi.mock('@/store/chatStore', () => ({
  useChatStore: (
    select: (state: { currentConversationId: string }) => unknown,
  ) => select({ currentConversationId: 'conv-1' }),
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
// The compress entry's disabled state comes from the shared snapshot the hook
// exposes; the test drives it here instead of re-deriving availability.
const compact = vi.hoisted(() => ({
  pending: false,
  block: null as string | null,
  request: vi.fn(),
}));
vi.mock('@/lib/mcp/chatIntegration', () => ({
  getEnabledConfiguredServers: async () => [],
  getConnectedServers: async () => [],
  getEnabledServersForConversation: async () => [],
  setEnabledServersForConversation: async () => {},
}));
vi.mock('../useManualCompact', () => ({
  useManualCompact: () => ({
    pending: compact.pending,
    block: compact.block,
    request: compact.request,
  }),
}));
// SSR cannot open a Radix menu: render the content inline so a test can assert
// item state, and mark each item's disabled state explicitly.
vi.mock('@/components/ui/dropdown-menu', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/components/ui/dropdown-menu')>();
  return {
    ...actual,
    DropdownMenuContent: ({ children }: { children?: ReactNode }) =>
      createElement('div', {}, children),
    DropdownMenuItem: (props: Record<string, unknown>) =>
      createElement(
        'button',
        {
          type: 'button',
          disabled: Boolean(props.disabled) || undefined,
          'data-menu-item': 'true',
        },
        props.children as ReactNode,
      ),
  };
});
vi.mock('../ModelSelector', () => ({
  ModelSelector: () =>
    createElement('div', { 'data-testid': 'model-selector' }),
}));
vi.mock('../PromptPill', () => ({ PromptPill: () => null }));
vi.mock('../ConversationApprovalControl', () => ({
  ConversationApprovalControl: () => null,
}));
vi.mock('../MessageNavigationMenu', () => ({
  MessageNavigationMenu: () => null,
}));
vi.mock('../ConversationExportDialog', () => ({
  ConversationExportDialog: () => null,
}));
vi.mock('../DeleteConversationDialog', () => ({
  DeleteConversationDialog: () => null,
}));
vi.mock('../DefaultStarButton', () => ({ DefaultStarButton: () => null }));
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getDefaultThinkingLevel: async () => null,
      setDefaultThinkingLevel: async () => {},
      removeDefaultThinkingLevel: async () => {},
    },
  },
}));
vi.mock('@/lib/model-parameters', () => ({
  ModelParametersService: {
    getRawModelParameters: async () => ({}),
    getModelParameters: async () => ({}),
    setModelParameters: async () => {},
    setSessionParameters: async () => {},
  },
}));
vi.mock('@/lib/chat/messageThinkingScope', () => ({
  peekMessageScope: () => null,
  subscribeMessageScope: () => () => {},
  setMessageScope: vi.fn(),
  clearMessageScope: vi.fn(),
}));
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  PopoverTrigger: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  PopoverContent: () => null,
}));
vi.mock('../EditableTitle', () => ({
  EditableTitle: ({
    initialTitle,
    className,
  }: {
    initialTitle: string;
    className?: string;
  }) => createElement('h1', { className }, initialTitle),
}));

import { translate } from '@/i18n';
import { ChatHeader } from '../ChatHeader';

beforeAll(() => vi.stubGlobal('React', React));

beforeEach(() => {
  compact.pending = false;
  compact.block = null;
  compact.request.mockClear();
});

const androidNav = {
  showConversations: vi.fn(),
  openModelSettings: vi.fn(),
  openSettings: vi.fn(),
};

function renderHeader(android: boolean) {
  const header = createElement(ChatHeader, {
    title: '今日新对话',
    allMetadata: [],
    catalogMetadata: [],
    currentModelId: 'qwen-max',
    onModelChange: vi.fn(),
    onTitleChange: vi.fn(),
    onDelete: vi.fn(),
  });
  return renderToStaticMarkup(
    android
      ? createElement(
          AndroidChatNavigationContext.Provider,
          { value: androidNav },
          header,
        )
      : header,
  );
}

it('drops the visible conversation title and its spacer from the phone bar', () => {
  const html = renderHeader(true);
  expect(html).not.toContain('今日新对话');
  expect(html).not.toContain('data-tauri-drag-region');
  expect(html).not.toContain('basis-[4.5rem]');
  expect(html).toContain('flex-none gap-0');
});

it('keeps stable touch targets on the phone drawer, thinking and more controls', () => {
  const html = renderHeader(true);
  expect(html).toContain('size-11');
  expect(html).toContain('min-h-11 min-w-11');
});

it('draws the thinking level as icon-only with an accessible level at narrow widths', () => {
  const html = renderHeader(true);
  expect(html).toContain('hidden sm:inline');
  expect(html).toMatch(/aria-label="[^"]*auto/);
});

it('preserves the desktop header: visible title, drag spacer, no mobile classes', () => {
  const html = renderHeader(false);
  expect(html).toContain('今日新对话');
  expect(html).toContain('data-tauri-drag-region');
  expect(html).not.toContain('hidden sm:inline');
  expect(html).not.toContain('min-h-11 min-w-11');
});

function compressMenuItem(html: string): string {
  const label = translate('zh', 'agentProgress.compact');
  const items =
    html.match(/<button[^>]*data-menu-item[^>]*>[\s\S]*?<\/button>/g) ?? [];
  const found = items.find((item) => item.includes(label));
  expect(found).toBeDefined();
  return found!;
}

it('disables the Android compress entry while the shared snapshot blocks it', () => {
  compact.block = 'usage-too-low';
  const html = renderHeader(true);
  expect(compressMenuItem(html)).toContain('disabled');
});

it('keeps the Android compress entry enabled when the snapshot allows it', () => {
  const html = renderHeader(true);
  expect(compressMenuItem(html)).not.toContain('disabled');
});

it('shows the compress entry busy while a compaction is pending', () => {
  compact.pending = true;
  const html = renderHeader(true);
  expect(compressMenuItem(html)).toContain('disabled');
});
