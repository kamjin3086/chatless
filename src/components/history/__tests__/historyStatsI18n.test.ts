/**
 * The history stats drawer must switch language with the locale: its loading label
 * and stat cards render translated text, while model names, tags and the computed
 * counts keep their original values and semantics. The drawer keeps its own layout,
 * hidden state and load-on-open behaviour - only the strings change.
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import type { HistoryStats as HistoryStatsData } from '@/types/history';
import HistoryStats from '../HistoryStats';

let locale: Locale = 'zh';
const historyState = {
  showStats: true,
  stats: null as HistoryStatsData | null,
  loadStats: vi.fn(),
};

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: Locale }) => unknown) =>
    select({ locale }),
}));
vi.mock('@/store/historyStore', () => ({
  useHistoryStore: () => historyState,
}));

beforeAll(() => {
  vi.stubGlobal('React', React);
  // The drawer logs its render states on every render; keep the test output clean.
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const stats: HistoryStatsData = {
  totalConversations: 10,
  totalMessages: 30,
  favoriteCount: 2,
  modelUsage: { 'gpt-4o': 6, 'qwen-max': 4 },
  tagsUsage: { 研究: 5, 写作: 2 },
};

const emptyStats: HistoryStatsData = {
  totalConversations: 0,
  totalMessages: 0,
  favoriteCount: 0,
  modelUsage: {},
  tagsUsage: {},
};

describe('history stats drawer visibility', () => {
  it('renders nothing while the drawer is hidden', () => {
    locale = 'zh';
    historyState.showStats = false;
    historyState.stats = null;
    expect(renderToStaticMarkup(createElement(HistoryStats))).toBe('');
    historyState.showStats = true;
  });
});

describe('history stats drawer loading state', () => {
  it.each([
    {
      language: 'en' as Locale,
      label: translate('en', 'analytics.loadingStats'),
      other: '加载统计数据中',
    },
    {
      language: 'zh' as Locale,
      label: translate('zh', 'analytics.loadingStats'),
      other: 'Loading statistics',
    },
  ])(
    'renders the $language loading label while the stats load',
    ({ language, label, other }) => {
      locale = language;
      historyState.showStats = true;
      historyState.stats = null;
      const html = renderToStaticMarkup(createElement(HistoryStats));
      expect(html).toContain(label);
      expect(html).not.toContain(other);
    },
  );
});

describe('history stats drawer cards', () => {
  it('renders English labels with the original counts and data', () => {
    locale = 'en';
    historyState.showStats = true;
    historyState.stats = stats;
    const html = renderToStaticMarkup(createElement(HistoryStats));
    expect(html).toContain(translate('en', 'analytics.totalConversations'));
    expect(html).toContain(translate('en', 'analytics.favoriteConversations'));
    expect(html).toContain(translate('en', 'analytics.averageMessages'));
    expect(html).toContain(translate('en', 'analytics.averagePerConversation'));
    expect(html).toContain(translate('en', 'analytics.modelUsage'));
    expect(html).toContain(translate('en', 'analytics.popularTags'));
    // Interpolated counts keep their numeric semantics: 30 messages, 20%, average 3.
    expect(html).toContain(
      translate('en', 'analytics.totalMessages').replace('{0}', '30'),
    );
    expect(html).toContain(
      translate('en', 'analytics.favoriteShare').replace('{0}', '20'),
    );
    expect(html).toContain('>3<');
    // User data is never translated: model names and tags stay verbatim.
    expect(html).toContain('gpt-4o');
    expect(html).toContain('qwen-max');
    expect(html).toContain('研究');
    expect(html).toContain('写作');
    // No Chinese label leaks into the English render.
    for (const leftover of [
      '总对话数',
      '收藏对话',
      '平均消息数',
      '每个对话平均',
      '模型使用统计',
      '热门标签',
      '暂无数据',
      '暂无标签数据',
      '条消息',
      '占比',
      '正在加载',
    ]) {
      expect(html).not.toContain(leftover);
    }
  });

  it('renders Chinese labels with the original counts and data', () => {
    locale = 'zh';
    historyState.showStats = true;
    historyState.stats = stats;
    const html = renderToStaticMarkup(createElement(HistoryStats));
    expect(html).toContain(translate('zh', 'analytics.totalConversations'));
    expect(html).toContain('共 30 条消息');
    expect(html).toContain('占比 20%');
    expect(html).toContain(translate('zh', 'analytics.averagePerConversation'));
    expect(html).toContain(translate('zh', 'analytics.modelUsage'));
    expect(html).toContain(translate('zh', 'analytics.popularTags'));
    expect(html).toContain('gpt-4o');
    expect(html).toContain('研究');
    for (const leftover of [
      'Total conversations',
      'Favorite conversations',
      'Average messages',
      'Model usage',
      'Popular tags',
      'Loading statistics',
    ]) {
      expect(html).not.toContain(leftover);
    }
  });

  it('keeps the empty-state and zero semantics when there is no data', () => {
    locale = 'en';
    historyState.showStats = true;
    historyState.stats = emptyStats;
    const html = renderToStaticMarkup(createElement(HistoryStats));
    expect(html).toContain(translate('en', 'analytics.noData'));
    expect(html).toContain(translate('en', 'analytics.noTagData'));
    expect(html).toContain(
      translate('en', 'analytics.totalMessages').replace('{0}', '0'),
    );
    expect(html).toContain(
      translate('en', 'analytics.favoriteShare').replace('{0}', '0'),
    );

    locale = 'zh';
    const zhHtml = renderToStaticMarkup(createElement(HistoryStats));
    expect(zhHtml).toContain(translate('zh', 'analytics.noData'));
    expect(zhHtml).toContain(translate('zh', 'analytics.noTagData'));
    expect(zhHtml).toContain('共 0 条消息');
    expect(zhHtml).toContain('占比 0%');
  });
});
