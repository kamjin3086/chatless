import { create } from 'zustand';
import { persist } from "zustand/middleware";
import { immer } from 'zustand/middleware/immer';
import { Message, Conversation } from "@/types/chat";
import { v4 as uuidv4 } from 'uuid';
import { DatabaseService } from '@/lib/database/services/DatabaseService';
import { startupMonitor } from '@/lib/utils/startupPerformanceMonitor';
import { AgentRunEventStore } from '@/lib/mcp/agentLoop/AgentRunEventStore';
import { planEmptyConversationReuse } from '@/lib/chat/emptyConversationReuse';
import { workspacePath } from '@/lib/chat/conversationGroups';
import { hasLegacyNewConversationTime, NEW_CONVERSATION_TITLE } from '@/lib/chat/TitleGenerator';
import { initModel, reduce } from '@/lib/chat/messageFsm';

const getDatabaseService = () => {
  const service = DatabaseService.getInstance();
  try {
    service.getDbManager();
    return service;
  } catch {
    throw new Error('数据库服务未初始化，请等待应用启动完成');
  }
};

/**
 * 解析会话工作目录并写入内存缓存。
 *
 * 目录身份由 Rust 持有，失败时必须留下可见痕迹：只写日志会让用户在一个没有
 * @WorkDir 的会话里继续工作，直到工具调用报"没有授权目录"才发现。
 */
async function resolveConversationWorkspace(conversationId: string, title?: string): Promise<void> {
  const cid = String(conversationId || '').trim();
  if (!cid) return;
  // Android has no `workspace_*` commands and no @WorkDir: asking for one only produced a
  // failed command and a red toast on every new conversation. Desktop keeps both.
  const { isAndroidTauri } = await import('@/lib/utils/runtimePlatform');
  if (isAndroidTauri()) return;
  const { useConversationAttachmentStore } = await import('@/store/conversationAttachmentStore');
  const attachments = useConversationAttachmentStore.getState();
  try {
    const { ensureConversationWorkspace } = await import('@/lib/agentWorkspace/workspaceService');
    // 只登记位置，不在磁盘上建目录：目录在这个会话第一次真正用到文件时才出现。
    const workspace = await ensureConversationWorkspace({ conversationId: cid, title, materialize: false });
    attachments.setWorkingDir(cid, workspace.root, workspace.exists);
    attachments.clearWorkspaceError(cid);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    attachments.setWorkspaceError(cid, message);
    try {
      const { toast } = await import('@/components/ui/sonner');
      const { useLocaleStore } = await import('@/store/localeStore');
      toast.error(useLocaleStore.getState().t('chatUi.workspacePrepareFailed'), { description: message });
    } catch {
      // 提示失败不影响会话本身
    }
  }
}

/**
 * 数据库里确实一条消息都没有的会话 ID。
 *
 * 不能看 store 里的 `messages`：它是懒加载的，重启后每个会话都挂着空数组。
 * 只有数据库能回答"这个会话是不是空的"。
 */
async function listConversationIdsWithoutMessages(conversationIds: string[]): Promise<Set<string>> {
  if (conversationIds.length === 0) return new Set<string>();
  const dbService = getDatabaseService();
  const rows = await dbService
    .getDbManager()
    .select<{ conversation_id: string }>('SELECT conversation_id FROM messages GROUP BY conversation_id');
  const withMessages = new Set((rows || []).map((row) => String(row.conversation_id)));
  return new Set(conversationIds.filter((id: string) => !withMessages.has(id)));
}

interface ChatState {
  conversations: Conversation[];
  currentConversationId: string | null;
  pendingWorkspace: { path: string } | null;
  isLoadingConversations: boolean;
  hasLoadedConversations: boolean;
  isGenerating: boolean;
  /**
   * Agent 运行态（用于 Stop 按钮稳定显示）
   * key = assistantMessageId
   */
  agentRuns?: Record<
    string,
    {
      running: boolean;
      updatedAt: number;
      conversationId?: string;
    }
  >;
  lastUsedModelPerChat: Record<string, string>;
  sessionLastSelectedModel: string | null;
  /** 已加载消息的会话标记，避免重复加载 */
  _messagesLoaded: Record<string, boolean>;
  /** 按会话缓存的输入草稿，用于失败后回填 */
  inputDrafts?: Record<string, string>;
  /** 流开始信号（计数器+会话ID），用于触发输入清空 */
  streamStartCounter?: number;
  lastStreamConvId?: string | null;
}

interface ChatActions {
  loadConversations: () => Promise<void>;
  /** 确保指定会话的消息已加载（惰性加载） */
  ensureMessagesLoaded: (conversationId: string) => Promise<void>;
  createConversation: (title: string, modelId: string, providerName?: string, directory?: string | null, draft?: import('@/types/model-params').ModelParameterPatch) => Promise<string>;
  deleteConversation: (conversationId: string) => Promise<void>;
  setCurrentConversation: (conversationId: string) => void;
  selectWorkspaceForNewConversation: (directory: string) => void;
  addMessage: (message: Message) => Promise<Message | null>;
  /** 在指定消息之后插入一条新消息（用于重试版本插入） */
  insertMessageAfter: (afterMessageId: string, message: Message) => Promise<Message | null>;
  updateMessage: (messageId: string, updates: Partial<Message>) => Promise<void>;
  /**
   * 仅更新内存中的消息内容，不触发 DB IO
   */
  updateMessageContentInMemory: (messageId: string, content: string) => void;
  updateLastMessage: (content: string) => void;
  clearCurrentConversation: () => void;
  updateConversationTitle: (conversationId: string, title: string) => void;
  finalizeStreamedMessage: (messageId: string, finalStatus: string, finalContent: string, model?: string) => Promise<void>;
  updateConversation: (id: string, updates: Partial<Conversation>) => Promise<void>;
  renameConversation: (conversationId: string, newTitle: string) => Promise<void>;
  clearAllConversations: () => Promise<void>;
  setLastUsedModelForChat: (chatId: string, modelIdentifier: string) => void;
  setSessionLastSelectedModel: (modelIdentifier: string) => void;
  toggleStarConversation: (conversationId: string) => Promise<void>;
  duplicateConversation: (conversationId: string) => Promise<void>;
  deleteMessage: (messageId: string) => Promise<void>;
  // 段驱动富文本：高频内存更新（不落库）
  appendTextToMessageSegments: (messageId: string, textChunk: string) => void;
  // 段集合覆盖（会在外层按需持久化）
  setMessageSegmentsInMemory: (messageId: string, segments: any[]) => void;
  // 统一派发：使用 reducer 更新消息（带批处理）
  dispatchMessageAction: (messageId: string, action: any) => void;
  // 失败回填相关
  setInputDraft: (conversationId: string, value: string) => void;
  clearInputDraft: (conversationId: string) => void;
  // 通知前端：流已开始（用于在 UI 清空输入框等）
  notifyStreamStart: (conversationId: string) => void;
  /** AgentLoop：设置某条 assistant 消息的运行态（仅内存） */
  setAgentRunState: (params: { assistantMessageId: string; running: boolean; conversationId?: string }) => void;
}

// 添加安全的images字段解析函数
const parseImagesField = (imagesData: any): string[] | undefined => {
  if (!imagesData) return undefined;
  
  // 如果已经是数组，直接返回
  if (Array.isArray(imagesData)) return imagesData;
  
  // 如果是字符串，需要判断格式
  if (typeof imagesData === 'string') {
    // 如果是data URL格式（以'data:'开头），直接返回数组
    if (imagesData.startsWith('data:')) {
      return [imagesData];
    }
    
    // 如果是JSON格式的字符串，尝试解析
    if (imagesData.startsWith('[') || imagesData.startsWith('{')) {
      try {
        const parsed = JSON.parse(imagesData);
        return Array.isArray(parsed) ? parsed : [parsed];
      } catch (error) {
        console.warn('[STORE] 解析images JSON失败:', error);
        return undefined;
      }
    }
    
    // 其他情况，当作单个图片处理
    return [imagesData];
  }
  
  return undefined;
};

async function matchesNewChatSession(id: string, params: import('@/types/model-params').ModelParameterPatch) {
  const { ModelParametersService } = await import('@/lib/model-parameters');
  const saved = (await ModelParametersService.getSessionParameters(id)) ?? {};
  const keys = new Set([...Object.keys(saved), ...Object.keys(params)]);
  return [...keys].every((key) => JSON.stringify(saved[key as keyof typeof saved]) === JSON.stringify(params[key as keyof typeof params]));
}

export const useChatStore = create<ChatState & ChatActions>()(
  persist(
    immer((set, get) => ({
      conversations: [],
      currentConversationId: null,
      pendingWorkspace: null,
      isLoadingConversations: false,
      hasLoadedConversations: false,
      isGenerating: false,
      agentRuns: {},
      lastUsedModelPerChat: {},
      sessionLastSelectedModel: null,
      _messagesLoaded: {},
      inputDrafts: {},
      streamStartCounter: 0,
      lastStreamConvId: null,

      loadConversations: async () => {
        console.log(`🔄 [LOAD-CONVERSATIONS] 开始加载对话列表`);
        set({ isLoadingConversations: true });

        try {
          startupMonitor.startPhase('对话列表加载');
          
          const dbService = getDatabaseService();
          
          // 检查数据库服务是否已初始化
          if (!dbService.isInitialized()) {
            console.warn('⚠️ [LOAD-CONVERSATIONS] 数据库服务未初始化，等待初始化完成...');
            // 等待一段时间后重试
            await new Promise(resolve => setTimeout(resolve, 100));
            
            // 再次检查
            if (!dbService.isInitialized()) {
              throw new Error('数据库服务初始化超时');
            }
          }
          
          const conversationRepo = dbService.getConversationRepository();

          startupMonitor.startPhase('获取对话列表');
          const conversations = await conversationRepo.findAll(
            undefined,
            [{ field: 'updated_at', direction: 'DESC' }]
          );
          startupMonitor.endPhase('获取对话列表');

          console.log(`🔄 [LOAD-CONVERSATIONS] 从数据库加载了 ${conversations.length} 个对话`);

          startupMonitor.startPhase('数据处理');

          const loadedConversations: Conversation[] = conversations.map((conv) => {
            const convAny = conv as any;
            const conversationData: Conversation = {
              id: convAny.id,
              title: convAny.title,
              created_at: convAny.created_at || convAny.created_at,
              updated_at: convAny.updated_at || convAny.updated_at,
              model_id: convAny.model_id || convAny.model_id || 'default',
              model_provider: convAny.model_provider || null,
              model_full_id: convAny.model_full_id || (convAny.model_provider ? `${convAny.model_provider}/${convAny.model_id}` : convAny.model_id),
              is_favorite: convAny.is_favorite === true || convAny.is_favorite === 1,
              messages: [], // 首次不加载消息，按需加载
            };
            return conversationData;
          });
          startupMonitor.endPhase('数据处理');

          console.debug(`🔄 [STORE] Loaded ${loadedConversations.length} conversations.`);

          // 清理上次异常退出遗留的 running AgentRun，避免幽灵 loading
          try {
            await AgentRunEventStore.markAllStaleRunsCancelled();
          } catch (e) {
            console.warn('[LOAD-CONVERSATIONS] 清理遗留 AgentRun 失败:', e);
          }

          set({ 
            conversations: loadedConversations,
            isLoadingConversations: false,
            hasLoadedConversations: true,
            agentRuns: {},
          });

          if (!get().currentConversationId && loadedConversations.length > 0) {
            console.log(`🔄 [LOAD-CONVERSATIONS] 设置当前会话: ${loadedConversations[0].id}`);
            const restored = loadedConversations[0];
            set({ currentConversationId: restored.id });
            // The restored conversation is selected directly here, so its @WorkDir
            // has to be resolved explicitly - otherwise the first message after a
            // restart runs without a working directory.
            await resolveConversationWorkspace(restored.id, restored.title);
          }

          console.log(`[LOAD-CONVERSATIONS] 会话加载完成，总计: ${loadedConversations.length} 个`);
          startupMonitor.endPhase('对话列表加载');
        } catch (error) {
          startupMonitor.endPhase('对话列表加载');
          startupMonitor.endPhase('获取对话列表');
          startupMonitor.endPhase('数据处理');
          
          console.error('❌ [LOAD-CONVERSATIONS] 加载对话失败:', error);
          set({ isLoadingConversations: false });
        }
      },

      ensureMessagesLoaded: async (conversationId: string) => {
        if (!conversationId) return;
        const loaded = get()._messagesLoaded[conversationId];
        const conv = get().conversations.find(c => c.id === conversationId);
        if (loaded && conv && Array.isArray(conv.messages) && conv.messages.length > 0) return;

        try {
          const dbService = getDatabaseService();
          const messageRepo = dbService.getMessageRepository();
          const messages = await messageRepo.getMessagesByConversation(conversationId);

          const parseToolCardsFromContent = (content: string, messageId: string) => {
            const segs: any[] = [];
            if (!content) return segs;
            try {
              const lines = String(content).split('\n');
              for (const line of lines) {
                const t = line.trim();
                if (!t) continue;
                if (!t.includes('"__tool_call_card__"')) continue;
                try {
                  const obj = JSON.parse(t);
                  const payload = obj?.__tool_call_card__ || {};
                  if (payload && payload.server && payload.tool) {
                    segs.push({
                      kind: 'toolCard',
                      id: payload.id || crypto.randomUUID(),
                      server: payload.server,
                      tool: payload.tool,
                      args: payload.args || {},
                      status: (payload.status === 'error' || payload.status === 'success') ? payload.status : 'running',
                      resultPreview: payload.resultPreview,
                      errorMessage: payload.errorMessage,
                      schemaHint: payload.schemaHint,
                      messageId,
                    });
                  }
                } catch { /* ignore single line */ }
              }
            } catch { /* noop */ }
            return segs;
          };

          const cancelledAssistantIds = await AgentRunEventStore.getCancelledAssistantMessageIds(conversationId);

          const processed: Message[] = messages.map((msg: any) => {
            let doc_ref = undefined;
            if (msg.document_reference) {
              if (typeof msg.document_reference === 'object' && !Array.isArray(msg.document_reference)) {
                doc_ref = msg.document_reference;
              } else if (typeof msg.document_reference === 'string') {
                try { doc_ref = JSON.parse(msg.document_reference); } catch { /* noop */ }
              }
            }
            let kb_ref = undefined;
            if (msg.knowledge_base_reference) {
              if (typeof msg.knowledge_base_reference === 'object' && !Array.isArray(msg.knowledge_base_reference)) {
                kb_ref = msg.knowledge_base_reference;
              } else if (typeof msg.knowledge_base_reference === 'string') {
                try { kb_ref = JSON.parse(msg.knowledge_base_reference); } catch { /* noop */ }
              }
            }
            let citations_parsed = undefined;
            if (msg.citations) {
              if (typeof msg.citations === 'object' && Array.isArray(msg.citations)) {
                citations_parsed = msg.citations;
              } else if (typeof msg.citations === 'string') {
                try { citations_parsed = JSON.parse(msg.citations); } catch { /* noop */ }
              }
            }
            const base: Message = {
              id: msg.id,
              conversation_id: msg.conversation_id,
              role: msg.role,
              content: msg.content,
              created_at: msg.created_at,
              updated_at: msg.updated_at,
              status: msg.status,
              model: msg.model || undefined,
              document_reference: doc_ref,
              knowledge_base_reference: kb_ref,
              citations: citations_parsed,
              context_data: msg.context_data || undefined,
              thinking_start_time: msg.thinking_start_time,
              thinking_duration: msg.thinking_duration,
              images: parseImagesField(msg.images),
            };
            
            // 添加版本字段（如果存在）
            if (msg.version_group_id !== undefined && msg.version_group_id !== null) {
              (base as any).version_group_id = msg.version_group_id;
            }
            if (msg.version_index !== undefined && msg.version_index !== null) {
              (base as any).version_index = msg.version_index;
            }
            try {
              const segsFromDb = Array.isArray(msg.segments) ? (msg.segments as any[]) : [];
              const segs = segsFromDb.length > 0 ? segsFromDb : parseToolCardsFromContent(base.content || '', base.id);
              if (Array.isArray(segs) && segs.length > 0) {
                (base as any).segments = segs;
                (base as any).segments_vm = { items: segs.map((s:any)=>({ ...s })), flags: { isThinking: false, isComplete: true, hasToolCalls: true } };
              }
            } catch { /* noop */ }
            // 若 AgentRun 已 cancelled 但消息仍为 loading，修正状态
            if (
              base.role === 'assistant' &&
              base.status === 'loading' &&
              cancelledAssistantIds.has(base.id)
            ) {
              base.status = 'aborted' as any;
            }
            return base;
          });

          // Citation rows are snapshots, so they remain renderable after the
          // source document changes or is removed. Re-check the current
          // hashes when a conversation is restored and mark only affected
          // citations as stale; the saved quote/locator is left untouched.
          try {
            const citationDocIds = Array.from(new Set(
              processed.flatMap((message) => (message.citations || [])
                .map((citation: any) => String(citation?.documentId || '').trim())
                .filter(Boolean)),
            ));
            if (citationDocIds.length) {
              const placeholders = citationDocIds.map(() => '?').join(',');
              const rows = await dbService.getDbManager().select<{ id: string; file_hash?: string }>(
                `SELECT id, file_hash FROM documents WHERE id IN (${placeholders})`,
                citationDocIds,
              );
              const currentHashes = new Map((rows || []).map((row) => [String(row.id), String(row.file_hash || '')]));
              for (const message of processed) {
                if (!message.citations?.length) continue;
                for (const citation of message.citations as any[]) {
                  const snapshotHash = String(citation?.documentHash || '').trim();
                  if (!snapshotHash) continue;
                  const currentHash = currentHashes.get(String(citation.documentId));
                  citation.stale = !currentHash || currentHash !== snapshotHash;
                }
              }
            }
          } catch (citationError) {
            console.warn('[STORE] citation freshness check failed:', citationError);
          }

          // 持久化修正后的 cancelled 状态
          const messageRepoForFix = dbService.getMessageRepository();
          for (const msg of processed) {
            if (msg.role === 'assistant' && msg.status === 'aborted' && cancelledAssistantIds.has(msg.id)) {
              try {
                await messageRepoForFix.updateMessage(msg.id, { status: 'aborted' });
              } catch {
                // best-effort
              }
            }
          }

          set(state => {
            const target = state.conversations.find(c => c.id === conversationId);
            if (target) {
              (target as any).messages = processed;
              state._messagesLoaded[conversationId] = true;
              // ❌ 不要更新 updated_at！这会导致悬浮时时间变化
              // target.updated_at = Date.now();
            }
          });
        } catch (e) {
          console.error('[STORE] ensureMessagesLoaded 失败:', e);
        }
      },

      createConversation: async (title, requestedModel, requestedProvider, directory, draft) => {
        const { useConversationAttachmentStore } = await import('@/store/conversationAttachmentStore');
        const attachments = useConversationAttachmentStore.getState();
        const { currentConversationId: previousId, pendingWorkspace } = get();
        const inheritedPath = previousId ? attachments.getMountedDir(previousId) : undefined;
        const requestedPath = workspacePath(directory === undefined ? pendingWorkspace?.path ?? inheritedPath : directory);
        const archived = requestedPath !== null && attachments.archivedWorkspaces[requestedPath];
        if (archived && (directory !== undefined || pendingWorkspace)) {
          throw new Error('Restore the workspace before creating a conversation in it');
        }
        // Global creation falls back to Default rather than creating a hidden chat.
        const target = archived ? null : requestedPath;
        const { newChatDefaults } = await import('@/lib/chat/conversationDefaults');
        const { modelId, providerName, params } = await newChatDefaults(requestedModel, requestedProvider, draft);
        // Reuse empty chats only within the requested workspace.
        const conversationIds = get().conversations.filter((chat) => !attachments.archivedConversations[chat.id] && workspacePath(attachments.getMountedDir(chat.id)) === target).map((chat) => chat.id);
        try {
          const plan = planEmptyConversationReuse({
            conversationIds,
            withoutMessages: await listConversationIdsWithoutMessages(conversationIds),
            drafts: get().inputDrafts,
          });
          const candidate = plan.reuse && get().conversations.find(c => c.id === plan.reuse);
          // Never overwrite an empty chat's own choices just to recycle its id.
          const matchesModel = candidate && (!providerName ||
            (candidate.model_id === modelId && candidate.model_provider === providerName));
          if (plan.reuse && matchesModel && await matchesNewChatSession(plan.reuse, params)) {
            // Reuse does not implicitly delete other conversations.
            set({ currentConversationId: plan.reuse });
            if (get().pendingWorkspace === pendingWorkspace) set({ pendingWorkspace: null });
            // 复用已有会话时也要保证它的 @WorkDir 已解析（重启后内存里没有缓存）。
            const reused = get().conversations.find((c: Conversation) => c.id === plan.reuse);
            const legacyTitle = reused && title === NEW_CONVERSATION_TITLE && hasLegacyNewConversationTime(reused.title);
            if (legacyTitle) await get().renameConversation(plan.reuse, NEW_CONVERSATION_TITLE);
            await resolveConversationWorkspace(plan.reuse, legacyTitle ? NEW_CONVERSATION_TITLE : reused?.title);
            return plan.reuse;
          }
        } catch (error) {
          console.warn('[CREATE-CONVERSATION] 检查空白会话失败，按新建处理:', error);
        }

        const now = Date.now();
        const newConversation: Conversation = {
          id: uuidv4(),
          title,
          created_at: now,
          updated_at: now,
          messages: [],
          model_id: modelId || 'default',
          model_provider: providerName,
          model_full_id: providerName ? `${providerName}/${modelId}` : modelId,
          is_favorite: false,
        };

        // Publish only after the first render can read the same session as the first send.
        if (Object.keys(params).length) {
          const { ModelParametersService } = await import('@/lib/model-parameters');
          await ModelParametersService.setSessionParameters(newConversation.id, params);
        }
        if (target) attachments.setMountedDir(newConversation.id, target);
        set((state) => {
          state.conversations.unshift(newConversation);
          state.currentConversationId = newConversation.id;
        });

        try {
          const dbService = getDatabaseService();
          const conversationRepo = dbService.getConversationRepository();

          await conversationRepo.create({
            id: newConversation.id,
            title,
            created_at: now,
            updated_at: now,
            model_id: modelId || 'default',
            model_provider: providerName || null,
            model_full_id: providerName ? `${providerName}/${modelId}` : modelId,
            is_favorite: 0,
          } as any);

          console.log(`[CREATE-CONVERSATION] 成功创建对话: ${newConversation.id}`);
        } catch (error) {
          console.error("❌ [CREATE-CONVERSATION] 保存新对话失败:", error);
          set((state) => {
            state.conversations = state.conversations.filter(c => c.id !== newConversation.id);
            if (state.currentConversationId === newConversation.id) state.currentConversationId = previousId;
          });
          if (target) attachments.clearMountedDir(newConversation.id);
          throw error;
        }

        // 解析会话工作目录并注入 @WorkDir（文档/Chatless/<标题>-<摘要>）
        await resolveConversationWorkspace(newConversation.id, newConversation.title);
        if (get().pendingWorkspace === pendingWorkspace) set({ pendingWorkspace: null });

        return newConversation.id;
      },

      selectWorkspaceForNewConversation: (directory) => {
        const path = workspacePath(directory);
        if (path) set({ pendingWorkspace: { path } });
      },

      setCurrentConversation: (id) => {
        set({ currentConversationId: id, pendingWorkspace: null });
        // 切换会话时解析 @WorkDir（映射由 Rust 持有，这里只刷新内存缓存）
        void (async () => {
          const cid = String(id || '').trim();
          if (!cid) return;
          const { useConversationAttachmentStore } = await import('@/store/conversationAttachmentStore');
          if (useConversationAttachmentStore.getState().getSessionDir(cid)) return;
          const title = get().conversations.find((c) => c.id === cid)?.title;
          await resolveConversationWorkspace(cid, title);
        })();
      },

      addMessage: async (messageData) => {
        const conversation_id = messageData.conversation_id;
        if (!conversation_id) {
          console.error("❌ [STORE] Add message failed: conversation_id is missing.");
          return null;
        }
        
        console.log(`[STORE] Adding message to conversation ${conversation_id.substring(0, 8)}...`);

        const now = Date.now();
        const newMessage: Message = {
          ...messageData,
          created_at: messageData.created_at || now,
          updated_at: messageData.updated_at || now,
        };

        let addedToState = false;
        set((state) => {
          const conversation = state.conversations.find(
            (c: Conversation) => c.id === conversation_id,
          );
          // A message for a conversation no longer in memory (deleted
          // mid-send) must not recreate the conversation shell: late writes
          // are dropped, the same contract as insertMessageAfter.
          if (!conversation) return;

          if (!conversation.messages) {
            conversation.messages = [];
          }
          conversation.messages.push(newMessage);
          conversation.updated_at = now;
          addedToState = true;
          
          const index = state.conversations.findIndex((c: Conversation) => c.id === conversation_id);
          if (index > 0) {
            const [movedConversation] = state.conversations.splice(index, 1);
            state.conversations.unshift(movedConversation);
          }
        });

        if (!addedToState) {
          console.warn(
            `[chatStore] addMessage dropped: conversation ${conversation_id} is not in memory (deleted?)`,
          );
          return null;
        }

        try {
          const dbService = getDatabaseService();
          const conversationRepo = dbService.getConversationRepository();
          const messageRepo = dbService.getMessageRepository();

          // 更新对话的updated_at字段（BaseRepository会自动添加updated_at）
          await conversationRepo.update(conversation_id, {} as any);

          const document_reference_json = newMessage.document_reference ? JSON.stringify(newMessage.document_reference) : null;
          const knowledge_base_reference_json = newMessage.knowledge_base_reference ? JSON.stringify(newMessage.knowledge_base_reference) : null;
          const images_json = newMessage.images ? JSON.stringify(newMessage.images) : null;

          // 构建数据库记录，包含版本字段
          const dbRecord: any = {
            id: newMessage.id,
            conversation_id: conversation_id,
            role: newMessage.role,
            content: newMessage.content,
            created_at: newMessage.created_at,
            status: newMessage.status,
            model: newMessage.model || null,
            document_reference: document_reference_json,
            knowledge_base_reference: knowledge_base_reference_json,
            context_data: newMessage.context_data || null,
            images: images_json,
            segments: Array.isArray((newMessage as any).segments) ? JSON.stringify((newMessage as any).segments) : null,
          };

          // 添加版本字段（如果存在）
          if ((newMessage as any).version_group_id !== undefined) {
            dbRecord.version_group_id = (newMessage as any).version_group_id;
          }
          if ((newMessage as any).version_index !== undefined) {
            dbRecord.version_index = (newMessage as any).version_index;
          }

          await messageRepo.create(dbRecord);

          console.log(`[STORE] 消息保存成功: ${newMessage.id}`);
        } catch (error) {
          console.error("❌ [STORE] Failed to save message to DB:", error);
          set((state) => {
            const conversation = state.conversations.find((c: Conversation) => c.id === conversation_id);
            const messageIndex = conversation?.messages?.findIndex((m: Message) => m.id === newMessage.id);
            if (conversation && conversation.messages && messageIndex !== undefined && messageIndex > -1) {
              // 若是助手消息且无任何内容与片段，直接移除，避免出现空气泡
              const msg = conversation.messages[messageIndex] as any;
              const noContent = !(msg?.content && String(msg.content).trim().length > 0);
              const noSegments = !Array.isArray(msg?.segments) || msg.segments.length === 0;
              if (msg?.role === 'assistant' && noContent && noSegments) {
                conversation.messages.splice(messageIndex, 1);
              } else {
                Object.assign(conversation.messages[messageIndex], { status: 'error' });
              }
            }
          });
          return null;
        }

        return newMessage;
      },

      // 在指定消息之后插入一条新消息（用于版本化重试，将新回答插入到对应用户消息的版本组末尾）
      insertMessageAfter: async (afterMessageId, messageData) => {
        let conversation_id = messageData.conversation_id;
        if (!conversation_id) {
          // 若未传入，尝试从 afterMessage 所在会话推断
          const st = get();
          for (const conv of st.conversations) {
            const idx = conv.messages?.findIndex(m => m.id === afterMessageId) ?? -1;
            if (idx !== -1) { conversation_id = conv.id; break; }
          }
        }
        if (!conversation_id) {
          console.error("❌ [STORE] insertMessageAfter 失败: 无法解析会话ID");
          return null;
        }

        const now = Date.now();
        const newMessage: Message = {
          ...messageData,
          conversation_id,
          created_at: messageData.created_at || now,
          updated_at: messageData.updated_at || now,
        };

        let inserted = false;
        set((state) => {
          const conv = state.conversations.find(c => c.id === conversation_id);
          if (!conv) return;
          if (!Array.isArray(conv.messages)) conv.messages = [] as any;
          const pos = conv.messages.findIndex(m => m.id === afterMessageId);
          if (pos === -1) return;

          // 计算一个合理的 created_at，使其位于 after 与下一条消息之间
          const after = conv.messages[pos];
          const next = conv.messages[pos + 1];
          const targetTs = (() => {
            const minAfter = (after?.created_at || now) + 1;
            const maxBefore = next && next.created_at ? (next.created_at - 1) : (now);
            if (maxBefore > minAfter) return minAfter;
            return (after?.created_at || now) + 1;
          })();
          (newMessage as any).created_at = targetTs;
          (newMessage as any).updated_at = targetTs;

          conv.messages.splice(pos + 1, 0, newMessage);
          conv.updated_at = now;
          inserted = true;
        });

        if (!inserted) return null;

        try {
          const dbService = getDatabaseService();
          const conversationRepo = dbService.getConversationRepository();
          const messageRepo = dbService.getMessageRepository();

          await conversationRepo.update(conversation_id, {} as any);

          const document_reference_json = newMessage.document_reference ? JSON.stringify(newMessage.document_reference) : null;
          const knowledge_base_reference_json = newMessage.knowledge_base_reference ? JSON.stringify(newMessage.knowledge_base_reference) : null;
          const images_json = newMessage.images ? JSON.stringify(newMessage.images) : null;

          // 构建数据库记录，包含版本字段
          const dbRecord: any = {
            id: newMessage.id,
            conversation_id: conversation_id,
            role: newMessage.role,
            content: newMessage.content,
            created_at: newMessage.created_at,
            status: newMessage.status,
            model: newMessage.model || null,
            document_reference: document_reference_json,
            knowledge_base_reference: knowledge_base_reference_json,
            context_data: newMessage.context_data || null,
            images: images_json,
            segments: Array.isArray((newMessage as any).segments) ? JSON.stringify((newMessage as any).segments) : null,
          };

          // 添加版本字段（如果存在）
          if ((newMessage as any).version_group_id !== undefined) {
            dbRecord.version_group_id = (newMessage as any).version_group_id;
          }
          if ((newMessage as any).version_index !== undefined) {
            dbRecord.version_index = (newMessage as any).version_index;
          }

          await messageRepo.create(dbRecord);

          return newMessage;
        } catch (error) {
          console.error("❌ [STORE] insertMessageAfter 持久化失败:", error);
          // 回滚内存插入
          set((state) => {
            const conv = state.conversations.find(c => c.id === conversation_id);
            if (!conv) return;
            const idx = conv.messages?.findIndex(m => m.id === newMessage.id) ?? -1;
            if (idx !== -1) conv.messages.splice(idx, 1);
          });
          return null;
        }
      },

      // 删除单条消息（用于在错误情况下回滚占位）
      deleteMessage: async (messageId) => {
        set(state => {
          for (const conv of state.conversations) {
            const idx = conv.messages?.findIndex(m => m.id === messageId) ?? -1;
            if (idx !== -1) {
              conv.messages.splice(idx, 1);
              conv.updated_at = Date.now();
              break;
            }
          }
        });
        try {
          const dbService = getDatabaseService();
          const messageRepo = dbService.getMessageRepository();
          await messageRepo.delete(messageId);
        } catch { /* ignore */ }
      },

      setInputDraft: (conversationId, value) => {
        if (!conversationId) return;
        set(state => {
          // A late draft write (stream-error or send-failure restore) can
          // arrive after the conversation was deleted; it must not resurrect
          // a draft for a conversation no longer in memory.
          if (!state.conversations.some((c: Conversation) => c.id === conversationId)) return;
          if (!state.inputDrafts) state.inputDrafts = {};
          state.inputDrafts[conversationId] = value;
        });
      },

      clearInputDraft: (conversationId) => {
        if (!conversationId) return;
        set(state => {
          if (!state.inputDrafts) return;
          delete state.inputDrafts[conversationId];
        });
      },

      notifyStreamStart: (conversationId) => {
        if (!conversationId) return;
        set(state => {
          state.streamStartCounter = (state.streamStartCounter || 0) + 1;
          state.lastStreamConvId = conversationId;
        });
      },

      // 仅内存：向消息的最后一个 text 段追加文本（若不存在则创建）
      appendTextToMessageSegments: (messageId, textChunk) => {
        if (!textChunk) return;
        set(state => {
          for (const conv of state.conversations) {
            const msg: any = conv.messages?.find(m => m.id === messageId);
            if (msg) {
              if (!Array.isArray(msg.segments)) msg.segments = [];
              if (msg.segments.length === 0 || msg.segments[msg.segments.length - 1]?.kind !== 'text') {
                msg.segments.push({ kind: 'text', text: textChunk });
              } else {
                msg.segments[msg.segments.length - 1].text = String(msg.segments[msg.segments.length - 1].text || '') + textChunk;
              }
              conv.updated_at = Date.now();
              break;
            }
          }
        });
      },

      // 仅内存：直接设置 segments（用于一次性替换/合并）
      setMessageSegmentsInMemory: (messageId, segments) => {
        set(state => {
          for (const conv of state.conversations) {
            const msg: any = conv.messages?.find(m => m.id === messageId);
            if (msg) { msg.segments = Array.isArray(segments) ? segments : []; conv.updated_at = Date.now(); break; }
          }
        });
      },

      dispatchMessageAction: (() => {
        const queues = new Map<string, any[]>();
        const scheduled = new Set<string>();
        // 轻量定位缓存：减少每次 flush 时在 conversations/messages 中全量扫描的成本
        // 注意：仅作为优化提示；若命中失败会自动回退为实时查找并更新缓存。
        const locationCache = new Map<string, { conversationId: string; msgIdx: number }>();
        
        // 🔑 性能优化：使用 RAF 批处理替代 microtask
        // 这样可以将一个渲染帧内的所有 token 合并为一次 store 更新
        let rafId: number | null = null;
        const pendingIds = new Set<string>();

        
        const flushAll = () => {
          rafId = null;
          const idsToFlush = Array.from(pendingIds);
          pendingIds.clear();
          
          if (idsToFlush.length === 0) return;

          
          // 保留快照，避免后续清空队列导致 shouldPersist 误判
          const persistFlags = new Map<string, boolean>();
          
          // 单次 set 调用处理所有消息的更新
          set(state => {
            for (const id of idsToFlush) {
              const actions = queues.get(id) || [];
              // 注意：这里 actions 会在下面被清空，但持久化判断需要用“清空前”的快照
              const shouldPersist = actions.some(a => a && (a.type === 'TOOL_HIT' || a.type === 'TOOL_RESULT' || a.type === 'STREAM_END'));
              persistFlags.set(id, shouldPersist);

              queues.set(id, []);
              scheduled.delete(id);
              
              if (actions.length === 0) continue;
              
              // 1) 快速定位会话与消息（优先走缓存）
              let conv: any | undefined;
              let idx = -1;
              const cached = locationCache.get(id);
              if (cached?.conversationId) {
                conv = state.conversations.find((c: any) => c && c.id === cached.conversationId);
                if (conv && Array.isArray(conv.messages)) {
                  const probe = conv.messages[cached.msgIdx];
                  if (probe && probe.id === id) {
                    idx = cached.msgIdx;
                  } else {
                    idx = conv.messages.findIndex((m: any) => m && m.id === id);
                    if (idx >= 0) locationCache.set(id, { conversationId: cached.conversationId, msgIdx: idx });
                  }
                }
              }

              // 2) 缓存未命中则回退查找一次并写回缓存
              if (!conv || idx < 0) {
                for (const c of state.conversations as any[]) {
                  if (!c || !Array.isArray(c.messages)) continue;
                  const found = c.messages.findIndex((m: any) => m && m.id === id);
                  if (found >= 0) {
                    conv = c;
                    idx = found;
                    try { locationCache.set(id, { conversationId: String(c.id), msgIdx: found }); } catch { /* noop */ }
                    break;
                  }
                }
              }
              if (!conv || idx < 0) continue;

              const prevMsg: any = conv.messages[idx];
              let model = initModel(prevMsg);
              for (const a of actions) model = reduce(model, a);
              
              // 生成只读 ViewModel 供 UI 使用
              // 🔑 性能优化：避免不必要的深拷贝，segments 本身已经是不可变的
              const segments = model.segments || [];
              
              // 一次遍历计算所有 flags（避免多次 some/filter）
              let hasToolCalls = false;
              for (let i = 0; i < segments.length; i++) {
                if (segments[i]?.kind === 'toolCard') {
                  hasToolCalls = true;
                  break;
                }
              }
              
              const viewModel = {
                items: segments, // 直接引用，不拷贝
                flags: {
                  isThinking: (model.fsm === 'RENDERING_THINK'),
                  isComplete: (model.fsm === 'COMPLETE'),
                  hasToolCalls,
                  isToolDetecting: !!model.detectingTool
                }
              } as any;
              
              const nextMsg: any = { ...prevMsg, segments: model.segments, segments_vm: viewModel };
              
              // 处理 STREAM_END：
              // 只有在不处于工具运行态时，才把 loading -> sent。
              // 否则会出现：流结束(仅输出工具指令) => sent，然后工具执行又把它改回 loading，造成“看着像没结束”。
              const ended = actions.some((a: any) => a && a.type === 'STREAM_END');
              // 持久标记：该消息的“LLM 流已结束”（即使当时工具仍在运行，状态仍保持 loading）
              const prevStreamEnded = !!(prevMsg as any)._streamEnded;
              const streamEnded = prevStreamEnded || ended;
              (nextMsg as any)._streamEnded = streamEnded;

              // 运行还在活跃时不把消息落终态：工具卡片落地后、下一轮首 token 到达前，
              // fsm 已离开 TOOL_RUNNING，这个翻转会提前把在飞的运行判成「已结束」，
              // 折叠行提前收起、UI 像停了。终态由 AgentLoopRunner 在循环结束时显式写。
              // 单个工具失败不标整条消息为 error：卡片自己保留错误态，折叠行保留失败
              // 计数，回复正文照常 settle；只有运行级显式失败（runner 写入）才是 error。
              const runActive = !!state.agentRuns?.[nextMsg.id]?.running;
              if (nextMsg.status === 'loading' && streamEnded && model.fsm !== 'TOOL_RUNNING' && !runActive) {
                nextMsg.status = 'sent';
              }

              
              const nextMessages: any[] = [...(conv.messages as any[])];
              nextMessages[idx] = nextMsg;
              (conv as any).messages = nextMessages;
              // 流式期间不动 updated_at：它一变，侧边栏的 ConversationItem（memo 里比较
              // updated_at）和一些依赖时间的标签就会每帧重渲染。结束时（STREAM_END）写一次。
              if (ended) conv.updated_at = Date.now();
            }
          });
          
          // 持久化逻辑（在 set 之后执行）
          for (const id of idsToFlush) {
            if (persistFlags.get(id)) {
              // 延迟导入并执行持久化
              void Promise.resolve().then(async () => {
                try {
                  const state = get();
                  for (const c of state.conversations) {
                    const msg = c.messages?.find((m: any) => m && m.id === id);
                    if (msg && Array.isArray((msg as any).segments)) {
                      const { getDatabaseService } = await import('@/lib/db');
                      const dbService = getDatabaseService();
                      if (dbService.isInitialized()) {
                        const messageRepo = dbService.getMessageRepository();
                        await messageRepo.update(id, { segments: JSON.stringify((msg as any).segments) as any });
                      }
                      break;
                    }
                  }
                } catch { /* noop */ }
              });
            }
          }
        };
        
        const scheduleFlush = (id: string) => {
          if (scheduled.has(id)) return;
          scheduled.add(id);
          pendingIds.add(id);
          
          // 使用 RAF 调度，在下一个渲染帧统一处理
          if (rafId === null) {
            rafId = requestAnimationFrame(flushAll);
          }
        };
        
        return (messageId: string, action: any) => {
          if (action?.type === 'DISCARD_DRAFT_QUEUE') {
            queues.delete(messageId);
            pendingIds.delete(messageId);
            scheduled.delete(messageId);
            return;
          }
          const list = queues.get(messageId) || [];
          // ✅ 关键优化：合并同类 append，避免产生大量 FSM reduce/action 堆积，导致 UI “追赶式逐字输出”
          // - TOKEN_APPEND/THINK_APPEND 高频出现，合并后每一轮 flush 只处理更少 action
          // - TOOL_DETECTING_START/END 也做简单去重，避免闪烁
          try {
            const last = list.length ? list[list.length - 1] : null;
            if (action && last && action.type && last.type === action.type) {
              if ((action.type === 'TOKEN_APPEND' || action.type === 'THINK_APPEND') && typeof action.chunk === 'string') {
                last.chunk = String(last.chunk || '') + action.chunk;
              } else if (action.type === 'TOOL_DETECTING_START' || action.type === 'TOOL_DETECTING_END') {
                // 连续同类检测动作无需重复入队
              } else {
                list.push(action);
              }
            } else {
              list.push(action);
            }
          } catch {
            list.push(action);
          }
          queues.set(messageId, list);

          // 屏障事件：立即 flush，避免 StreamOrchestrator.handleComplete 读到旧 segments 快照导致“卡片一闪而过”
          const t = action?.type;
          if (t === 'TOOL_HIT' || t === 'TOOL_RESULT' || t === 'STREAM_END') {

            if (rafId != null) {
              try { cancelAnimationFrame(rafId); } catch { /* noop */ }
              rafId = null;
            }
            scheduled.delete(messageId);
            // 关键修复：确保当前消息进入 flushAll 的处理集合
            pendingIds.add(messageId);

            flushAll();
            return;
          }

          scheduleFlush(messageId);
        };
      })(),

      // ⚠️ 【仅用于流式内容累积】：此方法只更新内存中的 content，不写入数据库
      // 
      // 用途：
      // - 在 streaming 期间快速累积原始文本（含工具调用指令）
      // - 避免每个 token 都触发数据库写入（性能优化）
      // 
      // 注意：
      // - segments 完全由 FSM 驱动，与 content 独立维护
      // - 不应该依赖此方法更新后的 content 值来判断是否有文本
      // - 判断是否有文本应该使用 segments
      updateMessageContentInMemory: (messageId, content) => {
        const now = Date.now();
        set(state => {
          for (const conv of state.conversations) {
            const msg: any = conv.messages?.find(m => m.id === messageId);
            if (msg) {
              msg.content = content;
              // 重要：segments 完全由 FSM 驱动，此处不再同步 text 段，避免把 <think> 的正文化
              // console.log('[STORE:updateMessageContentInMemory]', { messageId, contentLen: (content||'').length });
              conv.updated_at = now;
              break;
            }
          }
        });
      },

      updateMessage: async (messageId, updates) => {
        const now = Date.now();
        const finalUpdates = { ...updates };

        set(state => {
          for (const conv of state.conversations) {
            const msg = conv.messages?.find(m => m.id === messageId);
            if (msg) {
              // 最小侵入式更新：content 与 segments 分开处理
              if (typeof finalUpdates.content === 'string') {
                msg.content = finalUpdates.content;
              }
              if (finalUpdates.segments) {
                (msg as any).segments = finalUpdates.segments as any;
              }
              const rest = { ...finalUpdates } as any;
              delete rest.content; delete rest.segments;
              Object.assign(msg, rest);
              conv.updated_at = now;
              break;
            }
          }
        });
        
        try {
          const dbService = getDatabaseService();
          const messageRepo = dbService.getMessageRepository();

          const MAX_RETRIES = 5;
          const RETRY_DELAY = 100;
          
          const dbUpdates: Record<string, any> = { ...finalUpdates };
          // Restore the derived view atomically with segments, not in SQLite.
          delete dbUpdates.segments_vm;
          // 持久化 segments 为 JSON 字符串
          if ('segments' in dbUpdates) {
            dbUpdates.segments = dbUpdates.segments ? JSON.stringify(dbUpdates.segments) : null;
          }
          if ('document_reference' in dbUpdates && dbUpdates.document_reference) {
            dbUpdates.document_reference = JSON.stringify(dbUpdates.document_reference);
          }
          if ('knowledge_base_reference' in dbUpdates && dbUpdates.knowledge_base_reference) {
            dbUpdates.knowledge_base_reference = JSON.stringify(dbUpdates.knowledge_base_reference);
          }
          if ('citations' in dbUpdates) {
            dbUpdates.citations = dbUpdates.citations ? JSON.stringify(dbUpdates.citations) : null;
          }

          for (let i = 0; i < MAX_RETRIES; i++) {
            try {
              await messageRepo.update(messageId, dbUpdates);
              return;
            } catch (error: any) {
              if (error.message?.includes('记录不存在') && i < MAX_RETRIES - 1) {
                console.warn(`[STORE] Retrying update for message ${messageId} (Attempt ${i + 2}/${MAX_RETRIES})`);
                await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
              } else {
                throw error;
              }
            }
          }
        } catch (error) {
          console.error(`❌ [UPDATE-MESSAGE] 更新消息 ${messageId} 失败:`, error);
        }
      },

      updateLastMessage: (content: string) => {
        set((state) => {
          const currentConversation = state.conversations.find(
            (c: Conversation) => c.id === state.currentConversationId
          );
          if (currentConversation && currentConversation.messages && currentConversation.messages.length > 0) {
            const lastMessage = currentConversation.messages[currentConversation.messages.length - 1];
            lastMessage.content = content;
          }
        });
      },

      clearCurrentConversation: () => {
        set({ currentConversationId: null, pendingWorkspace: null });
      },

      updateConversationTitle: (conversationId: string, title: string) => {
        set((state) => {
          const conversation = state.conversations.find((c: Conversation) => c.id === conversationId);
          if (conversation) {
            conversation.title = title;
            conversation.updated_at = Date.now();
          }
        });
        // 目录名来自创建时的标题，改标题不再移动目录：路径一旦交给模型就必须恒定，
        // 否则"第几个会话对应哪个文件夹"会随标题编辑而漂移。
      },

      finalizeStreamedMessage: async (messageId: string, finalStatus: string, finalContent: string, model?: string) => {
        console.log(`[STORE] Finalizing message ${messageId.substring(0,8)}... Status: ${finalStatus}`);

        const now = Date.now();
        let conversationId: string | null = null;

        try {
          const dbService = getDatabaseService();
          const messageRepo = dbService.getMessageRepository();
          const conversationRepo = dbService.getConversationRepository();

          set((state) => {
            for (const conversation of state.conversations) {
              if (conversation.messages) {
                const messageIndex = conversation.messages.findIndex((m: Message) => m.id === messageId);
                if (messageIndex !== -1) {
                  conversationId = conversation.id;
                  const message = conversation.messages[messageIndex];
                  Object.assign(message, { status: finalStatus as any });
                  // 修复：使用 !== undefined 检查，允许保存空字符串
                  if (finalContent !== undefined) Object.assign(message, { content: finalContent });
                  if (model) Object.assign(message, { model });
                  conversation.updated_at = now;

                  const conversationIndex = state.conversations.findIndex(c => c.id === conversationId);
                  if (conversationIndex > 0) {
                    const [movedConversation] = state.conversations.splice(conversationIndex, 1);
                    state.conversations.unshift(movedConversation);
                  }
                  break;
                }
              }
            }
          });

          if (!conversationId) {
            console.error(`❌ [STORE] Failed to find conversation for message ${messageId}`);
            return;
          }

          const updateData: Record<string, any> = {
            status: finalStatus,
          };

          // 修复：使用 !== undefined 检查，允许保存空字符串
          if (finalContent !== undefined) {
            updateData.content = finalContent;
          }
          if (model) {
            updateData.model = model;
          }

          await messageRepo.update(messageId, updateData);
          await conversationRepo.update(conversationId, { updated_at: now } as any);

          console.log(`[STORE] 消息最终确定成功: ${messageId}`);
        } catch (error) {
          console.error(`❌ [STORE] Failed to finalize message:`, error);
        }
      },

      updateConversation: async (id: string, updates: Partial<Conversation>) => {
        const now = Date.now();
        const finalUpdates = { ...updates, updated_at: now };

        set((state) => {
          const conversationIndex = state.conversations.findIndex((c: Conversation) => c.id === id);
          if (conversationIndex !== -1) {
            Object.assign(state.conversations[conversationIndex], finalUpdates);
          } else {
            console.warn(`Conversation with id ${id} not found for update.`);
          }
        });

        try {
          const dbService = getDatabaseService();
          const conversationRepo = dbService.getConversationRepository();

          const dbUpdates: Record<string, any> = {
            updated_at: finalUpdates.updated_at,
          };

          if ('title' in updates) dbUpdates.title = updates.title;
          if ('model_id' in updates) {
            dbUpdates.model_id = updates.model_id;
            if ('model_provider' in updates) {
              dbUpdates.model_provider = updates.model_provider;
              dbUpdates.model_full_id = updates.model_provider ? `${updates.model_provider}/${updates.model_id}` : updates.model_id;
            }
          }
          if ('model_provider' in updates && !('model_id' in updates)) {
            dbUpdates.model_provider = updates.model_provider;
            const targetConv = get().conversations.find(c=>c.id===id);
            const mId = updates.model_id || targetConv?.model_id || '';
            dbUpdates.model_full_id = updates.model_provider ? `${updates.model_provider}/${mId}` : mId;
          }
          if ('is_favorite' in updates) dbUpdates.is_favorite = updates.is_favorite ? 1 : 0;

          await conversationRepo.update(id, dbUpdates);
          console.log(`[UPDATE-CONVERSATION] 成功更新对话: ${id}`);
        } catch (error) {
          console.error(`❌ [STORE] Failed to update conversation ${id}:`, error);
        }
      },

      setAgentRunState: ({ assistantMessageId, running, conversationId }) => {
        const id = String(assistantMessageId || '').trim();
        if (!id) return;
        const now = Date.now();
        set((state) => {
          // A run-end callback can arrive after the conversation was deleted:
          // when the conversation is gone from the list, the run state is not
          // written, so a late callback cannot resurrect a deleted remnant.
          const cid = conversationId ? String(conversationId) : undefined;
          if (cid && !state.conversations.some((c: Conversation) => c.id === cid)) return;
          const next = { ...(state.agentRuns || {}) };
          next[id] = { running: !!running, updatedAt: now, conversationId: cid };
          state.agentRuns = next;
        });
      },

      renameConversation: async (id, newTitle) => {
        if (!newTitle || typeof newTitle !== 'string') {
          console.error("Invalid title:", newTitle);
          return;
        }

        await get().updateConversation(id, { title: newTitle });
      },

      deleteConversation: async (id) => {
        const { cancelConversationWork, clearConversationInMemoryState } = await import('@/lib/chat/conversationTeardown');
        // Stop the work this conversation started before deleting its rows:
        // late stream callbacks cannot write back into a deleted conversation.
        await cancelConversationWork([id]);
        await getDatabaseService().getConversationRepository().delete(id);
        // Only after the delete commits, clear the conversation-scoped memory
        // remnants (drafts, run state, mount caches, session parameters).
        await clearConversationInMemoryState([id]);

        // Deleting the open conversation selects another one directly, so resolve
        // its @WorkDir the same way a manual switch would.
        const current = get().currentConversationId;
        if (current) {
          const { useConversationAttachmentStore } = await import('@/store/conversationAttachmentStore');
          if (!useConversationAttachmentStore.getState().getSessionDir(current)) {
            await resolveConversationWorkspace(
              current,
              get().conversations.find((c: Conversation) => c.id === current)?.title,
            );
          }
        }
      },

      clearAllConversations: async () => {
        const { cancelConversationWork, clearConversationInMemoryState } = await import('@/lib/chat/conversationTeardown');
        // Stop every conversation's work before clearing; when the delete
        // fails, memory stays as-is and the caller reports the error.
        await cancelConversationWork(null);
        const dbService = getDatabaseService();
        await dbService.getConversationRepository().clearAllConversations();
        await clearConversationInMemoryState(null);
      },

      setLastUsedModelForChat: (chatId, modelIdentifier) => {
        set((state) => {
          state.lastUsedModelPerChat[chatId] = modelIdentifier;
        });
      },

      setSessionLastSelectedModel: (modelIdentifier) => {
        set({ sessionLastSelectedModel: modelIdentifier });
      },

      toggleStarConversation: async (conversationId: string) => {
        try {
          const conversation = get().conversations.find(c => c.id === conversationId);
          if (!conversation) {
            console.error(`Conversation ${conversationId} not found`);
            return;
          }

          const newFavoriteStatus = !conversation.is_favorite;

          await get().updateConversation(conversationId, {
            is_favorite: newFavoriteStatus
          });
        } catch (error) {
          console.error('❌ [STORE] Failed to toggle favorite status:', error);
        }
      },

      duplicateConversation: async (conversationId: string) => {
        try {
          const dbService = getDatabaseService();
          const conversationRepo = dbService.getConversationRepository();
          const messageRepo = dbService.getMessageRepository();

          const originalConv = get().conversations.find(conv => conv.id === conversationId);
          if (!originalConv) {
            console.error(`❌ [STORE] Original conversation ${conversationId} not found for duplication.`);
            return;
          }

          const newConvId = uuidv4();
          const newTitle = `clone of ${originalConv.title}`;

          const now = Date.now();
          const newConversation: Conversation = {
            id: newConvId,
            title: newTitle,
            created_at: now,
            updated_at: now,
            model_id: originalConv.model_id,
            model_provider: (originalConv as any).model_provider,
            model_full_id: (originalConv as any).model_full_id,
            is_favorite: originalConv.is_favorite,
            messages: []
          };

          await conversationRepo.create({
            id: newConvId,
            title: newTitle,
            created_at: now,
            updated_at: now,
            model_id: originalConv.model_id,
            model_provider: (originalConv as any).model_provider || null,
            model_full_id: (originalConv as any).model_full_id || ((originalConv as any).model_provider ? `${(originalConv as any).model_provider}/${originalConv.model_id}` : originalConv.model_id),
            is_favorite: originalConv.is_favorite ? 1 : 0,
          } as any);

          if (originalConv.messages && originalConv.messages.length > 0) {
            for (const message of originalConv.messages) {
              const newMessageId = uuidv4();

              const doc_ref_json = message.document_reference ? JSON.stringify(message.document_reference) : null;
              const kb_ref_json = message.knowledge_base_reference ? JSON.stringify(message.knowledge_base_reference) : null;

              await messageRepo.create({
                id: newMessageId,
                conversation_id: newConvId,
                role: message.role,
                content: message.content,
                created_at: message.created_at,
                updated_at: message.updated_at,
                status: message.status,
                model: message.model || null,
                document_reference: doc_ref_json,
                knowledge_base_reference: kb_ref_json,
                context_data: message.context_data || null,
                thinking_start_time: (message as any).thinking_start_time || null,
                thinking_duration: message.thinking_duration || null,
              } as any);

              newConversation.messages.push({
                ...message,
                id: newMessageId,
                conversation_id: newConvId,
              });
            }
          }

          set((state) => {
            state.conversations.unshift(newConversation);
          });

          console.log(`[DUPLICATE-CONVERSATION] 成功复制对话: ${conversationId} -> ${newConvId}`);
        } catch (error) {
          console.error(`❌ [STORE] Failed to duplicate conversation:`, error);
        }
      },
    }))
    ,
    {
      name: "chat-store",
      partialize: (state) => ({
        lastUsedModelPerChat: state.lastUsedModelPerChat,
        sessionLastSelectedModel: state.sessionLastSelectedModel,
      }),
    }
  )
);
