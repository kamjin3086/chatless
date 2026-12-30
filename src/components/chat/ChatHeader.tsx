'use client';

import { useState } from 'react';
import { useChatStore } from '@/store/chatStore';
import {
  Ellipsis,
  FolderOpen,
  Layers,
  MessageSquarePlus,
  Download,
  PanelLeft,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { useConversationAttachmentStore } from '@/store/conversationAttachmentStore';
import { useTranslation } from '@/i18n/useTranslation';
import { workspaceGroupName } from '@/lib/chat/conversationGroups';
import { FileOpener } from '@/lib/utils/fileOpener';
import { revealConversationWorkspace } from '@/lib/agentWorkspace/workspaceService';
import { toast } from '@/components/ui/sonner';
import { ModelSelector } from './ModelSelector';
import { useAndroidChatNavigation } from './androidChatNavigation';
import { cn } from '@/lib/utils';
import { ProviderMetadata } from '@/lib/metadata/types';
import { DeleteConversationDialog } from './DeleteConversationDialog';
import { ConversationExportDialog } from './ConversationExportDialog';
import { useManualCompact } from './useManualCompact';
import { EditableTitle } from './EditableTitle';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useSidebar } from '@/contexts/SidebarContext';
import { PromptPill } from './PromptPill';
import { useEffect } from 'react';
import {
  getEnabledConfiguredServers,
  getConnectedServers,
  getEnabledServersForConversation,
  setEnabledServersForConversation,
} from '@/lib/mcp/chatIntegration';
import { LocateFixed } from 'lucide-react';
import { MessageNavigationMenu } from './MessageNavigationMenu';
import { ThinkingLevelSwitch } from './ThinkingLevelSwitch';
import type { Message } from '@/types/chat';
import type { ModelParameterPatch } from '@/types/model-params';

import { ConversationApprovalControl } from './ConversationApprovalControl';

interface ChatHeaderProps {
  title: string;
  tags?: string[];
  onShare?: () => void;
  onDownload?: () => void;
  onTitleChange: (newTitle: string) => void;
  onDelete: () => void;
  allMetadata: ProviderMetadata[];
  catalogMetadata: ProviderMetadata[];
  currentModelId: string | null;
  currentProviderName?: string;
  onModelChange: (newModelId: string) => void;
  isModelSelectorDisabled?: boolean;
  hideModelSelector?: boolean;
  /** Model list still loading; keeps the chooser label honest (see ModelSelectorProps.loading). */
  modelSelectorLoading?: boolean;
  tokenCount?: number;
  /** 会话参数：入口从输入框迁移到右上角三点菜单 */
  hasSessionParameters?: boolean;
  onOpenSessionParameters?: () => void;
  /** 消息导航（长会话里跳转到指定消息）；为空时不显示入口 */
  /** #100: the quick thinking switch lives beside the model selector. The session
   * bag is sparse: a field the conversation has no opinion about is absent. */
  sessionParameters?: ModelParameterPatch | null;
  onDraftChange?: (params: ModelParameterPatch) => void;
  onSessionParametersSaved?: () => void | Promise<void>;
  navigationMessages?: Message[];
  onNavigateToMessage?: (messageId: string) => void;
}

export function ChatHeader({
  title,
  tags,
  onShare,
  onDownload,
  onTitleChange,
  onDelete,
  allMetadata,
  catalogMetadata,
  currentModelId,
  currentProviderName,
  onModelChange: handleModelChange,
  isModelSelectorDisabled = false,
  hideModelSelector = false,
  modelSelectorLoading = false,
  tokenCount: _tokenCount = 0,
  hasSessionParameters,
  onOpenSessionParameters,
  sessionParameters,
  onDraftChange,
  onSessionParametersSaved,
  navigationMessages,
  onNavigateToMessage,
}: ChatHeaderProps) {
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [_mcpAll, setMcpAll] = useState<string[]>([]);
  const [_mcpConnected, setMcpConnected] = useState<string[]>([]);
  const conversationId = useChatStore((s) => s.currentConversationId);
  const {
    pending: compactPending,
    block: compactBlock,
    request: queueCompact,
  } = useManualCompact(conversationId, {
    provider: currentProviderName,
    model: currentModelId,
  });
  const directory = useConversationAttachmentStore((s) =>
    conversationId ? s.mountedDirByConversation[conversationId] : undefined,
  );
  const t = useTranslation();
  const workspaceName = directory
    ? workspaceGroupName(directory)
    : t('chatSidebar.defaultWorkspace');
  const revealWorkspace = async () => {
    if (!conversationId) return;
    try {
      if (directory) {
        if (!(await FileOpener.openDirectory(directory)))
          throw new Error('Could not reveal directory');
      } else await revealConversationWorkspace(conversationId);
    } catch {
      toast.error(t('chatSidebar.openWorkspaceFailed'));
    }
  };
  const [enabledForConv, setEnabledForConv] = useState<string[]>([]);

  const { toggleSidebar, isSidebarOpen, newConversation } = useSidebar();
  const androidNavigation = useAndroidChatNavigation();

  const handleConfirmDelete = () => {
    onDelete();
    setShowDeleteConfirm(false);
  };

  // 初始化 MCP 列表与会话选择
  useEffect(() => {
    (async () => {
      setMcpAll(await getEnabledConfiguredServers());
      setMcpConnected(await getConnectedServers());
      if (conversationId)
        setEnabledForConv(
          await getEnabledServersForConversation(conversationId),
        );
    })();
  }, [conversationId]);

  const _toggleServer = async (name: string) => {
    let next: string[];
    if (enabledForConv.includes(name))
      next = enabledForConv.filter((n) => n !== name);
    else next = [...enabledForConv, name];
    setEnabledForConv(next);
    if (conversationId)
      await setEnabledServersForConversation(conversationId, next);
  };

  return (
    <>
      <div
        className={cn(
          'app-topbar shrink-0 border-b border-slate-200/60 dark:border-white/10 flex items-center justify-between glass-surface',
          androidNavigation ? 'h-12 gap-0 px-1' : 'h-9 px-3',
        )}
      >
        {/* 左侧：侧栏开关 + 标题 */}
        <div
          className={cn(
            'flex items-center min-w-0',
            androidNavigation ? 'flex-none gap-0' : 'flex-1 gap-1',
          )}
        >
          {androidNavigation ? (
            <IconButton
              icon={PanelLeft}
              title={t('chatSidebar.toggle')}
              aria-label={t('chatSidebar.toggle')}
              className="size-11 shrink-0"
              onClick={androidNavigation.showConversations}
            />
          ) : (
            <button
              onClick={toggleSidebar}
              className="p-1.5 rounded-md hover:bg-slate-100/60 dark:hover:bg-slate-800/40 transition-colors"
              title={t('chatSidebar.toggle')}
              aria-label={t('chatSidebar.toggle')}
            >
              <PanelLeft className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            </button>
          )}

          {!androidNavigation && !isSidebarOpen && (
            <IconButton
              onClick={() => void newConversation()}
              title={t('chatSidebar.newConversation')}
              aria-label={t('chatSidebar.newConversation')}
              icon={MessageSquarePlus}
              size="sm"
            />
          )}

          {!androidNavigation && conversationId && (
            <>
              <button
                type="button"
                title={directory ?? t('chatSidebar.revealWorkspace')}
                aria-label={`${t('chatSidebar.currentWorkspace')}: ${workspaceName} · ${t('chatSidebar.revealWorkspace')}`}
                className="flex h-7 min-w-0 max-w-[min(24vw,10rem)] shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-slate-600 hover:bg-slate-500/10 focus-visible:outline-2 focus-visible:outline-sky-600 dark:text-slate-300 dark:focus-visible:outline-sky-400"
                onClick={() => void revealWorkspace()}
              >
                <FolderOpen aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">{workspaceName}</span>
              </button>
              <span
                aria-hidden="true"
                className="text-xs text-slate-500 dark:text-slate-400"
              >
                /
              </span>
            </>
          )}
          {/* The phone top bar gives the flexible center to the model selector, so
              the conversation title is not drawn here; renaming stays in the
              conversation drawer's own menu. The desktop bar keeps its title. */}
          {!androidNavigation && (
            <EditableTitle
              initialTitle={title}
              onTitleChange={onTitleChange}
              className="text-[13px] font-medium text-slate-600 dark:text-slate-300 ml-0.5 min-w-0 max-w-[min(40vw,20rem)]"
              inputClassName="text-[13px]"
            />
          )}

          {!androidNavigation &&
            tags?.map((tag, index) => (
              <span
                key={index}
                className="text-[10px] text-slate-500 dark:text-slate-400 px-1.5 py-0.5 bg-slate-100/60 dark:bg-slate-800/40 rounded-md hidden sm:inline"
              >
                {tag}
              </span>
            ))}
          {!androidNavigation && (
            <div className="flex-1 h-8 min-w-2" data-tauri-drag-region />
          )}
        </div>

        {/* 右侧：模型选择为主控件，按名称向左撑开。两端都允许收缩，窄屏上
            模型名优先拿到空间，控件只占稳定的触控尺寸。 */}
        <div
          className={cn(
            'flex items-center gap-0.5 min-w-0',
            androidNavigation &&
              'flex-1 justify-end gap-0 [&_button:not([data-model-trigger])]:min-h-11 [&_button:not([data-model-trigger])]:min-w-11 [&_button:not([data-model-trigger])]:shrink-0',
          )}
        >
          {!hideModelSelector && (
            <ModelSelector
              allMetadata={allMetadata}
              catalogMetadata={catalogMetadata}
              currentModelId={currentModelId}
              currentProviderName={currentProviderName}
              onModelChange={handleModelChange}
              disabled={isModelSelectorDisabled}
              loading={modelSelectorLoading}
            />
          )}

          <ThinkingLevelSwitch
            mobile={!!androidNavigation}
            onDraftChange={onDraftChange}
            provider={currentProviderName || ''}
            modelId={currentModelId}
            conversationId={conversationId || ''}
            sessionParameters={sessionParameters}
            onSessionParametersSaved={onSessionParametersSaved}
            disabled={isModelSelectorDisabled || !currentProviderName}
          />

          <PromptPill />
          {conversationId && (
            <ConversationApprovalControl
              key={conversationId}
              conversationId={conversationId}
            />
          )}

          {/* 消息导航：长会话里跳转到指定消息。放在头部而不是悬浮在消息上，避免遮挡内容 */}
          {onNavigateToMessage &&
            !androidNavigation &&
            (navigationMessages?.length || 0) >= 2 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    className="p-1.5 rounded-md hover:bg-slate-100/60 dark:hover:bg-slate-800/40 transition-colors"
                    title={t('chatUi.messageNavigation')}
                    aria-label={t('chatUi.messageNavigation')}
                  >
                    <LocateFixed className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  </button>
                </DropdownMenuTrigger>
                <MessageNavigationMenu
                  messages={navigationMessages || []}
                  onNavigateToMessage={onNavigateToMessage}
                  onClose={() => {}}
                />
              </DropdownMenu>
            )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className={cn(
                  'p-1.5 rounded-md hover:bg-slate-100/60 dark:hover:bg-slate-800/40 transition-colors',
                  androidNavigation &&
                    'flex size-11 items-center justify-center rounded-xl',
                )}
                title={t('conversation.moreActions')}
                aria-label={t('conversation.moreActions')}
              >
                <Ellipsis className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={androidNavigation ? 8 : 4}
              collisionPadding={androidNavigation ? 12 : 4}
              data-conversation-actions={
                androidNavigation ? 'mobile' : undefined
              }
              className={cn(
                androidNavigation
                  ? 'opaque-surface w-60 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-slate-200/80 p-1.5 text-sm shadow-xl dark:border-white/10 dark:bg-slate-900'
                  : 'w-36 text-xs',
              )}
            >
              {!androidNavigation && (
                <>
                  <DropdownMenuItem
                    onSelect={() => void newConversation()}
                    className="text-xs"
                  >
                    {t('chatSidebar.newConversation')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={onShare} className="text-xs">
                    {t('chatUi.share')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={onDownload} className="text-xs">
                    {t('conversation.export')}
                  </DropdownMenuItem>
                </>
              )}
              {androidNavigation && conversationId && (
                <DropdownMenuItem
                  onSelect={() => setShowExportDialog(true)}
                  className="min-h-12 gap-3 rounded-xl px-3 text-sm"
                >
                  <Download className="size-4 text-slate-500 dark:text-slate-400" />
                  <span>{t('conversation.export')}</span>
                </DropdownMenuItem>
              )}
              {androidNavigation && conversationId && (
                <DropdownMenuItem
                  disabled={compactPending || Boolean(compactBlock)}
                  onSelect={queueCompact}
                  className="min-h-12 gap-3 rounded-xl px-3 text-sm"
                >
                  <Layers className="size-4 text-slate-500 dark:text-slate-400" />
                  <span>{t('agentProgress.compact')}</span>
                  {compactPending && (
                    <span className="ml-auto size-1.5 rounded-full bg-sky-500" />
                  )}
                </DropdownMenuItem>
              )}
              {onOpenSessionParameters && (
                <>
                  <DropdownMenuSeparator
                    className={cn(androidNavigation && 'my-1.5')}
                  />
                  <DropdownMenuItem
                    onSelect={onOpenSessionParameters}
                    className={cn(
                      androidNavigation
                        ? 'min-h-12 gap-3 rounded-xl px-3 text-sm'
                        : 'text-xs',
                    )}
                  >
                    <SlidersHorizontal
                      className={cn(
                        androidNavigation
                          ? 'size-4 text-slate-500 dark:text-slate-400'
                          : 'w-3 h-3 mr-1.5',
                      )}
                    />
                    <span>{t('chatUi.parameters')}</span>
                    {hasSessionParameters && (
                      <span
                        className={cn(
                          'ml-auto rounded-full bg-sky-500',
                          androidNavigation
                            ? 'size-1.5'
                            : 'text-[9px] text-slate-400',
                        )}
                      >
                        {androidNavigation ? null : '·'}
                      </span>
                    )}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator
                className={cn(androidNavigation && 'my-1.5')}
              />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setShowDeleteConfirm(true)}
                className={cn(
                  androidNavigation
                    ? 'min-h-12 gap-3 rounded-xl px-3 text-sm'
                    : 'text-xs',
                )}
              >
                {androidNavigation && <Trash2 className="size-4" />}
                <span>{t('conversation.delete')}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {androidNavigation && conversationId && (
        <ConversationExportDialog
          open={showExportDialog}
          onOpenChange={setShowExportDialog}
          conversationId={conversationId}
          title={title}
        />
      )}

      <DeleteConversationDialog
        isOpen={showDeleteConfirm}
        onOpenChange={setShowDeleteConfirm}
        onConfirm={handleConfirmDelete}
        conversation={{ title } as any}
      />
    </>
  );
}
