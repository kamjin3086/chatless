/**
 * The analytics surface must switch language with the locale: the page's loading
 * label and the extracted AnalyticsStatsCards render translated text, while model
 * names, tags and the computed counts keep their original values and semantics.
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import type { HistoryStats } from '@/types/history';
import AnalyticsPage from '../page';
import { AnalyticsStatsCards } from '@/components/analytics/AnalyticsStatsCards';

const localeState = vi.hoisted(() => ({ locale: 'zh' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (store: { locale: Locale }) => unknown) =>
    select(localeState),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === 'tab' ? 'analytics' : null),
  }),
}));
vi.mock('@/store/historyStore', () => ({
  useHistoryStore: () => ({ showStats: false }),
}));
vi.mock('@/components/history/HistoryStats', () => ({ default: () => null }));
vi.mock('@/components/history/HistoryToolbar', () => ({ default: () => null }));
vi.mock('@/components/history/HistoryQuickFilter', () => ({
  default: () => null,
}));
vi.mock('@/components/history/HistoryList', () => ({ default: () => null }));
vi.mock('@/lib/historyService', () => ({
  historyService: { getHistoryStats: vi.fn(async () => null) },
}));

vi.stubGlobal('React', React);

const stats: HistoryStats = {
  totalConversations: 10,
  totalMessages: 30,
  favoriteCount: 2,
  modelUsage: { 'gpt-4o': 6, 'qwen-max': 4 },
  tagsUsage: { 研究: 5, 写作: 2 },
};

const emptyStats: HistoryStats = {
  totalConversations: 0,
  totalMessages: 0,
  favoriteCount: 0,
  modelUsage: {},
  tagsUsage: {},
};

describe('analytics page loading state', () => {
  it.each([
    {
      locale: 'en' as Locale,
      label: translate('en', 'analytics.loadingStats'),
    },
    {
      locale: 'zh' as Locale,
      label: translate('zh', 'analytics.loadingStats'),
    },
  ])('renders the $locale loading label', ({ locale, label }) => {
    localeState.locale = locale;
    const html = renderToStaticMarkup(createElement(AnalyticsPage));
    expect(html).toContain(label);
    const other = locale === 'en' ? '加载统计数据中' : 'Loading statistics';
    expect(html).not.toContain(other);
  });
});

describe('analytics stats cards', () => {
  it('renders English labels with the original counts and data', () => {
    localeState.locale = 'en';
    const html = renderToStaticMarkup(
      createElement(AnalyticsStatsCards, { stats }),
    );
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
      '条消息',
      '占比',
    ]) {
      expect(html).not.toContain(leftover);
    }
  });

  it('renders Chinese labels with the original counts and data', () => {
    localeState.locale = 'zh';
    const html = renderToStaticMarkup(
      createElement(AnalyticsStatsCards, { stats }),
    );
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
    ]) {
      expect(html).not.toContain(leftover);
    }
  });

  it('keeps the empty-state and zero semantics when there is no data', () => {
    localeState.locale = 'en';
    const html = renderToStaticMarkup(
      createElement(AnalyticsStatsCards, { stats: emptyStats }),
    );
    expect(html).toContain(translate('en', 'analytics.noData'));
    expect(html).toContain(translate('en', 'analytics.noTagData'));
    expect(html).toContain(
      translate('en', 'analytics.totalMessages').replace('{0}', '0'),
    );
    expect(html).toContain(
      translate('en', 'analytics.favoriteShare').replace('{0}', '0'),
    );

    localeState.locale = 'zh';
    const zhHtml = renderToStaticMarkup(
      createElement(AnalyticsStatsCards, { stats: emptyStats }),
    );
    expect(zhHtml).toContain(translate('zh', 'analytics.noData'));
    expect(zhHtml).toContain(translate('zh', 'analytics.noTagData'));
    expect(zhHtml).toContain('共 0 条消息');
    expect(zhHtml).toContain('占比 0%');
  });
});
