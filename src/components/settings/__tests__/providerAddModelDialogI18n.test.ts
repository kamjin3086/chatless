import React, { createElement, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { ProviderAddModelDialog } from '../ProviderAddModelDialog';

const state = vi.hoisted(() => ({ locale: 'zh' as Locale }));

vi.stubGlobal('React', React);

vi.mock('@/store/localeStore', () => {
  const getState = () => ({ locale: state.locale });
  const useLocaleStore = (
    selector: (snapshot: ReturnType<typeof getState>) => unknown,
  ) => selector(getState());
  return { useLocaleStore: Object.assign(useLocaleStore, { getState }) };
});
// The dialog mock ignores `open`, so the row labels render even though the
// dialog starts closed; the select mock keeps Radix out of the static markup.
vi.mock('@/components/ui/dialog', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Dialog: inline,
    DialogContent: inline,
    DialogHeader: inline,
    DialogTitle: inline,
    DialogTrigger: ({ children }: PropsWithChildren) => children,
    DialogFooter: inline,
    DialogDescription: inline,
  };
});
vi.mock('@/components/ui/select', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Select: inline,
    SelectContent: inline,
    SelectTrigger: inline,
    SelectItem: ({ children, value }: PropsWithChildren<{ value: string }>) =>
      createElement('span', { 'data-value': value }, children),
    SelectValue: ({ placeholder }: { placeholder?: string }) => placeholder,
  };
});
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());

it.each([
  [
    'zh',
    '>模型名称（显示名，可选）</label>',
    '>模型 ID</label>',
    '>请求策略</span>',
  ],
  [
    'en',
    '>Display name (optional)</label>',
    '>Model ID</label>',
    '>Request strategy</span>',
  ],
] as const)(
  'renders the per-row field labels of the add-model dialog in %s',
  (locale, nameLabel, idLabel, strategyLabel) => {
    state.locale = locale;
    const html = renderToStaticMarkup(
      createElement(ProviderAddModelDialog, {
        providerName: 'FixtureProvider',
      }),
    );
    // The `</label>` / `</span>` suffixes separate the visible mobile row
    // labels from the wide-screen column headers that reuse the same keys.
    expect(html).toContain(nameLabel);
    expect(html).toContain(idLabel);
    expect(html).toContain(strategyLabel);
  },
);
