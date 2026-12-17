/**
 * The applied-prompt pill must switch language with the locale: the trigger label
 * and the remove action render translated text, while the user-supplied prompt name
 * and the rendered prompt content stay verbatim.
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import { PromptPill } from '../PromptPill';

const state = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  conversations: [
    {
      id: 'c1',
      system_prompt_applied: {
        promptId: 'p1',
        variableValues: { topic: '缓存' },
      },
    },
  ],
  prompts: [
    {
      id: 'p1',
      name: '翻译助手 $&',
      content: '你是{{topic}}助手',
      variables: [{ key: 'topic', defaultValue: '通用' }],
    },
  ],
}));

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (store: { locale: Locale }) => unknown) =>
    select(state),
}));
vi.mock('@/store/chatStore', () => ({
  useChatStore: (select: (store: unknown) => unknown) =>
    select({
      conversations: state.conversations,
      currentConversationId: 'c1',
      updateConversation: vi.fn(),
    }),
}));
vi.mock('@/store/promptStore', () => ({
  usePromptStore: (select: (store: unknown) => unknown) =>
    select({ prompts: state.prompts }),
}));
// The menu content lives in a portal; render it inline so the markup is testable.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) =>
    children,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) =>
    children,
  DropdownMenuItem: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuSeparator: () => null,
}));

vi.stubGlobal('React', React);

it.each([
  {
    locale: 'en' as Locale,
    // Function replacement keeps the $& in the prompt name out of pattern expansion.
    label: translate('en', 'prompts.appliedPillLabel').replace(
      '{0}',
      () => state.prompts[0].name,
    ),
    remove: translate('en', 'prompts.removeAppliedPrompt'),
    absent: ['提示词：', '移除当前提示词'],
  },
  {
    locale: 'zh' as Locale,
    label: translate('zh', 'prompts.appliedPillLabel').replace(
      '{0}',
      () => state.prompts[0].name,
    ),
    remove: translate('zh', 'prompts.removeAppliedPrompt'),
    absent: ['Prompt:', 'Remove current prompt'],
  },
])('renders the pill in $locale', ({ locale, label, remove, absent }) => {
  state.locale = locale;
  const html = renderToStaticMarkup(createElement(PromptPill));
  expect(html).toContain(label);
  expect(html).toContain(remove);
  // The rendered prompt content is user data and stays verbatim.
  expect(html).toContain('你是缓存助手');
  for (const leftover of absent) {
    expect(html).not.toContain(leftover);
  }
});
