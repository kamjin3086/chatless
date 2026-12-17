'use client';

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useHistoryStore } from '@/store/historyStore';
import { useTranslation } from '@/i18n/useTranslation';
import { useEffect } from 'react';
import { MessageSquare, Star, Bot, TrendingUp, Calendar } from 'lucide-react';

export default function HistoryStats() {
  const { stats, showStats, loadStats } = useHistoryStore();
  const t = useTranslation();

  useEffect(() => {
    console.log('[HistoryStats] showStats:', showStats, 'stats:', stats);
    if (showStats && !stats) {
      console.log('[HistoryStats] 开始加载统计数据...');
      loadStats();
    }
  }, [showStats, stats, loadStats]);

  // 添加调试日志
  console.log('[HistoryStats] 渲染状态:', { showStats, stats: !!stats });

  if (!showStats) {
    console.log('[HistoryStats] 统计信息被隐藏');
    return null;
  }

  if (!stats) {
    console.log('[HistoryStats] 统计数据为空，显示加载状态');
    return (
      <div className="p-4 border-b border-slate-200 dark:border-slate-700 bg-slate-100/60 dark:bg-slate-900/60">
        <div className="flex items-center justify-center">
          <div className="text-sm text-slate-600">{t('analytics.loadingStats')}</div>
        </div>
      </div>
    );
  }

  console.log('[HistoryStats] 渲染统计数据:', stats);

  const topModels = Object.entries(stats.modelUsage)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5);

  const topTags = Object.entries(stats.tagsUsage)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 8);

  const favoriteShare =
    stats.totalConversations > 0
      ? Math.round((stats.favoriteCount / stats.totalConversations) * 100)
      : 0;

  return (
    <div className="p-4 border-b border-slate-200 dark:border-slate-700 bg-slate-100/60 dark:bg-slate-900/60">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
        {/* 总对话数 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-900/40 backdrop-blur-sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-300">{t('analytics.totalConversations')}</CardTitle>
            <MessageSquare className="h-4 w-4 text-slate-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-slate-900 dark:text-slate-100">{stats.totalConversations}</div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {t('analytics.totalMessages').replace('{0}', () => String(stats.totalMessages))}
            </p>
          </CardContent>
        </Card>

        {/* 收藏数 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-900/40 backdrop-blur-sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-300">{t('analytics.favoriteConversations')}</CardTitle>
            <Star className="h-4 w-4 text-yellow-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-slate-900 dark:text-slate-100">{stats.favoriteCount}</div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {t('analytics.favoriteShare').replace('{0}', () => String(favoriteShare))}
            </p>
          </CardContent>
        </Card>

        {/* 平均消息数 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-900/40 backdrop-blur-sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-300">{t('analytics.averageMessages')}</CardTitle>
            <TrendingUp className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-slate-900 dark:text-slate-100">
              {stats.totalConversations > 0 ? Math.round(stats.totalMessages / stats.totalConversations) : 0}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {t('analytics.averagePerConversation')}
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 模型使用统计 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-900/40 backdrop-blur-sm">
          <CardHeader>
            <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <Bot className="h-4 w-4" />
              {t('analytics.modelUsage')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {topModels.length > 0 ? (
              <div className="space-y-2">
                {topModels.map(([model, count]) => (
                  <div key={model} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="text-xs border-slate-300 dark:border-slate-600/60 text-slate-700 dark:text-slate-200">
                        {model || t('history.unknownModel')}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{count}</div>
                      <div className="w-16 bg-slate-200 rounded-full h-2">
                        <div 
                          className="bg-slate-600 dark:bg-slate-400 h-2 rounded-full" 
                          style={{ 
                            width: `${(count / stats.totalConversations) * 100}%` 
                          }}
                        ></div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">{t('analytics.noData')}</p>
            )}
          </CardContent>
        </Card>

        {/* 标签使用统计 */}
        <Card className="glass-panel bg-white/60 dark:bg-slate-900/40 backdrop-blur-sm">
          <CardHeader>
            <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <Calendar className="h-4 w-4" />
              {t('analytics.popularTags')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {topTags.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {topTags.map(([tag, count]) => (
                  <Badge 
                    key={tag} 
                    variant="secondary" 
                    className="text-xs flex items-center gap-1"
                  >
                    {tag}
                    <span className="bg-slate-300 text-slate-700 rounded-full px-1 text-xs">
                      {count}
                    </span>
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">{t('analytics.noTagData')}</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
} 
