import { HistoryItem, HistoryFilter, HistoryGroup, HistoryStats } from '@/types/history';
import { Conversation, Message } from '@/types/chat';
import { format, isToday, isYesterday, isThisWeek, isThisMonth } from 'date-fns';
import { DatabaseService } from '@/lib/database/services/DatabaseService';
import { useLocaleStore } from '@/store/localeStore';

/**
 * 历史记录服务 - 重构版本
 * 使用新的DatabaseService替代旧的队列系统
 */
export class HistoryService {
  private static instance: HistoryService;
  
  public static getInstance(): HistoryService {
    if (!HistoryService.instance) {
      HistoryService.instance = new HistoryService();
    }
    return HistoryService.instance;
  }

  /**
   * 获取数据库服务实例
   */
  private getDatabaseService() {
    return DatabaseService.getInstance();
  }

  /**
   * 获取所有历史记录（使用Repository模式）
   */
  async getAllHistory(): Promise<HistoryItem[]> {
    try {
      const dbService = this.getDatabaseService();
      const conversationRepo = dbService.getConversationRepository();
      
      // 使用Repository获取对话列表
      const conversations = await conversationRepo.getAllConversations();
      
      // 转换为历史记录项
      const historyItems: HistoryItem[] = [];
      
      for (const conversation of conversations) {
        // 为每个对话获取消息统计信息
        const conversationWithMessages = await conversationRepo.getConversationWithMessages(conversation.id);
        const messages = conversationWithMessages?.messages || [];
        
        const historyItem = this.convertToHistoryItem({
          ...conversation,
          messageCount: messages.length,
          lastMessageTime: messages.length > 0
            ? Math.max(
                ...messages
                  .map(m => (m as any).createdAt ?? (m as any).created_at ?? 0)
              )
            : (conversation as any).updated_at,
          lastMessage: messages.length > 0 ? messages[messages.length - 1].content : '',
          firstUserMessage: messages.find(m => m.role === 'user')?.content || ''
        });
        
        historyItems.push(historyItem);
      }
      
      return historyItems;
    } catch (error) {
      console.error('获取历史记录失败:', error);
      return [];
    }
  }

  /**
   * 根据筛选条件获取历史记录
   */
  async getFilteredHistory(filter: HistoryFilter): Promise<HistoryItem[]> {
    try {
      const allHistory = await this.getAllHistory();
      
      return allHistory.filter(item => {
        // 日期筛选
        if (!this.matchesDateFilter(item, filter.dateRange)) {
          return false;
        }
        
        // 模型筛选
        if (filter.model && filter.model !== 'all' && item.model !== filter.model) {
          return false;
        }
        
        // 收藏筛选 - 确保正确的布尔值比较
        if (filter.isFavorite !== undefined) {
          const itemIsFavorite = Boolean(item.isFavorite);
          if (itemIsFavorite !== filter.isFavorite) {
            return false;
          }
        }
        
        // 标签筛选
        if (filter.tags && filter.tags.length > 0) {
          const hasMatchingTag = filter.tags.some(tag => 
            item.tags.some(itemTag => 
              itemTag.toLowerCase().includes(tag.toLowerCase())
            )
          );
          if (!hasMatchingTag) {
            return false;
          }
        }
        
        // 搜索查询 - 改进搜索逻辑
        if (filter.searchQuery && filter.searchQuery.trim()) {
          const query = filter.searchQuery.toLowerCase().trim();
          const searchableText = [
            item.title || '',
            item.summary || '',
            item.lastMessage || '',
            ...item.tags
          ].join(' ').toLowerCase();
          
          if (!searchableText.includes(query)) {
            return false;
          }
        }
        
        return true;
      });
    } catch (error) {
      console.error('筛选历史记录失败:', error);
      return [];
    }
  }

  /**
   * 按日期分组历史记录
   */
  async getGroupedHistory(filter: HistoryFilter = { dateRange: 'all' }): Promise<HistoryGroup[]> {
    try {
      const history = await this.getFilteredHistory(filter);
      const groups: Map<string, HistoryItem[]> = new Map();
      
      history.forEach(item => {
        const date = new Date(item.timestamp);
        let groupKey: string;
        let displayName: string;
        
        if (isToday(date)) {
          groupKey = 'today';
          displayName = '今天';
        } else if (isYesterday(date)) {
          groupKey = 'yesterday';
          displayName = '昨天';
        } else if (isThisWeek(date)) {
          groupKey = 'thisWeek';
          displayName = '本周';
        } else if (isThisMonth(date)) {
          groupKey = 'thisMonth';
          displayName = '本月';
        } else {
          groupKey = format(date, 'yyyy-MM');
          displayName = format(date, 'yyyy年MM月');
        }
        
        if (!groups.has(groupKey)) {
          groups.set(groupKey, []);
        }
        groups.get(groupKey)!.push(item);
      });
      
      // 转换为数组并排序
      const result: HistoryGroup[] = [];
      const sortOrder = ['today', 'yesterday', 'thisWeek', 'thisMonth'];
      
      // 先添加预定义的分组
      sortOrder.forEach(key => {
        if (groups.has(key)) {
          const items = groups.get(key)!;
          result.push({
            date: key,
            displayName: this.getDisplayName(key),
            items: items.sort((a, b) => b.timestamp - a.timestamp)
          });
          groups.delete(key);
        }
      });
      
      // 添加其他月份分组（按时间倒序）
      const remainingGroups = Array.from(groups.entries())
        .sort(([a], [b]) => b.localeCompare(a));
      
      remainingGroups.forEach(([key, items]) => {
        result.push({
          date: key,
          displayName: this.getDisplayName(key),
          items: items.sort((a, b) => b.timestamp - a.timestamp)
        });
      });
      
      return result;
    } catch (error) {
      console.error('分组历史记录失败:', error);
      return [];
    }
  }

  /**
   * 获取历史统计信息（使用Repository统计方法）
   */
  async getHistoryStats(): Promise<HistoryStats> {
    try {
      const dbService = this.getDatabaseService();
      const conversationRepo = dbService.getConversationRepository();
      
      // 使用Repository获取统计信息
      const repoStats = await conversationRepo.getStatistics();
      const history = await this.getAllHistory();
      
      const stats: HistoryStats = {
        totalConversations: repoStats.totalConversations,
        totalMessages: repoStats.totalMessages,
        favoriteCount: repoStats.favoriteConversations,
        modelUsage: {},
        tagsUsage: {}
      };
      
      // 统计模型使用情况
      history.forEach(item => {
        // Count missing models separately from real names, even ones matching a translated label.
        stats.modelUsage[item.model] = (stats.modelUsage[item.model] || 0) + 1;
      });
      
      // 统计标签使用情况
      history.forEach(item => {
        item.tags.forEach(tag => {
          stats.tagsUsage[tag] = (stats.tagsUsage[tag] || 0) + 1;
        });
      });
      
      return stats;
    } catch (error) {
      console.error('获取历史统计失败:', error);
      return {
        totalConversations: 0,
        totalMessages: 0,
        favoriteCount: 0,
        modelUsage: {},
        tagsUsage: {}
      };
    }
  }

  /**
   * 切换对话收藏状态
   */
  async toggleFavorite(conversationId: string): Promise<boolean> {
    try {
      const dbService = this.getDatabaseService();
      const conversationRepo = dbService.getConversationRepository();

      // 获取当前状态
      const conversation = await conversationRepo.findById(conversationId);
      if (!conversation) {
        console.error('对话不存在:', conversationId);
        return false;
      }

      // 切换收藏状态
      const currentFavorite = (conversation as any).is_favorite ?? (conversation as any).isFavorite;
      await conversationRepo.update(conversationId, {
        is_favorite: !currentFavorite
      } as any);

      return true;
    } catch (error) {
      console.error('切换收藏状态失败:', error);
      return false;
    }
  }

  /**
   * 删除对话
   */
  async deleteConversation(conversationId: string): Promise<boolean> {
    try {
      // What a conversation started (runs, approvals, background processes)
      // must not outlive it: stop it all before the delete commits, and clear
      // the conversation-scoped memory remnants after the commit succeeds.
      // Same contract as the chatStore delete route (conversationTeardown).
      const { cancelConversationWork, clearConversationInMemoryState } = await import('@/lib/chat/conversationTeardown');
      await cancelConversationWork([conversationId]);

      const dbService = this.getDatabaseService();
      const conversationRepo = dbService.getConversationRepository();

      // 使用Repository的删除方法，它会自动处理相关消息的删除
      await conversationRepo.delete(conversationId);

      await clearConversationInMemoryState([conversationId]);

      return true;
    } catch (error) {
      console.error('删除对话失败:', error);
      return false;
    }
  }

  /** Full, tool-aware archive for the phone export dialog. JSON remains locale-neutral. */
  async exportConversationArchive(conversationId: string): Promise<Record<string, unknown> | null> {
    try {
      const dbService = this.getDatabaseService();
      const conversation = await dbService.getConversationRepository().findById(conversationId);
      if (!conversation) return null;
      const messages = await dbService.getMessageRepository().getMessagesByConversation(conversationId);
      const db = dbService.getDbManager();
      const archiveRows = async (sql: string, params: unknown[], jsonFields: string[]) =>
        parseArchiveRows(await db.select<Record<string, unknown>>(sql, params), jsonFields);
      const [agentRuns, agentRunEvents, agentApprovals, agentRunCheckpoints, sessionParameters, selectedModel] = await Promise.all([
        archiveRows('SELECT * FROM agent_runs WHERE conversation_id = ? ORDER BY started_at ASC', [conversationId], ['metadata']),
        archiveRows('SELECT * FROM agent_run_events WHERE conversation_id = ? ORDER BY created_at ASC, seq ASC', [conversationId], ['payload']),
        archiveRows('SELECT * FROM agent_approvals WHERE conversation_id = ? ORDER BY created_at ASC', [conversationId], ['normalized_args']),
        archiveRows('SELECT c.* FROM agent_run_checkpoints c JOIN agent_runs r ON r.id = c.run_id WHERE r.conversation_id = ? ORDER BY c.run_id ASC, c.seq ASC', [conversationId], ['payload']),
        (async () => {
          try { const { specializedStorage } = await import('@/lib/storage'); return await specializedStorage.models.getSessionParameters(conversationId); } catch { return null; }
        })(),
        (async () => {
          try { const { specializedStorage } = await import('@/lib/storage'); return await specializedStorage.models.getConversationSelectedModel(conversationId); } catch { return null; }
        })(),
      ]);
      return {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        conversation,
        messages,
        sessionParameters,
        selectedModel,
        agentRuns,
        agentRunEvents,
        agentApprovals,
        agentRunCheckpoints,
      };
    } catch (error) {
      console.error('导出完整会话失败:', error);
      return null;
    }
  }

  /** 导出对话 */
  async exportConversation(conversationId: string, format: 'json' | 'markdown' | 'txt' = 'json'): Promise<string | null> {
    try {
      const dbService = this.getDatabaseService();
      const conversationRepo = dbService.getConversationRepository();
      const messageRepo = dbService.getMessageRepository();

      // 获取对话信息
      const conversation = await conversationRepo.findById(conversationId);
      if (!conversation) {
        throw new Error('对话不存在');
      }

      // 获取消息
      const messages = await messageRepo.getMessagesByConversation(conversationId);

      switch (format) {
        case 'json':
          return JSON.stringify({ conversation, messages }, null, 2);
        case 'markdown':
          return this.exportToMarkdown(conversation, messages);
        case 'txt':
          return this.exportToText(conversation, messages);
        default:
          return JSON.stringify({ conversation, messages }, null, 2);
      }
    } catch (error) {
      console.error('导出对话失败:', error);
      return null;
    }
  }

  /**
   * 批量删除对话
   */
  async batchDeleteConversations(conversationIds: string[]): Promise<boolean> {
    try {
      const { cancelConversationWork, clearConversationInMemoryState } = await import('@/lib/chat/conversationTeardown');
      await cancelConversationWork(conversationIds);

      const dbService = this.getDatabaseService();
      const conversationRepo = dbService.getConversationRepository();

      // Each delete stands or falls on its own: only the conversations that
      // actually deleted get cleaned; the failed ones stay as they are.
      const results = await Promise.allSettled(
        conversationIds.map(id => conversationRepo.delete(id))
      );
      const deletedIds = conversationIds.filter((_, index) => results[index].status === 'fulfilled');
      if (deletedIds.length > 0) {
        await clearConversationInMemoryState(deletedIds);
      }

      return results.every((result) => result.status === 'fulfilled');
    } catch (error) {
      console.error('批量删除对话失败:', error);
      return false;
    }
  }

  // 私有方法

    private convertToHistoryItem(conv: any): HistoryItem {
    const summary = this.generateSummary(conv.firstUserMessage || conv.lastMessage || '');
    const tags = this.extractTags(conv.title, summary);
    
    return {
      id: conv.id,
      conversationId: conv.id,
      title: conv.title || '',
      summary,
      model: conv.modelId || conv.model_id || '',
      tags,
      timestamp: conv.updatedAt || conv.updated_at || conv.createdAt || conv.created_at,
      fullTimestamp: format(new Date(conv.updatedAt || conv.updated_at || conv.createdAt || conv.created_at), 'yyyy-MM-dd HH:mm:ss'),
      isFavorite: this.convertToBoolean(conv.isFavorite || conv.is_favorite),
      messageCount: conv.messageCount || 0,
      lastMessage: conv.lastMessage || '',
      createdAt: conv.createdAt || conv.created_at,
      updatedAt: conv.updatedAt || conv.updated_at
    };
  }

  private generateSummary(content: string): string {
    if (!content) return '';
    
    // 移除多余的空白字符
    const cleaned = content.replace(/\s+/g, ' ').trim();
    
    // 截取前150个字符作为摘要
    if (cleaned.length <= 150) {
      return cleaned;
    }
    
    return cleaned.substring(0, 150) + '...';
  }

  private extractTags(title: string, summary: string): string[] {
    const tags: string[] = [];
    const text = `${title} ${summary}`.toLowerCase();
    
    // 简单的关键词提取
    const keywords = [
      '编程', '代码', '开发', 'code', 'programming',
      '设计', 'design', 'ui', 'ux',
      '数据', 'data', '分析', 'analysis',
      '学习', 'learning', '教程', 'tutorial',
      '问题', 'problem', '解决', 'solution',
      '帮助', 'help', '支持', 'support'
    ];
    
    keywords.forEach(keyword => {
      if (text.includes(keyword) && !tags.includes(keyword)) {
        tags.push(keyword);
      }
    });
    
    return tags.slice(0, 5); // 最多5个标签
  }

  /**
   * 将数据库值正确转换为布尔值
   */
  private convertToBoolean(value: any): boolean {
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      // 字符串 "true" 返回 true，其他字符串返回 false
      return value.toLowerCase() === 'true';
    }
    if (typeof value === 'number') {
      // 数字 1 返回 true，其他数字返回 false
      return value === 1;
    }
    // 其他类型（null, undefined 等）返回 false
    return false;
  }

  private matchesDateFilter(item: HistoryItem, dateRange: string): boolean {
    const itemDate = new Date(item.timestamp);
    const now = new Date();
    
    switch (dateRange) {
      case 'today':
        return isToday(itemDate);
      case 'yesterday':
        return isYesterday(itemDate);
      case 'week':
        return isThisWeek(itemDate);
      case 'month':
        return isThisMonth(itemDate);
      case 'all':
      default:
        return true;
    }
  }

  private getDisplayName(key: string): string {
    const displayNames: Record<string, string> = {
      'today': '今天',
      'yesterday': '昨天',
      'thisWeek': '本周',
      'thisMonth': '本月'
    };
    
    if (displayNames[key]) {
      return displayNames[key];
    }
    
    // 对于年月格式，解析并格式化
    if (key.match(/^\d{4}-\d{2}$/)) {
      const [year, month] = key.split('-');
      return `${year}年${month}月`;
    }
    
    return key;
  }

  private exportToMarkdown(conversation: any, messages: any[]): string {
    // Labels resolve per export, so a language switch re-renders the same conversation.
    const { t } = useLocaleStore.getState();
    const title = conversation.title || t('history.untitled');
    const date = format(new Date(conversation.createdAt || conversation.created_at), 'yyyy-MM-dd HH:mm:ss');
    
    let markdown = `# ${title}\n\n`;
    markdown += `**${t('history.export.createdAt')}**: ${date}\n\n`;
    markdown += `**${t('history.export.model')}**: ${conversation.modelId || conversation.model_id || t('history.export.unknownModel')}\n\n`;
    markdown += `---\n\n`;
    
    messages.forEach((message, index) => {
      const role = (message).role === 'user' ? `👤 ${t('history.export.roleUser')}` : `🤖 ${t('history.export.roleAssistant')}`;
      const timestamp = format(new Date(message.createdAt || (message).created_at), 'HH:mm:ss');
      
      markdown += `## ${role} (${timestamp})\n\n`;
      markdown += `${message.content}\n\n`;
      if (message.images && message.images.length) {
        message.images.forEach((img: string) => {
          markdown += `![image](${img})\n\n`;
        });
      }
      
      if (index < messages.length - 1) {
        markdown += `---\n\n`;
      }
    });
    
    return markdown;
  }

  private exportToText(conversation: any, messages: any[]): string {
    // Labels resolve per export, so a language switch re-renders the same conversation.
    const { t } = useLocaleStore.getState();
    const title = conversation.title || t('history.untitled');
    const date = format(new Date(conversation.createdAt || conversation.created_at), 'yyyy-MM-dd HH:mm:ss');
    
    let text = `${title}\n`;
    text += `${t('history.export.createdAt')}: ${date}\n`;
    text += `${t('history.export.model')}: ${conversation.modelId || conversation.model_id || t('history.export.unknownModel')}\n`;
    text += `${'='.repeat(50)}\n\n`;
    
    messages.forEach((message, index) => {
      const role = (message).role === 'user' ? t('history.export.roleUser') : t('history.export.roleAssistant');
      const timestamp = format(new Date(message.createdAt || (message).created_at), 'HH:mm:ss');
      
      text += `[${timestamp}] ${role}:\n`;
      text += `${message.content}\n\n`;
      
      if (index < messages.length - 1) {
        text += `${'-'.repeat(30)}\n\n`;
      }
    });
    
    return text;
  }
}

export function parseArchiveRows(
  rows: Record<string, unknown>[],
  jsonFields: string[],
): Record<string, unknown>[] {
  return rows.map((row) => {
    const next = { ...row };
    for (const field of jsonFields) {
      if (typeof next[field] === 'string') {
        try { next[field] = JSON.parse(next[field] as string); } catch { /* keep the raw diagnostic */ }
      }
    }
    return next;
  });
}

// 导出单例实例
export const historyService = HistoryService.getInstance(); 
