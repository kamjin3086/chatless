"use client";

import React, { cloneElement, useMemo, useEffect, useState } from 'react';
import { Copy, Star, RefreshCcw, Check, Trash2, Loader2, AlertCircle } from 'lucide-react';
import { cn } from "@/lib/utils";
import { ContextMenu, createMessageMenuItems } from '@/components/ui/context-menu';
import { describeTurnError } from '@/lib/chat/turnErrorText';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useChatStore } from '@/store/chatStore';
import { useLocaleStore } from '@/store/localeStore';
import { useTranslation } from '@/i18n/useTranslation';
import { UserMessageBlock } from './UserMessageBlock';
import { useAndroidChatNavigation } from './androidChatNavigation';
import { useRunProgress } from '@/lib/mcp/agentLoop/runProgress';
import { AgentRunNotice } from './AgentRunNotice';
import { AIMessageBlock } from './AIMessageBlock';
import type { TurnRunOutcome } from '@/lib/chat/turnProcessFold';
import {
  ThinkingLevelFacts,
  hasThinkingEvidence,
} from './ThinkingLevelFacts';
import type { Message } from '@/types/chat';
import { motion } from 'framer-motion';

// Toggle for verbose internal logging. Set to true when debugging ChatMessage rendering.
const DEBUG_CHAT_MESSAGE = false;

interface ChatMessageProps {
  id: string;
  content: string;
  role: 'user' | 'assistant';
  timestamp: string;
  model?: string;
  onEdit?: (id: string) => void;
  onCopy?: (content: string) => void;
  onStar?: (id: string) => void;
  onRetry?: () => void;
  status: 'pending' | 'sending' | 'sent' | 'error' | 'loading' | 'aborted';
  thinking_duration?: number;
  thinking_start_time?: number; // 思考开始时间戳（毫秒）
  // Turn settle time (updated_at, ms). The in-memory store keeps it stale
  // during a live session, so callers that finished the run in this session
  // must have captured the real end; AIMessageBlock falls back to it on reload.
  settledAt?: number;
  onSaveThinkingDuration?: (messageId: string, duration: number) => void;
  
  // 新增的文档引用props
  documentReference?: {
    fileName: string;
    fileType: string;
    fileSize: number;
    summary: string;
  };
  contextData?: string;
  
  // 知识库引用props
  knowledgeBaseReference?: {
    id: string;
    name: string;
  };
  citations?: Message['citations'];
  images?: string[];
  segments?: Message['segments'];
  viewModel?: Message['segments_vm'];
  version_group_id?: string;
  version_index?: number;
  /** 可选：外部注入的版本切换控制（用于版本组首条顶部展示） */
  versionControls?: { current: number; total: number; onPrev: () => void; onNext: () => void } | null;
}

const formatTimestamp = (
  timestamp: string | undefined,
  yesterdayLabel: string,
): string => {
  if (!timestamp) return '';
  try {
    const d = new Date(timestamp);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const isSameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const isYesterday = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate();
    const two = (n: number) => (n < 10 ? `0${n}` : String(n));
    const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
    if (isSameDay) return hm; // 当天只显示时间
    if (isYesterday) return `${hm} ${yesterdayLabel}`;
    const md = `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const y = d.getFullYear();
    const sameYear = y === now.getFullYear();
    return sameYear ? `${hm} ${md}` : `${hm} ${y}-${md}`; // 日期显示在时间后面
  } catch {
    return '';
  }
};

function ChatMessageComponent({
  id,
  content,
  role,
  timestamp,
  model,
  onEdit,
  onCopy,
  onStar,
  onRetry,
  status,
  thinking_duration,
  thinking_start_time,
  settledAt,
  onSaveThinkingDuration,
  
  // 新增的文档引用props
  documentReference,
  contextData,
  
  // 知识库引用props
  knowledgeBaseReference,
  citations,
  images,
  segments,
  viewModel,
  version_index: _version_index,
  versionControls = null,
}: ChatMessageProps) {
  const android = Boolean(useAndroidChatNavigation());
  const [isCopied, setIsCopied] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const deleteMessage = useChatStore((s)=> s.deleteMessage);
  const locale = useLocaleStore((s) => s.locale);
  const t = useTranslation();
  
  // 🔑 检测当前消息是否处于 AgentLoop 运行状态
  const agentRun = useChatStore((s) => s.agentRuns?.[id]);
  const isAgentLoopRunning = agentRun?.running === true;
  const progressKind = useRunProgress((s) => s.entries[id]?.kind);
  // 🔑 修复界面跳动：追踪消息是否已完成过首次入场动画
  // 一旦消息已经"入场"过（有过内容），后续的追问流程不应再触发入场动画
  const hasEnteredRef = React.useRef(false);

  if (DEBUG_CHAT_MESSAGE) { /* noop */ }
  
  // 在组件挂载和更新时记录props变化
  useEffect(() => {
    if (DEBUG_CHAT_MESSAGE) { /* noop */ }
  }, [id, documentReference?.fileName, contextData, knowledgeBaseReference?.id, status, images?.length]);
  

  const isUser = role === "user";
  const isStreaming = status === 'loading';
  const isError = status === 'error';
  const isContinuation = status === 'aborted' || String(content || '').includes('[用户停止了生成]');
  const mobileRecovery = android && !isUser && (isError || isContinuation);
  const pausedNotice = status === 'aborted' && progressKind === 'paused';
  const retryLabel = t(isContinuation ? 'chatGeneration.continue' : 'chatGeneration.retry');
  // 生成期间不显示时间与模型，避免视觉抖动；完成后再显示
  const formattedTime = isStreaming
    ? ''
    : formatTimestamp(timestamp, t('chatMessage.yesterday'));

  // 🔑 修复：检测消息是否已经有实质内容（segments 或 content）
  // 如果已有内容，则标记为"已入场"，避免追问时重复触发入场动画
  const hasContent = (Array.isArray(segments) && segments.length > 0) || (content && content.length > 0);
  if (hasContent && !hasEnteredRef.current) {
    hasEnteredRef.current = true;
  }
  
  // 🔑 修复界面抖动：检测是否有正在运行的工具调用
  // 如果有工具卡片且状态为 'running'，则认为消息尚未完成，不应显示时间戳
  const hasRunningToolCall = React.useMemo(() => {
    if (!Array.isArray(segments)) return false;
    return segments.some((seg: any) => 
      seg && seg.kind === 'toolCard' && seg.status === 'running'
    );
  }, [segments]);
  
  // 只有本轮真的思考过，才在下方报档位；配置了档位不等于用了档位。
  const thoughtThisTurn = React.useMemo(
    () => hasThinkingEvidence({ segments, thinkingDuration: thinking_duration }),
    [segments, thinking_duration],
  );

  const isSettled = !isStreaming && status !== 'sending' && status !== 'pending';
  // Outcome for the fold row, from the two sources the UI owns: the in-memory
  // agentRuns running flag (waiting_approval runs report as running; a paused
  // run ends with the persisted 'aborted' message status) and the durable
  // message status, which survives reload.
  const runOutcome: TurnRunOutcome = isAgentLoopRunning || !isSettled
    ? 'active'
    : status === 'error'
      ? 'error'
      : status === 'aborted'
        ? 'aborted'
        : 'success';
  const shouldShowTimestamp = isSettled && !hasRunningToolCall && !isAgentLoopRunning;
  const showFooter = shouldShowTimestamp && Boolean(formattedTime || (!isUser && model));
  
  // 思考中已经有自己的活动指示（思考栏的 spinner + 计时），不要再叠一个"处理中..."。
  const isThinkingActive = !isUser && (
    !!viewModel?.flags?.isThinking ||
    (Array.isArray(segments) && segments.length > 0 && (segments[segments.length - 1] as any)?.kind === 'think')
  );

  // 🔑 决定是否显示 AgentLoop 运行指示器
  // 条件：AI消息 + AgentLoop 正在运行 + 没有活跃的工具卡片 + 不在思考中
  // （同一时刻只允许一个"正在忙"的指示器）
  const shouldShowAgentLoopIndicator = !isUser && !progressKind && isAgentLoopRunning && !hasRunningToolCall && !isThinkingActive;
  
  // 仅对"正在生成/刚发送"的消息开启入场动画；历史消息不做入场动画，避免切换会话时整列表闪烁
  // 🔑 修复：如果消息已经入场过，不再触发入场动画
  const shouldAnimateEnter = !hasEnteredRef.current && (isStreaming || status === 'sending' || status === 'pending');

  // A failed turn's body is the raw transport text; map it to a readable
  // summary and keep the original behind a disclosure. Presentation only -
  // what gets persisted never changes. describeTurnError reads the locale
  // store itself; this dependency re-derives the summary on a locale switch.
  const turnError = useMemo(
    () => (isError && !isUser ? describeTurnError(content) : null),
    [isError, isUser, content, locale],
  );

  const messageContent = useMemo(() => {
    if (DEBUG_CHAT_MESSAGE) { /* noop */ }
    return isUser 
      ? <UserMessageBlock 
          id={id}
          content={content}
          documentReference={documentReference}
          contextData={contextData}
          knowledgeBaseReference={knowledgeBaseReference}
          images={images}
          onEdit={onEdit}
          onCopy={onCopy}
          onDelete={() => setConfirmOpen(true)}
        /> 
      : <AIMessageBlock 
          content={content}
          isStreaming={isStreaming}
          thinkingDuration={thinking_duration}
          thinking_start_time={thinking_start_time}
          id={id}
          // 关键：把上层透传的 segments 优先交给 AIMessageBlock 做段驱动渲染（包含 think 段）
          segments={Array.isArray(segments) ? (segments as any) : undefined}
          citations={citations}
          viewModel={viewModel as any}
          onStreamingComplete={(duration) => {
            if (onSaveThinkingDuration) {
              onSaveThinkingDuration(id, duration);
            }
          }}
          runOutcome={runOutcome}
          turnStartAt={new Date(timestamp).getTime()}
          turnEndAt={settledAt}
        />;
  }, [isUser, id, content, documentReference?.fileName, contextData, knowledgeBaseReference?.id, citations, images?.length, onEdit, onCopy, isStreaming, thinking_duration, thinking_start_time, settledAt, onSaveThinkingDuration, segments, viewModel, runOutcome]);

  // ⚠️ 【Fallback机制】：优先使用 segments，仅在 segments 为空时使用 content
  // 
  // 设计原则：
  // 1. segments 是真实渲染内容的来源（由FSM驱动）
  // 2. content 作为fallback，兼容旧数据或异常情况
  // 
  // 注意：
  // - 正常情况下应该总是有 segments
  // - 如果频繁触发 content fallback，说明 segments 生成有问题
  // - content 可能包含工具调用指令，不应直接用于UI显示
  const copyVisibleText = useMemo(() => {
    try {
      if (Array.isArray(segments) && segments.length > 0) {
        const text = segments
          .filter((s: any) => s && s.kind === 'text' && typeof s.text === 'string')
          .map((s: any) => s.text)
          .join('');
        if (text && text.trim().length > 0) return text;
      }
    } catch { /* noop */ }
    // Fallback：仅在 segments 为空或出错时使用
    return content || '';
  }, [segments, content]);

  const handleCopy = async (contentToCopy: string) => {
    try {
      if (onCopy) {
        onCopy(contentToCopy);
      } else {
        await navigator.clipboard.writeText(contentToCopy);
      }
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    } catch (error) {
      console.error('复制失败:', error);
    }
  };

  return (
    <div
      className={cn(
        "flex chat-transition group mt-2 mb-2 relative w-full min-w-0 focus-within:outline-none",
        isUser
          ? "flex-row-reverse justify-start max-w-[min(85%,var(--chat-content-max))] ml-auto"
          : "max-w-[min(100%,var(--chat-content-max))]"
      )}
      tabIndex={-1}
    >
      {/* 头像隐藏 */}
      {/* <div className="w-8 shrink-0"></div> */}
 
      {/* 消息内容 */}
      <div className={cn(
        "flex flex-col min-w-0 max-w-full",
        !isUser && "flex-1",
        isUser ? "items-end" : "items-start"
      )}>
        <ContextMenu
          menuItems={createMessageMenuItems(
            locale,
            id,
            content,
            !isUser,
            onCopy || ((c) => { void c; }),
            isUser ? onEdit : undefined,
            !isUser ? onRetry : undefined,
            onStar,
            () => setConfirmOpen(true)
          )}
        >
          <motion.div
            initial={shouldAnimateEnter ? { opacity: 0, scale: 0.98 } : false}
            animate={{ opacity: 1, scale: 1 }}
            transition={{
              duration: 0.15
            }}
          >
            <div className={cn(
              isUser ? "max-w-full min-w-0" : "w-full max-w-full min-w-0",
              isUser
                ? "px-2.5 py-1.5 text-[14px] leading-[1.4] rounded-lg bg-blue-50/60 dark:bg-slate-800/40"
                : cn(
                    "px-2 py-1.5 rounded-lg",
                    isError && "border border-red-200/80 dark:border-red-800/60 bg-red-50/40 dark:bg-red-950/20"
                  )
            )}>
              {isError && !isUser && (
                <div className="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 mb-2 font-medium">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{t('chatGeneration.failed')}</span>
                </div>
              )}
              {turnError ? (
                <div>
                  {/* The summary replaces the raw text as the body; the block
                      still owns the turn fold row and the outcome wiring. */}
                  {cloneElement(
                    messageContent as React.ReactElement<Record<string, unknown>>,
                    { content: turnError.summary },
                  )}
                  {turnError.detail && (
                    <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      {turnError.detail}
                    </p>
                  )}
                  {turnError.raw && (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-xs text-slate-500 transition-colors hover:text-slate-600 dark:text-slate-400 dark:hover:text-slate-300">
                        {t('chatMessage.details')}
                      </summary>
                      <pre className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-xs text-slate-500 dark:text-slate-400">
                        {turnError.raw}
                      </pre>
                    </details>
                  )}
                </div>
              ) : (
                messageContent
              )}
              {!isUser && <AgentRunNotice id={id} onContinue={status === 'aborted' ? onRetry : undefined} />}
            </div>
          </motion.div>
        </ContextMenu>

        {/* 删除确认对话框 */}
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('chatMessage.deleteTitle')}</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div>{t('chatMessage.deleteDescription')}</div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('chatMessage.cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={() => { setConfirmOpen(false); try { void deleteMessage(id); } catch { /* noop */ } }}>
                {t('chatMessage.delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
 
        {/* AgentLoop 运行指示器：当 loop 运行中且没有工具卡片运行时显示 */}
        {shouldShowAgentLoopIndicator && (
          <div className="flex items-center gap-1.5 text-[11px] text-blue-500 dark:text-blue-400 ml-1 mt-1.5 self-start">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span className="animate-pulse">{t('chatMessage.processing')}</span>
          </div>
        )}

        {/* 错误态常驻重试入口 */}
        {!isUser && onRetry && !pausedNotice && (mobileRecovery ? !isAgentLoopRunning && !showFooter : isError && !shouldShowTimestamp) && (
          <div className="flex items-center gap-2 ml-1 mt-1.5 self-start">
            <button
              onClick={onRetry}
              type="button"
              className={cn('inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md focus-visible:ring-2',
                android && 'min-h-11 min-w-11 text-sm',
                isError ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30' : 'text-blue-600 dark:text-blue-400')}
              aria-label={t(isContinuation ? 'chatGeneration.continueLabel' : 'chatGeneration.retryLabel')}
            >
              <RefreshCcw className="w-3 h-3" />
              {retryLabel}
            </button>
          </div>
        )}

        {/* 元数据与操作：默认隐身，hover / 焦点时出现一次 */}
        {showFooter && (
          <div className={cn(
            "flex items-center justify-between flex-nowrap text-[11px] text-slate-400 dark:text-slate-500 ml-1 mt-1",
            android || isError ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150",
            isUser ? "self-end" : "self-start w-full"
          )}>
            <div className="flex items-center gap-1.5 min-w-0 whitespace-nowrap overflow-hidden">
              {!isUser && model && (
                <span className="truncate max-w-[40vw]">{model}</span>
              )}
              {!isUser && model && formattedTime && (
                <span className="text-slate-300 dark:text-slate-600">·</span>
              )}
              <span className="shrink-0">{formattedTime}</span>
            </div>
            {!isUser && (
              <div className="flex items-center gap-0.5 whitespace-nowrap" data-msg-actions>
                {thoughtThisTurn && <ThinkingLevelFacts messageId={id} />}
                {onRetry && !pausedNotice && (
                  <button
                    onClick={onRetry}
                    className={cn(
                      "p-1 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50",
                      android && "flex min-h-11 min-w-11 items-center justify-center",
                      mobileRecovery && "gap-1 px-2 text-sm font-medium",
                      isError
                        ? "text-red-500 hover:text-red-600 dark:text-red-400"
                        : mobileRecovery ? "text-blue-600 dark:text-blue-400" : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                    )}
                    title={retryLabel}
                    aria-label={t(isContinuation ? 'chatGeneration.continueLabel' : 'chatGeneration.retryLabel')}
                  >
                    <RefreshCcw className="w-3 h-3" />
                    {mobileRecovery && retryLabel}
                  </button>
                )}
                <button
                  onClick={() => handleCopy(copyVisibleText)}
                  className={cn(
                    "p-1 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50",
                    isCopied
                      ? "text-emerald-500"
                      : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                  )}
                  title={isCopied ? t('chatMessage.copied') : t('chatMessage.copy')}
                  aria-label={isCopied ? t('chatMessage.copied') : t('chatMessage.copyMessage')}
                >
                  {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                </button>
                <button
                  onClick={() => setConfirmOpen(true)}
                  className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50"
                  title={t('chatMessage.delete')}
                  aria-label={t('chatMessage.deleteMessage')}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
                {onStar && (
                  <button
                    onClick={() => onStar(id)}
                    className="p-1 text-slate-400 hover:text-amber-500 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50"
                    title={t('chatMessage.star')}
                    aria-label={t('chatMessage.starMessage')}
                  >
                    <Star className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 底部版本切换器（仅AI消息 + 有版本时显示） */}
        {!isUser && versionControls && versionControls.total > 1 && (
          <div className="flex items-center justify-center mt-3 mb-1">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200/60 dark:border-slate-700/60 text-xs text-slate-600 dark:text-slate-400 select-none">
              <button
                className={cn(
                  "w-6 h-6 flex items-center justify-center rounded-full transition-all",
                  versionControls.current <= 1
                    ? "opacity-30 pointer-events-none"
                    : "hover:bg-slate-200/60 dark:hover:bg-slate-700/60 active:scale-95"
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  versionControls.onPrev();
                }}
                title={t('chatMessage.previousVersion')}
                aria-label={t('chatMessage.previousVersion')}
              >
                ‹
              </button>
              <span className="font-medium tabular-nums">
                {versionControls.current} / {versionControls.total}
              </span>
              <button
                className={cn(
                  "w-6 h-6 flex items-center justify-center rounded-full transition-all",
                  versionControls.current >= versionControls.total
                    ? "opacity-30 pointer-events-none"
                    : "hover:bg-slate-200/60 dark:hover:bg-slate-700/60 active:scale-95"
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  versionControls.onNext();
                }}
                title={t('chatMessage.nextVersion')}
                aria-label={t('chatMessage.nextVersion')}
              >
                ›
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * #214: versionControls participates in the comparison. The switcher shows current/total;
 * if the comparator ignores them, a group whose version count changes (a retry appending a
 * version) with everything else equal skips the re-render and keeps a stale "n/m".
 * Callback identity is not compared: they are new closures on every render.
 */
export function chatMessagePropsEqual(prev: ChatMessageProps, next: ChatMessageProps): boolean {
  // 仅在关键属性变化时才重渲染
  return (
    prev.id === next.id &&
    prev.role === next.role &&
    prev.status === next.status &&
    prev.content === next.content &&
    prev.model === next.model &&
    prev.timestamp === next.timestamp &&
    prev.thinking_duration === next.thinking_duration &&
    prev.thinking_start_time === next.thinking_start_time &&
    prev.settledAt === next.settledAt &&
    (prev.images?.length || 0) === (next.images?.length || 0) &&
    prev.versionControls?.current === next.versionControls?.current &&
    prev.versionControls?.total === next.versionControls?.total &&
    // 结构化段的引用地址不变时视作不变（上层保证不可变更新）
    prev.segments === next.segments &&
    prev.viewModel === next.viewModel
  );
}

export const ChatMessage = React.memo(ChatMessageComponent, chatMessagePropsEqual);
