'use client';

import { useManualCompact } from '@/components/chat/useManualCompact';
import type { TranslationKey } from '@/i18n/types';
import { useTranslation } from '@/i18n/useTranslation';
import type { CompactConversationNowResult } from '@/lib/chat/compactConversationNow';
import {
  type ContextCompressionBlock,
  sumSessionTokenUsage,
} from '@/lib/chat/contextUsage';
import {
  type ThinkingTurnRecord,
  formatThinkingTokens,
} from '@/lib/llm/thinkingTelemetry';
import { useRunProgress } from '@/lib/mcp/agentLoop/runProgress';
import { cn } from '@/lib/utils';
import { useChatStore } from '@/store/chatStore';
import { Loader2 } from 'lucide-react';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

const RING_SIZE = 22;
const RING_STROKE = 2.5;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_GAP = 28;
const POPOVER_WIDTH = 288;

type AnchorRect = Pick<DOMRect, 'bottom' | 'height' | 'left' | 'top' | 'width'>;

type RingPosition = {
  left: number;
  /** Width capped to the viewport; the rendered box must use this, not the constant. */
  width: number;
  /** Exactly one anchor edge is set: the box grows away from it. */
  top?: number;
  bottom?: number;
};

function useRingPosition(visible: boolean, anchor: AnchorRect | null) {
  const [position, setPosition] = useState<RingPosition | null>(null);

  const updatePosition = useCallback(() => {
    if (!anchor) {
      setPosition(null);
      return;
    }
    const margin = 8;
    // Cap the width to the viewport first: the ring sits at the composer's
    // right edge, where a fixed-width sheet centered on it would overflow a
    // 360dp screen.
    const width = Math.min(POPOVER_WIDTH, window.innerWidth - margin * 2);
    // Keep the box inside the horizontal bounds around the measured anchor.
    const left = Math.min(
      Math.max(margin, anchor.left + anchor.width / 2 - width / 2),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const spaceAbove = anchor.top;
    const spaceBelow = window.innerHeight - anchor.bottom;
    // The same open-below / open-above decision the hover tooltip makes.
    const preferBelow = spaceBelow >= 150 && spaceBelow > spaceAbove;
    if (preferBelow || spaceAbove < 150) {
      setPosition({
        left,
        width,
        top: Math.min(anchor.bottom + RING_GAP, window.innerHeight - margin),
      });
      return;
    }
    // Opening above anchors the box's bottom edge just above the ring (CSS
    // `bottom`, the way the composer panels open upward), so the tall popover
    // grows up into the room instead of hanging off the viewport bottom.
    setPosition({
      left,
      width,
      bottom: Math.max(window.innerHeight - anchor.top + RING_GAP, margin),
    });
  }, [anchor, visible]);

  useEffect(() => {
    if (!visible || !anchor) {
      setPosition(null);
      return;
    }
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [anchor, visible, updatePosition]);

  return position;
}

/** The muted reason line next to a disabled compress action, if blocked. */
function blockReasonText(
  block: ContextCompressionBlock,
  percent: string,
  t: (key: TranslationKey) => string,
): string | null {
  if (block === 'window-unknown') return t('chatComposer.contextWindowUnknown');
  if (block === 'nothing-to-summarize')
    return t('chatComposer.contextNotEnough');
  if (block === 'usage-too-low')
    return t('chatComposer.compressBlockedTooLow').replace(
      '{percent}',
      percent,
    );
  return null;
}

/**
 * The popover anchored on the ring: the same usage breakdown as the hover tooltip
 * plus the action area. Pure props so the wiring stays testable without a DOM -
 * the ring only opens this; compaction runs from the action button here.
 */
export function ContextCompressionPopover({
  lines,
  sessionTokensText,
  busy,
  queued,
  block,
  percent,
  result,
  onCompact,
}: {
  lines: string[];
  sessionTokensText: string | null;
  busy: boolean;
  /** A run is active: the request queues for the next model boundary instead. */
  queued: boolean;
  block: ContextCompressionBlock;
  percent: string;
  result: CompactConversationNowResult | null;
  onCompact: () => void;
}) {
  const t = useTranslation();
  const reason = queued ? null : blockReasonText(block, percent, t);
  const disabled = busy || (!queued && Boolean(block));
  const resultText =
    result?.status === 'compacted'
      ? t('compressionSettings.compacted').replace(
          '{count}',
          String(result.coveredMessages ?? 0),
        )
      : result?.status === 'skipped'
        ? t('agentProgress.compactSkipped')
        : result?.status === 'failed'
          ? t('agentProgress.compactFailed')
          : null;
  return (
    <div className="w-full rounded-xl border border-slate-200/80 bg-white/95 p-3 shadow-xl backdrop-blur dark:border-slate-700/70 dark:bg-slate-900/95">
      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
        {t('chatComposer.contextDetails')}
      </p>
      <div className="mt-1.5 grid gap-1 text-[11px] leading-relaxed text-slate-700 dark:text-slate-200">
        {lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {sessionTokensText && (
        <p className="mt-1.5 text-[11px] leading-relaxed tabular-nums text-slate-600 dark:text-slate-300">
          {sessionTokensText}
        </p>
      )}
      <div className="mt-2.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
        <button
          type="button"
          disabled={disabled}
          onClick={onCompact}
          aria-busy={busy || undefined}
          className={cn(
            'inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium',
            'bg-sky-600 text-white hover:bg-sky-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/60',
            'disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 dark:disabled:bg-slate-800 dark:disabled:text-slate-500',
          )}
        >
          {busy && (
            <Loader2 aria-hidden="true" className="size-3 animate-spin" />
          )}
          {busy ? t('agentProgress.compacting') : t('chatComposer.compressNow')}
        </button>
        {queued && (
          <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
            {t('agentProgress.queued')}
          </p>
        )}
        {!queued && reason && (
          <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
            {reason}
          </p>
        )}
        {resultText && (
          <p
            role="status"
            className="mt-1.5 text-[10px] leading-relaxed text-slate-600 dark:text-slate-300"
          >
            {resultText}
          </p>
        )}
      </div>
    </div>
  );
}

export function ContextCompressionButton({
  conversationId,
  providerName,
  modelId,
  disabled = false,
}: {
  conversationId?: string;
  providerName?: string;
  modelId?: string;
  /** Composer-level disable (no send target); the ring follows the composer. */
  disabled?: boolean;
}) {
  const t = useTranslation();
  const conversation = useChatStore((state) =>
    state.conversations.find(
      (item) => item.id === (conversationId || state.currentConversationId),
    ),
  );
  const messages = conversation?.messages;
  // A compaction started by a run keys its progress under the assistant message;
  // a manual one keys it under the conversation id (see compactConversationNow).
  const runCompacting = useRunProgress((state) =>
    Object.entries(state.entries).some(
      ([id, entry]) =>
        entry.kind === 'compacting' &&
        (id === conversationId ||
          Boolean(messages?.some((message) => message.id === id))),
    ),
  );
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const [hovering, setHovering] = useState(false);
  const [open, setOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const ringRef = useRef<HTMLButtonElement | null>(null);
  // The shared availability decision lives in the hook: block, meter, used and
  // budget come from the one contextSnapshot call, so this ring cannot
  // disagree with the header or the Android settings entry.
  const { queued, busy, result, request, block, meter, used, budget } =
    useManualCompact(
      conversationId,
      useMemo(
        () => ({ provider: providerName, model: modelId }),
        [providerName, modelId],
      ),
    );

  const compacting = runCompacting || busy;
  const tooltipVisible = hovering && !open && (messages?.length || 0) > 0;
  const position = useRingPosition(open || tooltipVisible, anchor);

  // Outside click and Escape close the popover. The ring is excluded: its click
  // toggles, and the portal lives outside the button's subtree.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        popoverRef.current?.contains(target) ||
        ringRef.current?.contains(target)
      )
        return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const thinkingTurns = (messages || []).flatMap(
    (message) =>
      (message as { thinking_turns?: ThinkingTurnRecord[] }).thinking_turns ||
      [],
  ) as ThinkingTurnRecord[];
  const sessionUsage = sumSessionTokenUsage(thinkingTurns, conversationId);
  const hasSessionUsage =
    (sessionUsage.promptTokens || 0) + (sessionUsage.completionTokens || 0) > 0;
  const sessionTokensText = hasSessionUsage
    ? `${t('chatComposer.sessionTokens')}: ${t('chatComposer.sessionTokenLine')
        .replace('{input}', formatThinkingTokens(sessionUsage.promptTokens))
        .replace(
          '{output}',
          formatThinkingTokens(sessionUsage.completionTokens),
        )}`
    : null;
  // The long-press gesture is gone: the tap only opens the popover, so there is no
  // second behaviour left to collide with it.
  const tooltipLabel = queued
    ? t('agentProgress.queued')
    : compacting
      ? t('agentProgress.compacting')
      : block
        ? blockReasonText(block, meter.label, t) || t('agentProgress.compact')
        : t('agentProgress.compact');
  const lines = [
    ...(meter.label === '—'
      ? []
      : [t('chatComposer.contextUsage').replace('{percent}', meter.label)]),
    t('chatComposer.contextUsed')
      .replace('{used}', String(used))
      .replace('{budget}', budget ? String(budget) : '—'),
  ];

  const readAnchor = (): AnchorRect | null => {
    const rect = ringRef.current?.getBoundingClientRect();
    return rect
      ? {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          bottom: rect.bottom,
        }
      : null;
  };

  const portalStyle = (): CSSProperties => ({
    position: 'fixed',
    left: position?.left ?? -9999,
    ...(position?.bottom !== undefined
      ? { bottom: position.bottom }
      : { top: position?.top ?? -9999 }),
    visibility: position ? undefined : 'hidden',
    width: position?.width ?? POPOVER_WIDTH,
    zIndex: 80,
  });

  return (
    <div className="relative inline-flex items-center justify-center">
      <button
        ref={ringRef}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={t('agentProgress.compact')}
        aria-description={tooltipLabel}
        disabled={disabled}
        data-context-compression="true"
        data-context-percent={meter.label}
        data-context-tone="normal"
        className={cn(
          'inline-flex size-[22px] shrink-0 items-center justify-center rounded-full',
          'border border-transparent text-slate-400 transition-colors hover:border-slate-200 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/50 dark:hover:border-slate-700 dark:hover:text-slate-200',
        )}
        onPointerEnter={() => {
          setAnchor(readAnchor());
          setHovering(true);
        }}
        onFocus={() => {
          setAnchor(readAnchor());
          setHovering(true);
        }}
        onPointerLeave={() => setHovering(false)}
        onBlur={() => setHovering(false)}
        onClick={() => {
          if (disabled) return;
          if (open) {
            setOpen(false);
            return;
          }
          setAnchor(readAnchor());
          setOpen(true);
        }}
      >
        {compacting ? (
          <Loader2
            aria-hidden="true"
            className="size-3 animate-spin text-sky-500"
          />
        ) : (
          <svg
            aria-hidden="true"
            width={RING_SIZE}
            height={RING_SIZE}
            viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
            className="overflow-visible"
          >
            <circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.18"
              strokeWidth={RING_STROKE}
            />
            <circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth={RING_STROKE}
              strokeLinecap="round"
              strokeDasharray={`${(RING_CIRCUMFERENCE * Math.min(1, used / (budget || 1))).toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`}
              transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
            />
          </svg>
        )}
        <span className="sr-only">{meter.label}</span>
      </button>
      {tooltipVisible &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="tooltip"
            style={portalStyle()}
            className="w-72 rounded-xl border border-slate-200/80 bg-white/95 p-3 text-xs shadow-xl backdrop-blur dark:border-slate-700/70 dark:bg-slate-900/95"
          >
            <p className="font-medium text-slate-700 dark:text-slate-200">
              {t('chatComposer.contextDetails')}
            </p>
            <div className="mt-1.5 grid gap-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            {sessionTokensText && (
              <p className="mt-1.5 text-[11px] leading-relaxed tabular-nums text-slate-600 dark:text-slate-300">
                {sessionTokensText}
              </p>
            )}
            <p className="mt-2 text-[10px] leading-relaxed text-slate-500 dark:text-slate-400">
              {t('chatComposer.contextCompactHint')}
            </p>
          </div>,
          document.body,
        )}
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={t('chatComposer.contextDetails')}
            style={portalStyle()}
          >
            <ContextCompressionPopover
              lines={lines}
              sessionTokensText={sessionTokensText}
              busy={compacting}
              queued={queued}
              block={block}
              percent={meter.label}
              result={result}
              onCompact={request}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
