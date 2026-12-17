'use client';

import { MessageSquare, Bot, Tags, TrendingUp, Star } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useTranslation } from '@/i18n/useTranslation';
import { HistoryStats as HistoryStatsType } from '@/types/history';

/**
 * 统计页的概览卡片与使用统计图表。数据由页面通过 historyService 加载后传入；
 * 文案随 locale 切换，计数与用户数据保持原值。
 */
export function AnalyticsStatsCards({
  stats,
}: { stats: HistoryStatsType | null }) {
  const t = useTranslation();
  const topModels = stats
    ? Object.entries(stats.modelUsage)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 5)
    : [];

  const topTags = stats
    ? Object.entries(stats.tagsUsage)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 8)
    : [];

  const favoriteShare =
    stats && stats.totalConversations > 0
      ? Math.round((stats.favoriteCount / stats.totalConversations) * 100)
      : 0;

  return (
    <>
      {/* 概览统计卡片 */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Card className="glass-panel bg-white/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/40">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-slate-500">
              {t('analytics.totalConversations')}
            </CardTitle>
            <MessageSquare className="h-4 w-4 text-slate-500" />
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold text-slate-800 dark:text-slate-100">
              {stats?.totalConversations || 0}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {t('analytics.totalMessages').replace('{0}', () =>
                String(stats?.totalMessages || 0),
              )}
            </p>
          </CardContent>
        </Card>

        <Card className="glass-panel bg-white/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/40">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-slate-500">
              {t('analytics.favoriteConversations')}
            </CardTitle>
            <Star className="h-4 w-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold text-slate-800 dark:text-slate-100">
              {stats?.favoriteCount || 0}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {t('analytics.favoriteShare').replace('{0}', () =>
                String(favoriteShare),
              )}
            </p>
          </CardContent>
        </Card>

        <Card className="glass-panel bg-white/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/40">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-slate-500">
              {t('analytics.averageMessages')}
            </CardTitle>
            <TrendingUp className="h-4 w-4 text-emerald-500" />
          </CardHeader>
          <CardContent>
            <div className="text-xl font-semibold text-slate-800 dark:text-slate-100">
              {stats && stats.totalConversations > 0
                ? Math.round(stats.totalMessages / stats.totalConversations)
                : 0}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {t('analytics.averagePerConversation')}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* 详细统计图表 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 模型使用统计 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/40">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-medium text-slate-500 flex items-center gap-2">
              <Bot className="h-4 w-4" />
              {t('analytics.modelUsage')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {topModels.length > 0 ? (
              <div className="space-y-2.5">
                {topModels.map(([model, count]) => (
                  <div
                    key={model}
                    className="flex items-center justify-between"
                  >
                    <Badge
                      variant="outline"
                      className="text-[11px] border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300"
                    >
                      {model || t('history.unknownModel')}
                    </Badge>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                        {count}
                      </span>
                      <div className="w-16 bg-slate-200 dark:bg-slate-700 rounded-full h-1.5">
                        <div
                          className="bg-slate-600 dark:bg-slate-400 h-1.5 rounded-full"
                          style={{
                            width: `${stats ? (count / stats.totalConversations) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400">{t('analytics.noData')}</p>
            )}
          </CardContent>
        </Card>

        {/* 标签使用统计 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/40">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-medium text-slate-500 flex items-center gap-2">
              <Tags className="h-4 w-4" />
              {t('analytics.popularTags')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {topTags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {topTags.map(([tag, count]) => (
                  <Badge
                    key={tag}
                    variant="secondary"
                    className="text-[11px] flex items-center gap-1 bg-slate-100 dark:bg-slate-700"
                  >
                    {tag}
                    <span className="bg-slate-200 dark:bg-slate-600 text-slate-600 dark:text-slate-300 rounded-full px-1 text-[10px]">
                      {count}
                    </span>
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                {t('analytics.noTagData')}
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
