'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { ChatInput } from '@/components/chat/ChatInput';
import { useAndroidChatNavigation } from '@/components/chat/androidChatNavigation';
import {
  createAttachmentHandoff,
  type FileDraft,
} from '@/lib/chat/attachmentHandoff';
import { createAndroidPhotoDraftHandoff } from '@/lib/android/androidPhotoDraftHandoff';
import { ChatHeader } from '@/components/chat/ChatHeader';
import { NewMessageIndicator } from '@/components/chat/NewMessageIndicator';
import { ScrollToBottomButton } from '@/components/chat/ScrollToBottomButton';
import { SessionParametersDialog } from '@/components/chat/SessionParametersDialog';
import type { Message } from '@/types/chat';
import { useChatStore } from '@/store/chatStore';
import { useSearchParams } from 'next/navigation';

import { ChatInitializing } from '@/components/chat/ChatInitializing';
import { ChatEmptyState } from '@/components/chat/ChatEmptyState';
import { starterLayout } from '@/components/chat/starterLayout';
import { cn } from '@/lib/utils';
import { EmptyChatView } from '@/components/chat/EmptyChatView';
import { ChatMessageList } from '@/components/chat/ChatMessageList';

import { useModelSelection } from '@/hooks/useModelSelection';
import { useChatActions } from '@/hooks/useChatActions';
import { useScrollManagement } from '@/hooks/useScrollManagement';
import type { ModelParameterPatch } from '@/types/model-params';
import { ModelParametersService } from '@/lib/model-parameters';
import { resolveChatSetupState } from '@/lib/chat/resolveChatSetupState';
import {
  positionConversationAtBottom as pinConversationToBottom,
  PIN_RETRY_MS,
} from '@/lib/chat/conversationScroll';

type StoreMessage = any;

interface Conversation {
  id: string;
  title: string;
  messages: StoreMessage[];
  createdAt: number;
  updatedAt: number;
  tags?: string[];
}

export default function ChatPage() {
  const android = Boolean(useAndroidChatNavigation());
  const [photoHandoff] = useState(createAndroidPhotoDraftHandoff);
  const [fileHandoff] = useState(() => createAttachmentHandoff<FileDraft>());
  const [isClient, setIsClient] = useState(false);
  const [isInputAreaHovered, setIsInputAreaHovered] = useState(false);
  // The phone's start panel hands its text to the composer through here.
  const [starterSeed, setStarterSeed] = useState<{
    text: string;
    at: number;
  } | null>(null);
  const ensureMessagesLoaded = useChatStore(
    (state) => state.ensureMessagesLoaded,
  );
  const currentConversationId = useChatStore(
    (state) => state.currentConversationId,
  );
  const currentConversation = useChatStore((state) => {
    const id = state.currentConversationId;
    return id
      ? (state.conversations.find((c: any) => c.id === id) as
          | Conversation
          | undefined)
      : null;
  });

  const searchParams = useSearchParams();
  const selectedKnowledgeBaseId = searchParams.get('knowledgeBase');
  const deepLinkConversationId =
    searchParams.get('conversation') || searchParams.get('conversationId');
  const setCurrentConversation = useChatStore((s) => s.setCurrentConversation);

  const {
    llmInitialized,
    allMetadata,
    catalogMetadata,
    selectedModelId,
    currentProviderName,
    handleModelChange,
    modelsLoading,
  } = useModelSelection();

  // 会话参数相关状态：会话只保存它自己的稀疏补丁，缺失的键跟随模型。
  const [currentSessionParameters, setCurrentSessionParameters] = useState<
    ModelParameterPatch | undefined
  >(undefined);
  const [sessionParametersDialogOpen, setSessionParametersDialogOpen] =
    useState(false);

  const sessionRead = useRef(0);
  // 加载会话参数
  useEffect(() => {
    setCurrentSessionParameters(undefined);
    void loadSessionParameters();
  }, [currentConversationId]);

  const loadSessionParameters = async () => {
    const read = ++sessionRead.current;
    try {
      const sessionParams = currentConversationId
        ? await ModelParametersService.getSessionParameters(
            currentConversationId,
          )
        : await (
            await import('@/lib/chat/conversationDefaults')
          ).initialThinkingParameters();
      if (
        read === sessionRead.current &&
        useChatStore.getState().currentConversationId === currentConversationId
      ) {
        setCurrentSessionParameters(sessionParams || {});
      }
    } catch (error) {
      if (read !== sessionRead.current) return;
      console.error('加载会话参数失败:', error);
      setCurrentSessionParameters(undefined);
    }
  };

  const {
    isLoading,
    handleSendMessage,
    handleStopGeneration,
    isStoppingGeneration,
    handleTitleChange,
    handleDeleteConversation,
    handleRetryMessage,
    handleShare,
    handleDownload,
    handleImageUpload,
    handleFileUpload,
    tokenCount,
    setScrollToBottomCallback,
  } = useChatActions(
    selectedModelId,
    currentProviderName,
    currentSessionParameters,
  );

  // 编辑消息相关状态
  interface EditingMessageData {
    content: string;
    documentReference?: {
      fileName: string;
      fileType: string;
      fileSize: number;
      summary: string;
    };
    contextData?: string;
    knowledgeBaseReference?: { id: string; name: string };
  }
  const [editingMessage, setEditingMessage] =
    useState<EditingMessageData | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  // 滚动容器元素本身：Virtuoso 的 customScrollParent 必须在挂载时确定，
  // 所以用 state 拿到元素后再渲染消息列表（ref 首次渲染时还是 null）。
  const [scrollParent, setScrollParent] = useState<HTMLDivElement | null>(null);
  const attachScrollContainer = useCallback((el: HTMLDivElement | null) => {
    scrollContainerRef.current = el;
    setScrollParent(el);
  }, []);

  const {
    messageRefs,
    messagesEndRef: managedEndRef,
    handleScrollToBottom,
    ensureBottomIfNear,
    showScrollToBottom,
    hasNewMessageWhileAway,
    shouldFollowOutput,
  } = useScrollManagement(
    scrollContainerRef,
    currentConversation?.messages as Message[] | undefined,
    currentConversationId,
    isLoading,
  );

  // 注册 Virtuoso 的按ID滚动API，供“跳转到消息”使用
  const scrollToMessageRef = useRef<((id: string) => void) | null>(null);
  const registerScrollToMessage = (fn: (id: string) => void) => {
    scrollToMessageRef.current = fn;
  };
  // 轻动画高亮暂时关闭
  const _highlightMessage = (_id: string, _retries: number = 0) => {};
  // 统一的消息定位：将目标消息放置在视口约 35% 位置
  const TARGET_VIEWPORT_BIAS = 0.35; // 0 顶部, 1 底部
  const scrollToMessageWithBias = (
    id: string,
    options?: { smooth?: boolean; retries?: number },
  ) => {
    const smooth = options?.smooth ?? false;
    const retries = options?.retries ?? 8;
    const container = scrollContainerRef.current;
    if (!container) return;
    const el = messageRefs.current[id];
    if (el) {
      try {
        const crect = container.getBoundingClientRect();
        const erect = el.getBoundingClientRect();
        const delta = erect.top - crect.top;
        const desired =
          container.scrollTop +
          delta -
          container.clientHeight * TARGET_VIEWPORT_BIAS;
        const max = Math.max(
          0,
          container.scrollHeight - container.clientHeight,
        );
        const target = Math.min(max, Math.max(0, desired));
        container.scrollTo({
          top: target,
          behavior: smooth ? 'smooth' : 'auto',
        });
      } catch {
        /* noop */
      }
      return;
    }
    if (retries > 0) {
      window.setTimeout(
        () => scrollToMessageWithBias(id, { smooth, retries: retries - 1 }),
        60,
      );
    }
  };
  // The pin retries through setTimeout; keep the pending timer cancellable so
  // a stale chain cannot scroll a conversation the user already left.
  const pinTimerRef = useRef<number | null>(null);
  const clearPinTimer = useCallback(() => {
    if (pinTimerRef.current !== null) {
      window.clearTimeout(pinTimerRef.current);
      pinTimerRef.current = null;
    }
  }, []);
  const schedulePin = useCallback(
    (fn: () => void) => {
      clearPinTimer();
      pinTimerRef.current = window.setTimeout(fn, PIN_RETRY_MS);
    },
    [clearPinTimer],
  );

  // Opening or switching a conversation lands on the bottom of the thread.
  // Returns false when there is nothing to position yet, so the caller keeps
  // the conversation un-anchored and retries instead of trusting a skip.
  const positionConversationAtBottom = () =>
    pinConversationToBottom({
      messageIds: (
        (currentConversation?.messages as Message[] | undefined) || []
      ).map((m) => m.id),
      scrollToMessage: scrollToMessageRef.current,
      getTarget: () => scrollContainerRef.current,
      onRetry: schedulePin,
    });

  const initialAnchoredRef = useRef(false);
  useEffect(() => {
    initialAnchoredRef.current = false;
    clearPinTimer();
  }, [currentConversationId, clearPinTimer]);

  useEffect(() => clearPinTimer, [clearPinTimer]);

  useEffect(() => {
    if (initialAnchoredRef.current) return;
    const raf = requestAnimationFrame(() => {
      if (positionConversationAtBottom()) initialAnchoredRef.current = true;
    });
    return () => cancelAnimationFrame(raf);
  }, [currentConversationId, currentConversation?.messages?.length]);

  // 新消息追加后：仅当用户已接近底部时，才对齐到底部（轻量滚动）
  useEffect(() => {
    const len =
      (currentConversation?.messages as Message[] | undefined)?.length || 0;
    if (len === 0) return;
    // 初次进入会话定位尚未完成时，避免把视图拉到底部
    if (!initialAnchoredRef.current) return;
    ensureBottomIfNear();
  }, [currentConversation?.messages?.length]);

  // Coming back to the tab: finish the initial bottom positioning if it never
  // ran, otherwise re-pin to the bottom.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!initialAnchoredRef.current) {
        if (positionConversationAtBottom()) initialAnchoredRef.current = true;
        return;
      }
      handleScrollToBottom();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [handleScrollToBottom, currentConversation?.messages]);

  // 设置滚动到底部的回调函数
  useEffect(() => {
    setScrollToBottomCallback(() => {
      handleScrollToBottom();
    });
  }, [setScrollToBottomCallback, handleScrollToBottom]);

  const navigateToMessage = (msgId: string) => {
    scrollToMessageWithBias(msgId, { smooth: true, retries: 10 });
  };

  useEffect(() => {
    setIsClient(true);
  }, []);

  // 处理从历史记录等处带参跳转
  useEffect(() => {
    if (deepLinkConversationId) {
      setCurrentConversation(deepLinkConversationId);
    }
  }, [deepLinkConversationId, setCurrentConversation]);

  // 惰性加载：当切换到某个会话时才加载其消息
  useEffect(() => {
    if (!currentConversationId) return;
    void ensureMessagesLoaded(currentConversationId);
  }, [currentConversationId, ensureMessagesLoaded]);

  // 实时渲染：直接使用会话消息，确保流式更新不被延迟
  const liveMessages =
    (currentConversation?.messages as Message[] | undefined) || [];
  const messagesLoaded = useChatStore((state) =>
    Boolean(
      currentConversationId && state._messagesLoaded[currentConversationId],
    ),
  );
  const showStarter = messagesLoaded && liveMessages.length === 0 && !isLoading;

  const handleEditMessage = (messageId: string, _content: string) => {
    if (!currentConversation) return;
    const msg = (currentConversation.messages as Message[]).find(
      (m) => m.id === messageId,
    );
    if (!msg) return;
    setEditingMessage({
      content: msg.content,
      documentReference: msg.document_reference,
      contextData: msg.context_data,
      knowledgeBaseReference: msg.knowledge_base_reference,
    });
    // 滚动到底部，确保输入框可见
    setTimeout(() => {
      scrollContainerRef.current?.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }, 0);
  };

  const handleCancelEdit = () => setEditingMessage(null);

  // 保存思考时长的回调函数
  const handleSaveThinkingDuration = (
    _messageId: string,
    _duration: number,
  ) => {
    // 这里可以添加额外的逻辑，比如记录到日志或发送到分析服务
  };

  // 处理会话参数变更
  const handleSessionParametersChange = (parameters: ModelParameterPatch) => {
    ++sessionRead.current;
    setCurrentSessionParameters(parameters);
  };

  const setupState = resolveChatSetupState(
    llmInitialized,
    allMetadata,
    selectedModelId,
  );
  const canSend = setupState === 'ready';
  const starter = starterLayout(android, canSend);

  if (!isClient) {
    return <ChatInitializing />;
  }

  if (!currentConversationId || !currentConversation) {
    return (
      <EmptyChatView
        allMetadata={allMetadata}
        catalogMetadata={catalogMetadata}
        selectedModelId={selectedModelId}
        onModelChange={handleModelChange}
        isLoading={isLoading}
        llmInitialized={llmInitialized}
        modelsLoading={modelsLoading}
        providerName={currentProviderName}
        sessionParameters={currentSessionParameters}
        onDraftChange={handleSessionParametersChange}
        androidPhotoHandoff={android ? photoHandoff : undefined}
        fileHandoff={fileHandoff}
        onSendMessage={handleSendMessage}
        onStopGeneration={handleStopGeneration}
        selectedKnowledgeBaseId={selectedKnowledgeBaseId || undefined}
        onImageUpload={handleImageUpload}
        onFileUpload={handleFileUpload}
      />
    );
  }

  // 预留：如需根据消息时间显示工具栏，可以使用下方筛选（当前未用）
  // const toolbarMessages: Message[] = (currentConversation?.messages || [])
  //   .filter((msg): msg is Message & { created_at: number; updated_at: number } =>
  //     typeof msg.created_at === 'number' && typeof msg.updated_at === 'number'
  //   );

  return (
    <div className="flex flex-col h-full glass-surface">
      <ChatHeader
        title={currentConversation.title}
        tags={currentConversation.tags}
        onShare={handleShare}
        onDownload={handleDownload}
        onTitleChange={handleTitleChange}
        onDelete={handleDeleteConversation}
        allMetadata={allMetadata}
        catalogMetadata={catalogMetadata}
        currentModelId={selectedModelId}
        currentProviderName={currentProviderName}
        onModelChange={handleModelChange}
        isModelSelectorDisabled={isLoading}
        hideModelSelector={showStarter && !canSend}
        modelSelectorLoading={modelsLoading}
        tokenCount={tokenCount}
        hasSessionParameters={
          currentSessionParameters !== undefined &&
          Object.keys(currentSessionParameters).length > 0
        }
        onOpenSessionParameters={() => setSessionParametersDialogOpen(true)}
        sessionParameters={currentSessionParameters}
        onSessionParametersSaved={loadSessionParameters}
        navigationMessages={currentConversation.messages as Message[]}
        onNavigateToMessage={navigateToMessage}
      />
      <div className="flex-1 flex overflow-hidden">
        <main className="flex-1 flex flex-col min-h-0">
          {/* 消息区单独定位：悬浮导航条锚在“消息区”底部，而不是整个面板底部（否则会压住输入框） */}
          <div className="relative flex-1 min-h-0" hidden={showStarter}>
            <div
              className="absolute inset-0 custom-scrollbar"
              ref={attachScrollContainer}
              onMouseEnter={() => {
                if (!android && scrollContainerRef.current)
                  scrollContainerRef.current.style.overflowY = 'auto';
              }}
              onMouseLeave={() => {
                if (!android && scrollContainerRef.current)
                  scrollContainerRef.current.style.overflowY = 'hidden';
              }}
              style={{
                overflowY: android ? 'auto' : 'hidden',
                scrollbarGutter: android ? undefined : 'stable',
              }}
            >
              {scrollParent && !showStarter && (
                <ChatMessageList
                  chatId={currentConversationId}
                  messages={liveMessages}
                  isLoading={isLoading}
                  onEditMessage={handleEditMessage}
                  onRetryMessage={handleRetryMessage}
                  onDeleteMessage={() => {}}
                  onSaveThinkingDuration={handleSaveThinkingDuration}
                  messageRefs={messageRefs}
                  messagesEndRef={managedEndRef}
                  scrollParent={scrollParent}
                  onRegisterScrollToMessage={registerScrollToMessage}
                  shouldFollowOutput={shouldFollowOutput}
                />
              )}
              {/* managedEndRef 已由组件内部渲染，无需此处额外 div */}
            </div>
            {/* 新消息指示器 - 用户查看历史消息时有新消息到达 */}
            <NewMessageIndicator
              show={hasNewMessageWhileAway && !isInputAreaHovered}
              onClick={handleScrollToBottom}
            />

            {/*
            悬浮控件：界面右侧、垂直居中，只留一个"回到底部"大圆钮。
            顶部/底部/定位三个小图标与它功能重叠（底部就是同一个动作），且竖排后
            互相压在一起；消息导航已移到聊天头部，这里因此只保留这一个按钮。
          */}
            <div className="pointer-events-none absolute right-3 top-1/2 z-40 -translate-y-1/2">
              <div className="pointer-events-auto">
                <ScrollToBottomButton
                  show={
                    showScrollToBottom &&
                    !hasNewMessageWhileAway &&
                    !isInputAreaHovered
                  }
                  onClick={handleScrollToBottom}
                />
              </div>
            </div>
          </div>
          <div
            className={cn('bg-transparent', showStarter && starter.column)}
            onMouseEnter={() => setIsInputAreaHovered(true)}
            onMouseLeave={() => setIsInputAreaHovered(false)}
          >
            <div className={cn('mx-auto w-full', showStarter && starter.block)}>
              {showStarter && (
                <ChatEmptyState
                  setupState={setupState}
                  onStarter={(text) => setStarterSeed({ text, at: Date.now() })}
                  modelPicker={{
                    allMetadata,
                    catalogMetadata,
                    currentModelId: selectedModelId,
                    currentProviderName,
                    onModelChange: handleModelChange,
                  }}
                />
              )}
              <div hidden={showStarter && !canSend}>
                <ChatInput
                  isLoading={isLoading}
                  disabled={!canSend}
                  onSendMessage={handleSendMessage}
                  onStopGeneration={handleStopGeneration}
                  isStoppingGeneration={isStoppingGeneration}
                  onImageUpload={handleImageUpload}
                  onFileUpload={handleFileUpload}
                  selectedKnowledgeBaseId={selectedKnowledgeBaseId || undefined}
                  tokenCount={tokenCount}
                  editingMessage={editingMessage}
                  onCancelEdit={handleCancelEdit}
                  // 会话参数相关
                  providerName={currentProviderName}
                  modelId={selectedModelId || undefined}
                  androidPhotoHandoff={android ? photoHandoff : undefined}
                  fileHandoff={fileHandoff}
                  modelLabel={
                    allMetadata
                      ?.find((p) =>
                        p.models?.some((m) => m.name === selectedModelId),
                      )
                      ?.models?.find((m) => m.name === selectedModelId)?.label
                  }
                  onSessionParametersChange={handleSessionParametersChange}
                  conversationId={currentConversationId}
                  showStarterActions={showStarter}
                  starterSeed={starterSeed}
                />
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* 会话参数设置弹窗：统一挂载在页面层（右上角三点菜单/标签条共用） */}
      {currentProviderName && selectedModelId && currentConversationId && (
        <SessionParametersDialog
          open={sessionParametersDialogOpen}
          onOpenChange={setSessionParametersDialogOpen}
          providerName={currentProviderName}
          modelId={selectedModelId}
          modelLabel={
            allMetadata
              ?.find((p) => p.models?.some((m) => m.name === selectedModelId))
              ?.models?.find((m) => m.name === selectedModelId)?.label
          }
          conversationId={currentConversationId}
          onParametersChange={handleSessionParametersChange}
          currentParameters={currentSessionParameters}
        />
      )}
    </div>
  );
}
