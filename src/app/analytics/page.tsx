'use client';

import { useState, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { PageTabs } from '@/components/ui/PageTabs';
import { History, BarChart3 } from 'lucide-react';

// 历史记录组件
import HistoryStats from '@/components/history/HistoryStats';
import HistoryToolbar from '@/components/history/HistoryToolbar';
import HistoryQuickFilter from '@/components/history/HistoryQuickFilter';
import HistoryList from '@/components/history/HistoryList';
import { useHistoryStore } from '@/store/historyStore';
import { useTranslation } from '@/i18n/useTranslation';

// 统计组件
import { AnalyticsToolbar } from "@/components/analytics/AnalyticsToolbar";
import { AnalyticsStatsCards } from "@/components/analytics/AnalyticsStatsCards";
import { historyService } from "@/lib/historyService";
import { HistoryStats as HistoryStatsType } from "@/types/history";

export default function AnalyticsPage() {
  const searchParams = useSearchParams();
  const t = useTranslation();
  const tabs = [
    { id: 'history', label: t('history.tab'), icon: <History className="w-4 h-4" /> },
    { id: 'analytics', label: t('nav.analytics'), icon: <BarChart3 className="w-4 h-4" /> },
  ];
  
  // Tab 状态
  const [activeTab, setActiveTab] = useState<string>(() => {
    const tabParam = searchParams.get('tab');
    return tabParam === 'history' || tabParam === 'analytics' ? tabParam : 'history';
  });

  // URL 参数同步
  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'history' || tabParam === 'analytics') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  return (
    <div className="flex flex-col h-full bg-white/100 dark:bg-slate-900/95 overflow-hidden glass-surface">
      {/* 顶部 Tab */}
      <PageTabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {/* 内容区域 */}
      <div className="flex-1 overflow-hidden">
        {activeTab === 'history' ? (
          <HistoryContent />
        ) : (
          <AnalyticsContent />
        )}
      </div>
    </div>
  );
}

// 历史记录内容
function HistoryContent() {
  const { showStats } = useHistoryStore();

  return (
    <div className="flex flex-col h-full bg-slate-50 dark:bg-slate-900 glass-surface">
      {/* 统计信息抽屉 */}
      <div className={`transition-all duration-300 ease-in-out overflow-hidden ${
        showStats ? 'max-h-screen opacity-100' : 'max-h-0 opacity-0'
      }`}>
        <HistoryStats />
      </div>
      
      {/* 工具栏 */}
      <HistoryToolbar />
      
      {/* 快速筛选栏 */}
      <HistoryQuickFilter />
      
      {/* 对话列表 */}
      <div className="flex-1 min-h-0">
        <HistoryList />
      </div>
    </div>
  );
}

// 统计内容
function AnalyticsContent() {
  const t = useTranslation();
  const [stats, setStats] = useState<HistoryStatsType | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [range, setRange] = useState<string>('30');

  useEffect(() => {
    const loadStats = async () => {
      try {
        setIsLoading(true);
        const historyStats = await historyService.getHistoryStats();
        setStats(historyStats);
      } catch (error) {
        console.error('加载统计数据失败:', error);
      } finally {
        setIsLoading(false);
      }
    };

    loadStats();
  }, []);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center text-slate-500">
        {t('analytics.loadingStats')}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <AnalyticsToolbar 
        range={range}
        onRangeChange={setRange}
        onExport={() => {}}
        onRefresh={() => window.location.reload()}
      />
      
      <div className="flex-1 p-4 overflow-y-auto bg-slate-50 dark:bg-slate-900/50">
        <AnalyticsStatsCards stats={stats} />
      </div>
    </div>
  );
}
