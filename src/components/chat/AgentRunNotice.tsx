'use client';

import { useEffect, useState } from 'react';
import { Layers } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import {
  requestCompact,
  retryNow,
  useRunProgress,
} from '@/lib/mcp/agentLoop/runProgress';
import { useChatStore } from '@/store/chatStore';

const action =
  'rounded px-1.5 py-1 text-xs text-blue-600 hover:underline dark:text-blue-400';
type Entry = ReturnType<typeof useRunProgress.getState>['entries'][string];

export function RunNoticeContent({
  id,
  progress,
  onContinue,
}: {
  id: string;
  progress: Entry;
  onContinue?: () => void;
}) {
  const t = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (progress.kind !== 'retry') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [progress]);
  if (progress.kind === 'retry') {
    const label = t('agentProgress.retry')
      .replace(
        '{seconds}',
        String(Math.max(0, Math.ceil((progress.until - now) / 1000))),
      )
      .replace('{attempt}', String(progress.attempt))
      .replace('{max}', String(progress.max));
    return (
      <>
        <span role="timer">{label}</span>
        <button type="button" className={action} onClick={() => retryNow(id)}>
          {t('agentProgress.now')}
        </button>
        <button
          type="button"
          className={action}
          onClick={async () => {
            const { AgentLoopRunner } = await import(
              '@/lib/mcp/agentLoop/AgentLoopRunner'
            );
            if (useRunProgress.getState().entries[id] === progress)
              AgentLoopRunner.cancel({ assistantMessageId: id });
          }}
        >
          {t('agentProgress.stop')}
        </button>
      </>
    );
  }
  if (progress.kind === 'paused') {
    const label =
      progress.reason === 'rounds'
        ? t('agentProgress.rounds')
        : progress.reason === 'knowledge'
          ? t('agentProgress.knowledge')
          : t('agentProgress.unknown');
    return (
      <>
        <span role="status">{label}</span>
        {onContinue && (
          <button type="button" className={action} onClick={onContinue}>
            {t('chatGeneration.continue')}
          </button>
        )}
      </>
    );
  }
  return (
    <span role="status">
      {progress.kind === 'compacting'
        ? t('agentProgress.compacting')
        : progress.kind === 'compactSkipped'
          ? t('agentProgress.compactSkipped')
          : t('agentProgress.compactFailed')}
    </span>
  );
}

export function AgentRunNotice({
  id,
  onContinue,
}: { id: string; onContinue?: () => void }) {
  const t = useTranslation();
  const progress = useRunProgress((s) => s.entries[id]);
  const conversationId = useChatStore((s) => {
    const run = s.agentRuns?.[id];
    return run?.running ? run.conversationId : undefined;
  });
  const pending = useRunProgress(
    (s) => conversationId && s.pending[conversationId],
  );
  if (!progress && !conversationId) return null;
  return (
    <div className="ml-1 mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
      {progress && (
        <RunNoticeContent id={id} progress={progress} onContinue={onContinue} />
      )}
      {conversationId &&
        !progress &&
        (pending ? (
          <span role="status">{t('agentProgress.queued')}</span>
        ) : (
          <button
            type="button"
            className="inline-flex items-center gap-1 py-1 hover:underline"
            onClick={() => requestCompact(conversationId)}
          >
            <Layers className="size-3" />
            {t('agentProgress.compact')}
          </button>
        ))}
    </div>
  );
}
