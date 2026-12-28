/**
 * AgentRunSettings renders the reliability controls from the runSettings defaults
 * and resolves every `agentRunSettings.*` key in both locales (a missing key would
 * render the raw key name in the UI).
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it, vi } from 'vitest';
import { dictionaries, translate } from '@/i18n';
import type { Locale, TranslationKey } from '@/i18n/types';

const localeState = vi.hoisted(() => ({
  locale: 'zh' as Locale,
}));

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: typeof localeState) => unknown) =>
    select(localeState),
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
  Toaster: () => null,
}));

vi.mock('@/lib/mcp/agentLoop/runSettings', () => ({
  DEFAULT_RUN_SETTINGS: {
    maxToolRounds: 50,
    retryEnabled: true,
    maxRetries: 4,
    retryDelayMs: 5000,
    toolTimeoutMs: 1800000,
    autoCompact: true,
    compactThreshold: 80,
  },
  getRunSettings: () =>
    Promise.resolve({
      maxToolRounds: 50,
      retryEnabled: true,
      maxRetries: 4,
      retryDelayMs: 5000,
      toolTimeoutMs: 1800000,
      autoCompact: true,
      compactThreshold: 80,
    }),
  setRunSettings: vi.fn(),
  resetRunSettings: vi.fn(),
}));

import { AgentRunSettings } from '../AgentRunSettings';

beforeAll(() => vi.stubGlobal('React', React));

function render(locale: Locale) {
  localeState.locale = locale;
  return renderToStaticMarkup(React.createElement(AgentRunSettings));
}

it.each([
  {
    locale: 'zh' as Locale,
    title: '智能体运行',
    rounds: '工具轮次上限',
    reset: '恢复默认',
  },
  {
    locale: 'en' as Locale,
    title: 'Agent run',
    rounds: 'Max tool rounds',
    reset: 'Reset to defaults',
  },
])(
  '$locale renders the run settings section',
  ({ locale, title, rounds, reset }) => {
    const html = render(locale);
    expect(html).toContain(title);
    expect(html).toContain(rounds);
    expect(html).toContain(reset);
    expect(html).toContain('value="5"');
    expect(html).toContain('value="30"');
    // No unresolved key leaks into the rendered copy.
    expect(html).not.toContain('agentRunSettings.');
  },
);

it('every agentRunSettings key resolves in both locales without placeholders', () => {
  const keys = (Object.keys(dictionaries.zh) as TranslationKey[]).filter(
    (key) => key.startsWith('agentRunSettings.'),
  );
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) {
    expect(translate('zh', key)).not.toBe(key);
    expect(translate('en', key)).not.toBe(key);
    expect(translate('en', key)).not.toContain('{');
  }
});
