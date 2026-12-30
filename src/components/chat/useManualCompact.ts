'use client';

import { useRunSettingsSnapshot } from '@/hooks/useRunSettingsSnapshot';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import type { CompactConversationNowResult } from '@/lib/chat/compactConversationNow';
import { contextSnapshot } from '@/lib/chat/contextUsage';
import {
  MODEL_PARAMETERS_CHANGED_EVENT,
  ModelParametersService,
} from '@/lib/model-parameters';
import {
  requestCompact,
  useRunProgress,
} from '@/lib/mcp/agentLoop/runProgress';
import { useChatStore } from '@/store/chatStore';
import { useContextCompactionStore } from '@/store/contextCompactionStore';
import type { Message } from '@/types/chat';
import { create } from 'zustand';
import { useCallback, useEffect, useMemo, useState } from 'react';

/** Composer-provided pair, so compaction targets the same model the next send would. */
export type UseManualCompactOptions = {
  provider?: string | null;
  model?: string | null;
};

/** The window/budget pair the send path would resolve for one model. */
type ResolvedCompactTarget = {
  provider: string;
  model: string;
  contextWindowTokens?: number;
  reserveOutputTokens?: number;
};

const NO_MESSAGES: Message[] = [];

/**
 * Per-conversation in-flight flag for manual compactions. Module-private and
 * shared by every hook instance (composer ring, chat header, Android settings),
 * so a request started from one entry point is visible - and blocked - in the
 * others. `acquire` is the synchronous check-and-set behind request(); every
 * path that acquires releases it, including failures and queued requests.
 */
const useManualCompactLock = create<{
  busy: Record<string, boolean>;
  acquire: (conversationId: string) => boolean;
  release: (conversationId: string) => void;
}>((set, get) => ({
  busy: {},
  acquire: (conversationId) => {
    if (get().busy[conversationId]) return false;
    set((state) => ({ busy: { ...state.busy, [conversationId]: true } }));
    return true;
  },
  release: (conversationId) => {
    set((state) => {
      if (!state.busy[conversationId]) return state;
      const busy = { ...state.busy };
      delete busy[conversationId];
      return { busy };
    });
  },
}));

function isRunActiveForConversation(conversationId: string): boolean {
  const state = useChatStore.getState();
  const runs = Object.values(state.agentRuns || {});
  return (
    runs.some((run) => run.running && run.conversationId === conversationId) ||
    (
      state.conversations.find((item) => item.id === conversationId)
        ?.messages || []
    ).some(
      (message) => message.role === 'assistant' && message.status === 'loading',
    )
  );
}

/**
 * Resolve the window/budget pair the way the send path does for one model,
 * including the session budget layer. Returns null when the pair is incomplete;
 * callers catch rejections so a broken service never wedges a request.
 */
async function resolveTarget(
  provider: string,
  model: string,
  conversationId?: string,
): Promise<ResolvedCompactTarget | null> {
  if (!provider || !model) return null;
  const modelParams = await ModelParametersService.getModelParameters(
    provider,
    model,
  );
  const sessionParams = conversationId
    ? await ModelParametersService.getSessionParameters(conversationId)
    : null;
  const budgetParams = ModelParametersService.resolveBudgetParameters(
    modelParams,
    sessionParams,
  );
  const contextWindowTokens =
    ModelParametersService.effectiveContextWindow(budgetParams);
  const budgetOptions = ModelParametersService.applyOutputBudget(
    ModelParametersService.convertToChatOptions(modelParams),
    budgetParams,
  );
  return {
    provider,
    model,
    contextWindowTokens,
    reserveOutputTokens:
      typeof budgetOptions.maxTokens === 'number'
        ? budgetOptions.maxTokens
        : undefined,
  };
}

/**
 * Compact the current conversation now, shared by the composer ring, the chat
 * header and the Android settings entry.
 *
 * The hook also owns the shared availability decision: `block`, `meter`,
 * `used` and `budget` come from the one contextSnapshot call, so no entry
 * point can disagree about when compaction is offered. The window/budget
 * resolution lives here too (one effect, re-run on parameter changes and model
 * switches) instead of duplicated in each consumer.
 *
 * While a run is active the request keeps the existing queue behaviour: the
 * next model boundary consumes it. When idle it runs immediately through
 * compactConversationNow, so a model failure surfaces now instead of at the
 * next send. A blocked snapshot refuses the request outright - queued or not.
 */
export function useManualCompact(
  conversationId?: string | null,
  options?: UseManualCompactOptions,
) {
  const t = useTranslation();
  const queued = useRunProgress((state) =>
    Boolean(conversationId && state.pending[conversationId]),
  );
  const { compactThreshold } = useRunSettingsSnapshot();
  const conversation = useChatStore((state) =>
    state.conversations.find((item) => item.id === conversationId),
  );
  const messages = conversation?.messages ?? NO_MESSAGES;
  const usageSamples = useContextCompactionStore((state) => state.usage);
  const busy = useManualCompactLock((state) =>
    Boolean(conversationId && state.busy[conversationId]),
  );
  const [resolvedTarget, setResolvedTarget] = useState<
    (ResolvedCompactTarget & { session?: string | null }) | null
  >(null);
  const [result, setResult] = useState<CompactConversationNowResult | null>(
    null,
  );

  // The composer's explicit pair when given, otherwise the conversation's
  // last-used pair - the same selection the send path makes.
  const provider = (
    options?.provider ||
    conversation?.model_provider ||
    ''
  ).trim();
  const model = (options?.model || conversation?.model_id || '').trim();

  const snapshot = useMemo(() => {
    // A target resolved for an earlier pair must not lend its window to the
    // new model: ignore it until the reload for the current pair lands.
    const live =
      resolvedTarget &&
      resolvedTarget.session === conversationId &&
      resolvedTarget.provider === provider &&
      resolvedTarget.model === model
        ? resolvedTarget
        : undefined;
    return contextSnapshot(
      messages,
      usageSamples,
      {
        provider,
        model,
        contextWindowTokens: live?.contextWindowTokens,
        reserveOutputTokens: live?.reserveOutputTokens,
      },
      compactThreshold,
    );
  }, [
    messages,
    usageSamples,
    conversationId,
    provider,
    model,
    resolvedTarget,
    compactThreshold,
  ]);

  // One shared window/budget resolver: reload on mount, on a model or
  // conversation switch, and whenever model parameters change. Only the
  // latest read may publish a window, including overlapping parameter edits.
  useEffect(() => {
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      const next = await resolveTarget(
        provider,
        model,
        conversationId ?? undefined,
      ).catch(() => null);
      if (current === revision)
        setResolvedTarget(next && { ...next, session: conversationId });
    };
    void load();
    const onParametersChanged = () => void load();
    if (typeof window !== 'undefined') {
      window.addEventListener(
        MODEL_PARAMETERS_CHANGED_EVENT,
        onParametersChanged,
      );
    }
    return () => {
      revision += 1;
      if (typeof window !== 'undefined') {
        window.removeEventListener(
          MODEL_PARAMETERS_CHANGED_EVENT,
          onParametersChanged,
        );
      }
    };
  }, [provider, model, conversationId]);

  const request = useCallback(() => {
    if (!conversationId || busy || queued || snapshot.block) return false;
    // The lock is the synchronous guard shared by every hook instance; the
    // local busy flag alone would let a second instance start a twin request.
    if (!useManualCompactLock.getState().acquire(conversationId)) return false;
    if (isRunActiveForConversation(conversationId)) {
      // Queue for the next model boundary; the queued flag guards duplicates.
      useManualCompactLock.getState().release(conversationId);
      requestCompact(conversationId);
      return true;
    }
    setResult(null);
    void (async () => {
      try {
        const target = await resolveTarget(provider, model, conversationId);
        if (!target) {
          setResult({ status: 'failed' });
          toast.error(t('agentProgress.compactFailed'));
          return;
        }
        const { compactConversationNow } = await import(
          '@/lib/chat/compactConversationNow'
        );
        const outcome = await compactConversationNow({
          conversationId,
          ...target,
        });
        setResult(outcome);
        if (outcome.status === 'compacted') {
          toast.success(
            t('compressionSettings.compacted').replace(
              '{count}',
              String(outcome.coveredMessages ?? 0),
            ),
          );
        } else if (outcome.status === 'failed') {
          toast.error(t('agentProgress.compactFailed'));
        }
      } catch {
        // A resolution or runtime failure surfaces as the same toast the
        // runtime path reports; the lock releases in the finally below.
        setResult({ status: 'failed' });
        toast.error(t('agentProgress.compactFailed'));
      } finally {
        useManualCompactLock.getState().release(conversationId);
      }
    })();
    return true;
  }, [conversationId, busy, queued, snapshot.block, provider, model, t]);

  return {
    pending: busy || queued,
    busy,
    queued,
    block: snapshot.block,
    meter: snapshot.meter,
    used: snapshot.used,
    budget: snapshot.budget,
    result,
    request,
  };
}
