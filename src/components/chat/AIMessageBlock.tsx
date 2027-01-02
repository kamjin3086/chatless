"use client";

import { useEffect, useRef, useState, useMemo } from 'react';
import { MessageTextContent } from './MessageTextContent';
import { ThinkingBar, formatDuration } from '@/components/chat/ThinkingBar';
// MessageStreamParser 已移除
import FoldingLoader from '../ui/FoldingLoader';
import { ToolCallGroup } from '@/components/chat/ToolCallGroup';
import { filterToolCallContent } from '@/lib/chat/segments';
import {
  turnProcessFoldDelayMs,
  turnProcessFoldAction,
  turnProcessInitialOpen,
  type TurnRunOutcome,
} from '@/lib/chat/turnProcessFold';
import { useRunSettingsSnapshot } from '@/hooks/useRunSettingsSnapshot';
// 采用成熟图片查看组件：yet-another-react-lightbox（需安装依赖）
// pnpm add yet-another-react-lightbox yet-another-react-lightbox/plugins/zoom yet-another-react-lightbox/plugins/fullscreen yet-another-react-lightbox/plugins/rotate yet-another-react-lightbox/plugins/download
import Lightbox from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
// 顶部下载改用自定义按钮 + downloadService
import 'yet-another-react-lightbox/styles.css';
import { downloadService } from '@/lib/utils/downloadService';
import { Download as DownloadIcon, Maximize2, Copy as CopyIcon, ChevronRight } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { extractFileChangesFromToolCards } from '@/lib/chat/extractFileChangesFromToolCards';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import { FileOpener } from '@/lib/utils/fileOpener';
import { resolveAliasPath } from '@/lib/filesystemAllowlist/displayPathAliases';
import { extractThinkAndRegular, splitThinkFromMarkdown } from '@/lib/markdown/splitThinkTags';
import { FileHistoryPopover } from '@/components/chat/FileHistoryPopover';

interface AIMessageBlockProps {
  content: string;
  isStreaming: boolean;
  thinkingDuration?: number;
  thinking_start_time?: number; // 思考开始时间戳（毫秒）
  onStreamingComplete?: (duration: number) => void;
  id?: string; // for inline retry in ToolCallCard
  // 优先渲染结构化段（阶段B最小适配）
  segments?: Array<
    | { kind: 'text'; text: string }
    | { kind: 'think'; text: string }
    | { kind: 'image'; mimeType: string; data: string }
    | { kind: 'toolCard'; id: string; server: string; tool: string; args?: Record<string, unknown>; status: 'running' | 'success' | 'error' | 'pending_auth' | 'stopped'; resultPreview?: string; errorMessage?: string; schemaHint?: string; messageId: string }
  >;
  citations?: import('@/lib/rag/evidenceTypes').Citation[];
  /**
   * Outcome of the run behind this message. Drives the turn-process fold:
   * only a confirmed success folds; error/aborted/waiting stay open, on
   * reload too. Defaults to active-while-streaming, success-otherwise.
   */
  runOutcome?: TurnRunOutcome;
  /**
   * Wall-clock start of the turn (the message's created_at, in ms), and the
   * time the run settled (the persisted updated_at, in ms). Together they
   * feed the total-duration line on the turn-process row; both are optional
   * and a missing or implausible pair simply shows no duration.
   */
  turnStartAt?: number;
  turnEndAt?: number;
  // 只读视图模型（优先级最高）
  viewModel?: {
    items: Array<any>;
    flags: { isThinking: boolean; isComplete: boolean; hasToolCalls: boolean };
  };
}

export function AIMessageBlock({
  content,
  isStreaming,
  thinkingDuration,
  thinking_start_time,
  onStreamingComplete,
  id,
  segments,
  citations,
  viewModel,
  runOutcome,
  turnStartAt,
  turnEndAt
}: AIMessageBlockProps) {
  const t = useTranslation();
  const runSettings = useRunSettingsSnapshot();
  const [streamedState, _setStreamedState] = useState<null | {
    thinkingContent: string;
    regularContent: string;
    isThinking: boolean;
    elapsedTime: number;
    isFinished: boolean;
  }>(null);
  // 历史解析器已废弃：不再使用 MessageStreamParser，渲染完全依赖 segments。
  // const parserRef = useRef(new MessageStreamParser());
  const prevContentLength = useRef(0);
  const prevIsStreaming = useRef(isStreaming);
  const onStreamingCompleteRef = useRef(onStreamingComplete);
  
  // 统一跟踪状态变化，避免双 effect 竞争造成误触发
  useEffect(() => {
    const wasStreaming = prevIsStreaming.current;
    prevIsStreaming.current = isStreaming;
    if (wasStreaming && !isStreaming) {
      // 刚从流式结束
      prevContentLength.current = 0;
      if (streamedState && !streamedState.isFinished) {
        onStreamingCompleteRef.current?.(Math.floor(streamedState.elapsedTime / 1000));
      }
    }
  }, [isStreaming, streamedState]);
  
  // 更新ref的值
  useEffect(() => {
    onStreamingCompleteRef.current = onStreamingComplete;
  }, [onStreamingComplete]);

  // 提前解析工具调用格式：<use_mcp_tool>（推荐）或 <tool_call>（兼容）或 JSON 格式的 {"type":"tool_call",...}
  // 只在流式期间计算：非流式消息不需要这个提示，而它要对整段正文做三次扫描 + 正则。
  const hasToolCallEarly = useMemo(() =>
    isStreaming && (
      content.includes('<tool_call>') ||
      content.includes('<use_mcp_tool>') ||
      /"type"\s*:\s*"tool_call"/i.test(content)
    ),
  [content, isStreaming]);

  const historicalState = useMemo(() => {
    if (isStreaming) return null;
    

    
    const hasThinkTags = content.includes('<think>');
    const { thinkingContent, regularContent } = extractThinkAndRegular(content);
    if (!thinkingContent && !hasThinkTags) {
      return {
        regularContent: content,
        thinkingContent: '',
        elapsedTime: 0,
        isThinking: false,
        isFinished: true
      };
    }

    return {
      regularContent,
      thinkingContent,
      elapsedTime: (thinkingDuration ?? 0) * 1000,
      isThinking: false,
      isFinished: true
    };
  }, [content, isStreaming, thinkingDuration]);

  // 计算实时经过的时间 - 使用定时器避免每次渲染都调用Date.now()
  const [realTimeElapsed, setRealTimeElapsed] = useState(() => {
    if (isStreaming && thinking_start_time) {
      return Date.now() - thinking_start_time;
    }
    if (thinkingDuration && thinkingDuration > 0) {
      return thinkingDuration * 1000;
    }
    return 0;
  });

  // 用于触发think段计时器的刷新（每秒更新一次）
  const [thinkTimerTick, setThinkTimerTick] = useState(0);

  useEffect(() => {
    if (!isStreaming || !thinking_start_time) {
      // 不在流式状态或没有开始时间，使用固定值
      if (thinkingDuration && thinkingDuration > 0) {
        setRealTimeElapsed(thinkingDuration * 1000);
      }
      return;
    }

    // 流式状态下，使用定时器更新
    const updateElapsed = () => {
      setRealTimeElapsed(Date.now() - thinking_start_time);
    };
    
    updateElapsed(); // 立即更新一次
    const interval = setInterval(updateElapsed, 1000);
    
    return () => clearInterval(interval);
  }, [isStreaming, thinking_start_time, thinkingDuration]);

  // 每秒触发一次，用于更新正在进行中的think段的时间显示
  useEffect(() => {
    if (!isStreaming) return;
    
    const interval = setInterval(() => {
      setThinkTimerTick(prev => prev + 1);
    }, 1000);
    
    return () => clearInterval(interval);
  }, [isStreaming]);

  const state = streamedState ?? historicalState;
  


  // 检查是否没有任何内容（初始加载状态）—— segments 路径下以 segments 是否为空为准
  const hasNoContent = isStreaming && (!Array.isArray(segments) || segments.length === 0) && !content;

  // 从 segments 中提取思考内容，替代旧的 MessageStreamParser 机制
  const thinkTextFromSegments = useMemo(() => {
    const src: any[] = Array.isArray(viewModel?.items) ? (viewModel?.items) : (Array.isArray(segments) ? (segments as any[]) : []);
    let acc = '';
    for (const s of src) {
      // s 为 any，直接访问
      if (s && s.kind === 'think') acc += String(s.text || '');
    }
    return acc;
  }, [segments, viewModel?.items]);

  // 将一条 AI 消息中的多种片段（普通文本、<think> 块、工具卡片）按出现顺序混合渲染，避免"消息粘连"
  const mixedSegments = useMemo(() => {
    const src: any[] = Array.isArray(viewModel?.items) ? (viewModel?.items) : (Array.isArray(segments) ? (segments as any[]) : []);
    if (Array.isArray(src) && src.length > 0) {
      const list: Array<{ 
        type: 'card'|'think'|'text'|'image'; 
        text?: string; 
        data?: any; 
        duration?: number; 
        startTime?: number;
      }> = [];
      for (const s of src) {
        if (s && s.kind === 'toolCard') list.push({ type: 'card', data: s });
        // 保留think段，让每个think都有独立的思考栏，传递duration和startTime
        else if (s && s.kind === 'think') list.push({ 
          type: 'think', 
          text: s.text || '', 
          duration: s.duration, 
          startTime: s.startTime 
        });
        else if (s && s.kind === 'text') {
          const parts = splitThinkFromMarkdown(s.text || '');
          if (parts.length === 0) {
            list.push({ type: 'text', text: s.text || '' });
          } else {
            for (const part of parts) {
              if (part.type === 'think') list.push({ type: 'think', text: part.text });
              else list.push({ type: 'text', text: part.text });
            }
          }
        }
        else if (s && s.kind === 'image') list.push({ type: 'image', data: s });
      }
      // 调试开关，默认关闭
      try {
        const { trace } = require('@/lib/debug/Trace');
        trace('ui', id, 'mixedSegments', { 
          total: list.length, 
          cards: list.filter(s=>s.type==='card').length, 
          thinks: list.filter(s=>s.type==='think').length, 
          texts: list.filter(s=>s.type==='text').length 
        });
      } catch { /* noop */ }
      if (!isStreaming) {
        const merged: typeof list = [];
        for (const item of list) {
          const last = merged[merged.length - 1];
          if (item.type === 'think' && last?.type === 'think') {
            last.text = [last.text, item.text].filter(Boolean).join('\n');
            last.duration = last.duration || item.duration;
          } else {
            merged.push({ ...item });
          }
        }
        return merged;
      }
      return list;
    }
    if (!isStreaming && state?.thinkingContent) {
      const parts = splitThinkFromMarkdown(content || '');
      if (parts.length > 0) {
        return parts.map((part) =>
          part.type === 'think'
            ? { type: 'think' as const, text: part.text, duration: thinkingDuration }
            : { type: 'text' as const, text: part.text }
        );
      }
    }
    return [];
  }, [id, segments, viewModel?.items, isStreaming, content, state?.thinkingContent, thinkingDuration]);

  // 计算当前处于“思考中”的 think 段索引：
  // 规则：从后往前找到第一个 type==='think' 且未结束的段（duration 为 undefined/null/0 视为未结束）。
  const activeThinkIndex = useMemo(() => {
    if (!isStreaming) return -1;
    for (let i = mixedSegments.length - 1; i >= 0; i--) {
      const s: any = mixedSegments[i];
      if (s && s.type === 'think') {
        const d = s.duration;
        if (d === undefined || d === null || d === 0) return i;
        break;
      }
    }
    return -1;
  }, [mixedSegments, isStreaming]);

  // Group cards across empty placeholders only. Even a one-word reply must remain visible.
  const groupedSegments = useMemo(() => {
    const result: Array<
      | { type: 'cardGroup'; cards: any[] }
      | { type: 'single'; seg: any; idx: number }
    > = [];

    let currentCardGroup: any[] = [];

    const isBlankText = (seg: any): boolean =>
      seg.type === 'text' && !String(seg.text || '').trim();

    for (let i = 0; i < mixedSegments.length; i++) {
      const seg = mixedSegments[i];

      if (seg.type === 'card') {
        currentCardGroup.push(seg.data);
      } else if (currentCardGroup.length > 0 && isBlankText(seg)) {
        continue;
      } else {
        if (currentCardGroup.length > 0) {
          result.push({ type: 'cardGroup', cards: currentCardGroup });
          currentCardGroup = [];
        }
        result.push({ type: 'single', seg, idx: i });
      }
    }

    // 处理末尾的卡片组
    if (currentCardGroup.length > 0) {
      result.push({ type: 'cardGroup', cards: currentCardGroup });
    }

    return result;
  }, [mixedSegments]);

  // Turn-level summary row: fold this turn's intermediate process (tool cards +
  // think segments) behind one row; every card/bar remains individually
  // expandable inside. Text and image segments stay outside the fold.
  const intermediate = useMemo(() => {
    const hidden = new Set<number>();
    let tools = 0;
    let failures = 0;
    let thinkSeconds = 0;
    groupedSegments.forEach((group, gIdx) => {
      if (group.type === 'cardGroup') {
        tools += group.cards.length;
        for (const card of group.cards) if (card.status === 'error') failures++;
        hidden.add(gIdx);
        return;
      }
      if (group.seg?.type === 'think') {
        const d = Number(group.seg.duration);
        // Floor per segment, matching ThinkingBar's formatDuration, so the
        // summary never shows a duration its bars would not.
        if (Number.isFinite(d) && d > 0) thinkSeconds += Math.floor(d);
        hidden.add(gIdx);
      }
    });
    // A lone think segment with no tools is the whole process: render its
    // single expandable ThinkingBar directly instead of wrapping it in a
    // summary row that would duplicate the same duration.
    if (tools === 0 && hidden.size === 1) hidden.clear();
    return { hidden, tools, failures, thinkSeconds };
  }, [groupedSegments]);

  // Open while the turn is still streaming so progress stays visible; fold once
  // the reply completes, after a settle window. A resumed stream (in-place retry
  // after completion) re-opens the row too, unless the reader has taken manual
  // control of it. The settle window is what stops the row from jumping between
  // the two states: a fold that fires the instant the stream ends snaps shut
  // mid-read, and any late resume opens it again.
  // The fold row is outcome-driven, not just stream-driven: a run that ended
  // in error, was aborted or is parked waiting keeps its process row open so
  // the reader sees what happened. Only a confirmed success folds.
  const outcome: TurnRunOutcome = runOutcome ?? (isStreaming ? 'active' : 'success');
  const runActive = isStreaming || outcome === 'active' || outcome === 'waiting';
  const [turnProcessOpen, setTurnProcessOpen] = useState(() =>
    turnProcessInitialOpen(isStreaming, outcome),
  );
  const [turnProcessManual, setTurnProcessManual] = useState(false);
  const wasActiveRef = useRef(runActive);
  const foldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const was = wasActiveRef.current;
    wasActiveRef.current = runActive;
    // Any transition cancels a pending fold: a resume, a manual toggle or a
    // re-run all mean the row's state is now decided by something else.
    if (foldTimerRef.current !== null) {
      clearTimeout(foldTimerRef.current);
      foldTimerRef.current = null;
    }
    const action = turnProcessFoldAction(was, runActive, turnProcessManual, outcome);
    if (action === 'fold-soon') {
      foldTimerRef.current = setTimeout(() => {
        foldTimerRef.current = null;
        setTurnProcessOpen(false);
      }, turnProcessFoldDelayMs(runSettings.processFoldDelayMs));
    } else if (action === 'open') {
      setTurnProcessOpen(true);
    }
  }, [runActive, outcome, turnProcessManual]);
  useEffect(
    () => () => {
      if (foldTimerRef.current !== null) clearTimeout(foldTimerRef.current);
    },
    [],
  );

  // Wall-clock end of this turn, captured the moment the run becomes terminal.
  // The persisted updated_at only refreshes on reload - the in-memory store
  // leaves it stale during a live session - so a run finishing in this session
  // needs its end captured here. Only a run this instance watched go active
  // captures one: a message already settled at mount keeps the persisted
  // updated_at, since capturing Date.now() there would stretch the duration by
  // however long the conversation sat idle. The ref holds the capture; the
  // state mirror re-renders the summary, because writing a ref alone does not.
  const settleAtRef = useRef<number | null>(null);
  const [settledAt, setSettledAt] = useState<number | null>(null);
  const wasRunActiveRef = useRef(runActive);
  useEffect(() => {
    const was = wasRunActiveRef.current;
    wasRunActiveRef.current = runActive;
    if (runActive) {
      // Regenerate or continue starts a new attempt: forget the old settle time.
      if (settleAtRef.current !== null) {
        settleAtRef.current = null;
        setSettledAt(null);
      }
      return;
    }
    if (was && settleAtRef.current === null) {
      settleAtRef.current = Date.now();
      setSettledAt(settleAtRef.current);
    }
  }, [runActive]);

  // Total wall-clock duration of the turn (thinking, tool rounds and retries
  // included), shown on the process row whether it is open or folded. Hidden
  // while the run is still active or parked - the total is not final yet -
  // and for implausible spans (missing, non-positive or out of a 1 s - 24 h
  // window), which usually mean a stale or corrupt timestamp.
  const turnDurationLabel = useMemo(() => {
    if (runActive) return null;
    const end = settleAtRef.current ?? turnEndAt;
    const start = turnStartAt;
    if (start === undefined || end === undefined) return null;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    const ms = end - start;
    if (ms < 1000 || ms > 24 * 3600_000) return null;
    return t('chatMessage.turnDuration').replace(
      '{duration}',
      formatDuration(Math.floor(ms / 1000), t),
    );
  }, [runActive, turnStartAt, turnEndAt, settledAt, t]);

  const turnProcessSummary = useMemo(() => {
    const seconds = intermediate.thinkSeconds > 0
      ? intermediate.thinkSeconds
      : thinkingDuration && thinkingDuration > 0 ? Math.floor(thinkingDuration) : 0;
    const parts: string[] = [];
    if (intermediate.tools > 0) {
      parts.push(t('chatMessage.turnToolCount').replace('{count}', String(intermediate.tools)));
    }
    if (seconds > 0) {
      parts.push(t('chatMessage.turnThinkDuration').replace('{duration}', formatDuration(seconds, t)));
    }
    return parts.length > 0 ? parts.join(' · ') : t('chatMessage.turnProcess');
  }, [intermediate, thinkingDuration, t]);

  // 将所有图片段聚合，避免把长段文本割裂
  const images = useMemo(() => {
    const src: any[] = Array.isArray(viewModel?.items) ? (viewModel?.items) : (Array.isArray(segments) ? (segments as any[]) : []);
    const out: Array<{ src: string; filename: string }> = [];
    src.forEach((s: any, idx: number) => {
      if (s && s.kind === 'image') {
        const url = `data:${s.mimeType};base64,${s.data}`;
        out.push({ src: url, filename: `image-${(id||'msg')}-${idx}.png` });
      }
    });
    return out;
  }, [segments, viewModel?.items, id]);

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  // 从工具卡片埋点中提取“本次会话改动的文件/目录”，用于稳定展示（不改 LLM 文本）
  const fileChanges = useMemo(() => {
    const src: any[] = Array.isArray(viewModel?.items)
      ? (viewModel?.items as any[])
      : (Array.isArray(segments) ? (segments as any[]) : []);
    const raw = extractFileChangesFromToolCards(src);
    // 将 @WorkDir/@Alias 解析成绝对路径后再用于展示/去重（避免 alias 与绝对路径重复显示）
    const resolved = raw
      .map((c) => ({
        ...c,
        path: resolveAliasPath({ path: c.path, messageId: id }),
      }))
      .filter((c) => !!c.path);
    // 以“路径”为唯一键去重（忽略 op），避免同一目录被 args/resultPreview/alias 重复带出
    const seen = new Set<string>();
    const uniq: typeof resolved = [];
    for (const c of resolved) {
      const key = String(c.path || '').trim().replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
      if (!key) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      uniq.push(c);
    }
    return uniq;
  }, [segments, viewModel?.items, id]);

  const basename = (p: string): string => {
    const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/g, '');
    const i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  };

  const openPathSafe = async (path: string) => {
    try {
      // 对于文件直接打开；对目录也能打开
      await FileOpener.openDirectory(path);
    } catch (e) {
      toast.error(t('chatMessage.openFailed'), {
        description: e instanceof Error ? e.message : String(e),
      });
    }
  };

  return (
    <div className="ai-markdown-container group w-full max-w-full min-w-0">
   
      {/* 初始加载状态 - 当AI还没有任何响应时显示 */}
      {/* 暂时不再使用，已被正在处理的loading代替 */}
      {/* {hasNoContent && (
        <div key="loader-waiting" className="flex items-center gap-3 py-2">
          <div className="flex items-center gap-2">
            <FoldingLoader size={22} />
          </div>
          <span className="text-xs italic text-slate-500 dark:text-slate-400">等待响应...</span>
        </div>
      )} */}

      {/* 思考进度条：仅在没有结构化segments时显示全局思考栏（兼容旧消息） */}
      {/* 修复：只有在真正有思考内容时才显示思考栏，避免误将普通消息识别为思考过程 */}
      <AnimatePresence initial={false}>
        {/*
         * Opacity only. An animated height (or `layout`) on this wrapper re-measures the bar on
         * every streamed token, so each growth became a 180 ms bounce - the "it jumps while
         * thinking" report. The preview row keeps a stable line; nothing here animates height.
         */}
        {(mixedSegments.length === 0) && (
          (!!viewModel && viewModel.flags?.isThinking) || 
          (!!thinkTextFromSegments && thinkTextFromSegments.trim().length > 0) || 
          (!!state && !!state.thinkingContent && state.thinkingContent.trim().length > 0)
        ) && (
          <motion.div
            key="global-thinking"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
          >
            <ThinkingBar
              thinkingContent={thinkTextFromSegments || state?.thinkingContent || ''}
              // 将毫秒转换为秒
              durationSeconds={Math.floor(realTimeElapsed / 1000)}
              // 仅在"流式进行中"或显式标记为思考中时显示活跃态
              isActive={ (viewModel?.flags?.isThinking !== undefined) ? !!viewModel?.flags?.isThinking : !!isStreaming }
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* 消息内容（使用分组渲染，连续工具卡片会折叠） */}
      {(mixedSegments.length > 0) && (
        <div className="relative min-w-0 max-w-full w-full">
          {groupedSegments.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {intermediate.hidden.size > 0 && (
                <button
                  type="button"
                  data-turn-process
                  aria-expanded={turnProcessOpen}
                  onClick={() => { setTurnProcessManual(true); setTurnProcessOpen((v) => !v); }}
                  className="inline-flex w-fit max-w-full items-center gap-1 rounded-md px-1 py-0.5 text-left text-xs text-slate-500 transition-colors hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-sky-600 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  <ChevronRight className={`size-3 shrink-0 transition-transform ${turnProcessOpen ? 'rotate-90' : ''}`} aria-hidden="true" />
                  <span className="min-w-0 truncate">{turnProcessSummary}</span>
                  {intermediate.failures > 0 && (
                    <span className="shrink-0 text-slate-400 dark:text-slate-500">
                      · {t('chatMessage.turnToolFailures').replace('{count}', String(intermediate.failures))}
                    </span>
                  )}
                  {turnDurationLabel !== null && (
                    <span className="shrink-0 text-slate-500 dark:text-slate-400">
                      · {turnDurationLabel}
                    </span>
                  )}
                </button>
              )}
              {groupedSegments.map((group, gIdx) => {
                // Collapsed: the row hides tool calls and think segments for the
                // whole turn; reply text and images stay visible.
                if (!turnProcessOpen && intermediate.hidden.has(gIdx)) return null;
                // 渲染工具卡片组（连续的卡片会被分组折叠）
                if (group.type === 'cardGroup') {
                  return (
                    <div key={`card-group-${gIdx}`}>
                      <ToolCallGroup cards={group.cards} isStreaming={isStreaming} />
                    </div>
                  );
                }

                // 渲染单个非卡片段
                const seg = group.seg;
                const idx = group.idx;

                // 独立渲染每个 think 段的思考栏
                if (seg.type === 'think') {
                  // 是否为当前活跃的思考段：仅由activeThinkIndex决定，避免全局标志干扰
                  const isCurrentThinking = idx === activeThinkIndex;
                  
                  // 已结束的思考段禁止用 startTime 推算到现在，否则历史消息会显示成几百小时
                  let durationSeconds = 0;
                  if (seg.duration !== undefined && seg.duration !== null && seg.duration > 0) {
                    durationSeconds = seg.duration;
                  } else if (isStreaming && isCurrentThinking && seg.startTime) {
                    const _ = thinkTimerTick;
                    durationSeconds = Math.max(0, Math.floor((Date.now() - seg.startTime) / 1000));
                  } else if (thinkingDuration && thinkingDuration > 0) {
                    durationSeconds = thinkingDuration;
                  }
                  
                  return (
                    <div key={`think-${idx}`}>
                      <ThinkingBar
                        thinkingContent={seg.text || ''}
                        durationSeconds={durationSeconds}
                        isActive={isCurrentThinking}
                      />
                    </div>
                  );
                }
                if (seg.type === 'image') {
                  const img = seg.data as { mimeType: string; data: string };
                  const src = `data:${img.mimeType};base64,${img.data}`;
                  const prevGroup = gIdx > 0 ? groupedSegments[gIdx - 1] : null;
                  const needSoftDivider = prevGroup?.type === 'cardGroup';
                  const i = Math.max(0, images.findIndex((x)=>x.src===src));
                  return (
                    <div key={`img-inline-${idx}`} className={needSoftDivider ? 'pt-2 border-t border-dashed border-slate-200/60 dark:border-slate-700/60' : undefined}>
                      <div className="relative inline-block group">
                        <img
                          src={src}
                          alt={t('chatMessage.imageAlt')}
                          className="max-w-[50vw] max-h-[50vh] w-auto h-auto object-contain rounded-md border border-slate-200/60 dark:border-slate-700/60"
                          onClick={() => { setLightboxIndex(i); setLightboxOpen(true); }}
                          onDoubleClick={() => { setLightboxIndex(i); setLightboxOpen(true); }}
                        />
                        <div className="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center gap-1 bg-white/90 dark:bg-slate-900/70 backdrop-blur-md px-1.5 py-1 rounded-full shadow-sm ring-1 ring-slate-200/60 dark:ring-slate-700/60">
                          <button
                            className="p-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
                            onClick={() => { setLightboxIndex(i); setLightboxOpen(true); }}
                            title={t('chatMessage.view')}
                            aria-label={t('chatMessage.view')}
                          >
                            <Maximize2 size={16} className="text-slate-800 dark:text-slate-200" />
                          </button>
                          <button
                            className="p-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
                            onClick={async () => {
                              try {
                                const res = await fetch(src);
                                const blob = await res.blob();
                                await downloadService.downloadFile(`image-${(id||'msg')}-${idx}.png`, blob, blob.type);
                              } catch { /* noop */ }
                            }}
                            title={t('chatMessage.download')}
                            aria-label={t('chatMessage.download')}
                          >
                            <DownloadIcon size={16} className="text-slate-800 dark:text-slate-200" />
                          </button>
                          <button
                            className="p-1 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
                            onClick={async () => {
                              try {
                                const res = await fetch(src);
                                const blob = await res.blob();
                                const item = new (window as any).ClipboardItem({ [blob.type]: blob });
                                await (navigator as any).clipboard.write([item]);
                              } catch { /* noop */ }
                            }}
                            title={t('chatMessage.copyToClipboard')}
                            aria-label={t('chatMessage.copyToClipboard')}
                          >
                            <CopyIcon size={16} className="text-slate-800 dark:text-slate-200" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }
                // 渲染文本段落 - 跳过空内容
                const textContent = seg.text || '';
                if (!textContent.trim()) {
                  return null; // 不渲染空的文本段落
                }
                const prevGroup = gIdx > 0 ? groupedSegments[gIdx - 1] : null;
                const needSoftDivider = prevGroup?.type === 'cardGroup';
                return (
                  <div key={`md-wrap-${idx}`} className={needSoftDivider ? 'pt-2 border-t border-dashed border-slate-200/50 dark:border-slate-700/50' : undefined}>
                    <div className="markdown-content-area" data-slot="assistant-answer">
                      <MessageTextContent text={textContent} isStreaming={isStreaming} citations={citations} />
                    </div>
                  </div>
                );
              })}
              {(() => {
                // 兜底：当 segments 中没有任何 text 段时，使用 regularContent/content 进行一次性渲染
                // 注意：这里的fallback主要用于向后兼容，正常流式应该都通过segments渲染
                const hasTextSegment = mixedSegments.some(s => s.type === 'text' && (s.text || '').trim().length > 0);
                const fallbackText = (state?.regularContent || content || '').trim();
                const fallbackTextCleaned = filterToolCallContent(fallbackText)
                  .replaceAll('</think>', '')
                  .replaceAll('<think>', '');
                if (!hasTextSegment && fallbackText.length > 0) {
                  return (
                    <div key="md-fallback" className="pt-2 border-t border-dashed border-slate-200/50 dark:border-slate-700/50">
                      <div className="markdown-content-area" data-slot="assistant-answer">
                        <MessageTextContent text={fallbackTextCleaned} isStreaming={isStreaming} citations={citations} />
                      </div>
                    </div>
                  );
                }
                return null;
              })()}
            </div>
          ) : null}
          {/* MCP调用识别阶段：检测到（或抑制阀已识别到）工具调用但卡片尚未出现时显示加载动画 */}
          {isStreaming && (hasToolCallEarly || !!(viewModel as any)?.flags?.isToolDetecting) && mixedSegments.filter(s => s.type === 'card').length === 0 && (
            <div key="loader-tool-detecting" className="flex items-center gap-3 py-2">
              <div className="flex items-center gap-2">
                <FoldingLoader key="loader-tool" size={22} />
              </div>
              <span className="text-xs italic text-slate-500 dark:text-slate-400">
                {t('chatMessage.detectingToolCall')}
              </span>
            </div>
          )}
          {/* 思考结束到卡片出现的过渡期占位：当仍在流式但暂无任何片段时显示 */}
          {isStreaming && !hasNoContent && !hasToolCallEarly && mixedSegments.length === 0 && (
            <div key="loader-preparing" className="flex items-center gap-3 py-2">
              <div className="flex items-center gap-2">
                <FoldingLoader key="loader-reply" size={22} />
              </div>
              <span className="text-xs italic text-slate-500 dark:text-slate-400">
                {t('chatMessage.preparingReply')}
              </span>
            </div>
          )}
          {/* 悬浮显示字数 */}
          {/* <div className="absolute -right-2 -top-2 opacity-0 group-hover:opacity-100 transition-opacity duration-150 text-[11px] text-slate-400 bg-slate-50/80 dark:bg-slate-800/60 backdrop-blur px-1.5 py-0.5 rounded-md select-none pointer-events-none">
            {(() => {
              const text = state?.regularContent || '';
              return `字数: ${text.replace(/\s+/g,'').length}`;
            })()}
          </div> */}
        </div>
      )}

      {/* 当没有任何结构化片段时，回退为渲染纯正文（兼容非流式RAG或历史消息） */}
      {(mixedSegments.length === 0) && !!(state?.regularContent || content) && (
        <div className="relative min-w-0 max-w-full w-full markdown-content-area" data-slot="assistant-answer">
          <MessageTextContent text={filterToolCallContent((state?.regularContent || content))} isStreaming={isStreaming} citations={citations} />
        </div>
      )}

      {/* 本次消息的文件改动清单（来源：工具卡片埋点），点击可打开 */}
      {fileChanges.length > 0 && (
        <div className="mt-3 pt-2 border-t border-slate-200/60 dark:border-slate-700/60">
          {/* <div className="text-[11px] text-slate-500 dark:text-slate-400 select-none">
            本次会话改动的文件/目录
          </div> */}
          <div className="mt-1 flex flex-wrap gap-1.5">
            {fileChanges.slice(0, 12).map((c) => (
              <div
                key={`${c.op}:${c.path}`}
                className="inline-flex items-center gap-1 pl-2 pr-1 py-1 rounded-md text-[11px]
                  bg-slate-50/70 hover:bg-slate-100 dark:bg-slate-900/20 dark:hover:bg-slate-900/30
                  border border-slate-200/60 dark:border-slate-700/60
                  text-slate-700 dark:text-slate-200"
              >
                <button
                  type="button"
                  className="inline-flex items-center gap-1 min-w-0"
                  title={c.path}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void openPathSafe(c.path);
                  }}
                >
                  <span className="font-mono text-slate-500 dark:text-slate-400">{c.op}</span>
                  <span className="max-w-[320px] truncate">{basename(c.path)}</span>
                </button>
                {/* Overwrites are otherwise unrecoverable; history lives in the
                    app data directory so it never pollutes the user's folder. */}
                <FileHistoryPopover path={c.path} />
              </div>
            ))}
            {fileChanges.length > 12 && (
              <span className="text-[11px] text-slate-400 dark:text-slate-500 select-none px-1 py-1">
                +{fileChanges.length - 12}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 取消集中渲染：图片已内联呈现 */}

      {/* 成熟 Lightbox 预览，含缩放/旋转/全屏/下载 */}
      {lightboxOpen && (
        <Lightbox
          open
          close={() => setLightboxOpen(false)}
          index={lightboxIndex}
          controller={{ closeOnBackdropClick: true, closeOnPullDown: true }}
          animation={{ swipe: 0 }}
          carousel={{ finite: false }}
          slides={images.map((im) => ({ src: im.src } as any))}
          plugins={[Zoom as any, Fullscreen as any]}
        />
      )}

      {/* 顶部悬浮下载按钮（使用 downloadService） */}
      {lightboxOpen && images[lightboxIndex] && (
        <div className="fixed top-3 right-3 z-[1001] bg-white/90 dark:bg-slate-900/70 backdrop-blur-md ring-1 ring-slate-200/60 dark:ring-slate-700/60 rounded-full shadow-sm p-1">
          <button
            className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"
            onClick={async () => {
              try {
                const im = images[lightboxIndex];
                const res = await fetch(im.src);
                const blob = await res.blob();
                await downloadService.downloadFile(im.filename, blob, blob.type);
              } catch { /* noop */ }
            }}
            title={t('chatMessage.download')}
            aria-label={t('chatMessage.download')}
          >
            <DownloadIcon size={18} className="text-slate-800 dark:text-slate-200" />
          </button>
        </div>
      )}
    </div>
  );
} 
