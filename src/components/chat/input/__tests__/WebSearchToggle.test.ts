import React, { createElement, type PropsWithChildren } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import type { WebSearchMode } from '@/store/webSearchStore';

const { localeState, webSearchState, networkState, setModeMock } = vi.hoisted(
  () => ({
    localeState: { locale: 'en' as Locale },
    webSearchState: {
      mode: 'off' as WebSearchMode,
      modeChosen: false,
      initialized: true,
      provider: 'google' as const,
      apiKeyGoogle: '',
      cseIdGoogle: '',
      apiKeyBing: '',
      apiKeyOllama: '',
      apiKeyTavily: '',
      apiKeyBrave: '',
      searxngBaseUrl: '',
      getConversationProvider: () => 'google' as const,
    },
    networkState: { offline: false },
    setModeMock: vi.fn(async () => true),
  }),
);

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: typeof localeState) => Locale) =>
    select(localeState),
}));
vi.mock('@/store/webSearchStore', () => ({
  useWebSearchStore: (select: (state: typeof webSearchState) => unknown) =>
    select(Object.assign({}, webSearchState, { setMode: setModeMock })),
}));
vi.mock('@/store/networkPreferences', () => ({
  useNetworkPreferences: (select: (state: typeof networkState) => unknown) =>
    select(networkState),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/chat/androidChatNavigation', () => ({
  useAndroidChatNavigation: () => null,
}));
vi.mock('@/components/ui/action-panel', async (importOriginal) => {
  const panel =
    await importOriginal<typeof import('@/components/ui/action-panel')>();
  return {
    ...panel,
    ActionPanelContent: ({ children }: PropsWithChildren) => children,
  };
});
vi.stubGlobal('React', React);

import { WebSearchToggle } from '../WebSearchToggle';

function resetState() {
  webSearchState.mode = 'off';
  webSearchState.modeChosen = false;
  webSearchState.initialized = true;
  webSearchState.provider = 'google';
  webSearchState.apiKeyGoogle = '';
  webSearchState.cseIdGoogle = '';
  networkState.offline = false;
  setModeMock.mockClear();
  setModeMock.mockResolvedValue(true);
}

test('first use shows disclosure and all modes without consenting', () => {
  resetState();
  const html = renderToStaticMarkup(createElement(WebSearchToggle));
  expect(html).toContain('search terms');
  expect(html).toContain('all chats');
  expect(html).toContain('Smart (recommended)');
  expect(html).toContain('Off');
  expect(html).toContain('Smart');
  expect(html).toContain('Prefer Web');
  expect(html).not.toContain('>Enabled<');
  expect(setModeMock).not.toHaveBeenCalled();
});

test('chosen smart with unconfigured current provider reports not ready', () => {
  resetState();
  webSearchState.mode = 'smart';
  webSearchState.modeChosen = true;
  const html = renderToStaticMarkup(
    createElement(WebSearchToggle, { conversationId: 'conv-1' }),
  );
  expect(html).toContain('Search provider is not configured');
  expect(html).toContain('Google');
  expect(html).toContain('Configure keys');
});

test('offline state is disclosed', () => {
  resetState();
  webSearchState.mode = 'prefer';
  webSearchState.modeChosen = true;
  networkState.offline = true;
  const html = renderToStaticMarkup(createElement(WebSearchToggle));
  expect(html).toContain('Offline mode');
});

test('translation keys exist in both locales', async () => {
  const en = (await import('@/i18n/locales/en-US')).default;
  const zh = (await import('@/i18n/locales/zh-CN')).default;
  for (const key of [
    'chatComposer.webSearchMode',
    'chatComposer.webSearchModeOff',
    'chatComposer.webSearchModeOffDescription',
    'chatComposer.webSearchModeSmart',
    'chatComposer.webSearchModeSmartDescription',
    'chatComposer.webSearchModePrefer',
    'chatComposer.webSearchModePreferDescription',
    'chatComposer.webSearchFirstUseDisclosure',
    'chatComposer.webSearchNotChosen',
    'chatComposer.webSearchProviderNotReady',
    'chatComposer.webSearchOffline',
    'chatComposer.webSearchSaveFailed',
  ] as const) {
    expect(en[key], `en ${key}`).toBeTruthy();
    expect(zh[key], `zh ${key}`).toBeTruthy();
  }
});

test('mode changes go through setMode with retry, never the legacy toggle', () => {
  const source = readFileSync(
    resolve(__dirname, '../WebSearchToggle.tsx'),
    'utf8',
  );
  expect(source).toContain('const saved = await setMode(nextMode)');
  expect(source).toContain('applyMode(failedMode)');
  expect(source).toContain("t('error.retry')");
  expect(source).not.toContain('toggleWebSearch');
  expect(source).not.toContain('useEffect');
});
