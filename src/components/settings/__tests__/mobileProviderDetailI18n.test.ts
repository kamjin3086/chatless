import React, { createElement, useState, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { AiModelSettings } from '../AiModelSettings';

const h = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  providerName: 'FixtureProvider',
}));

vi.stubGlobal('React', React);

// Server rendering cannot read the client store snapshot or mount Radix portals.
vi.mock('@/store/localeStore', () => {
  const getState = () => ({ locale: h.locale });
  const useLocaleStore = (
    selector: (snapshot: ReturnType<typeof getState>) => unknown,
  ) => selector(getState());
  return { useLocaleStore: Object.assign(useLocaleStore, { getState }) };
});
vi.mock('../useStableProviderIcon', () => ({
  useStableProviderIcon: () => ({ iconSrc: '/provider-icon.svg' }),
}));
vi.mock('@/hooks/useProviderManagement', () => ({
  useProviderManagement: () => ({
    providers: [
      {
        name: h.providerName,
        displayName: 'Fixture Provider',
        api_base_url: 'http://localhost:1234/v1',
        requiresApiKey: false,
        models: [],
      },
    ],
    isLoading: false,
    handleServiceUrlChange: vi.fn(),
    handleProviderDefaultApiKeyChange: vi.fn(),
    handleModelApiKeyChange: vi.fn(),
    handleSingleProviderRefresh: vi.fn(),
    handlePreferenceChange: vi.fn(),
  }),
}));
vi.mock('../ProviderSettings', () => ({ ProviderSettings: () => null }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/components/ui/dialog', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Dialog: inline,
    DialogContent: inline,
    DialogHeader: inline,
    DialogTitle: inline,
    DialogTrigger: ({ children }: PropsWithChildren) => children,
  };
});
vi.mock('@/components/ui/checkbox', () => ({
  Checkbox: ({ id }: { id: string }) =>
    createElement('input', { id, type: 'checkbox' }),
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock('@/lib/provider/ProviderRepository', () => ({
  providerRepository: { setVisibility: vi.fn() },
}));
// The compact detail view sits behind internal state (openProviderName,
// orderedNames); seed those useState slots in source order so the static
// markup renders the back button instead of the empty list.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());

const CompactSettings = AiModelSettings as unknown as React.FC<{
  compact?: boolean;
}>;

const renderCompactDetail = () => {
  vi.mocked(useState)
    .mockReturnValueOnce([false, vi.fn()]) // providerPickerOpen
    .mockReturnValueOnce([null, vi.fn()]) // lastUsedPair
    .mockReturnValueOnce([h.providerName, vi.fn()]) // openProviderName
    .mockReturnValueOnce([false, vi.fn()]) // exportingLogs
    .mockReturnValueOnce(['', vi.fn()]) // searchQuery
    .mockReturnValueOnce(['all', vi.fn()]) // statusFilter
    .mockReturnValueOnce([[h.providerName], vi.fn()]); // orderedNames
  return renderToStaticMarkup(
    createElement(CompactSettings, { compact: true }),
  );
};

it.each([
  ['zh', '返回模型服务'],
  ['en', 'Back to providers'],
] as const)(
  'renders the compact provider detail back button in %s',
  (locale, back) => {
    h.locale = locale;
    const html = renderCompactDetail();
    expect(html).toContain(`>${back}</button>`);
  },
);
