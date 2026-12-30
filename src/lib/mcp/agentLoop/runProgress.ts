import { isStreamTruncated } from '@/lib/llm/providers/streamTruncated';
import { create } from 'zustand';

type PauseReason = 'rounds' | 'knowledge' | 'unknown';
type Progress =
  | { kind: 'retry'; attempt: number; max: number; until: number }
  | { kind: 'paused'; reason: PauseReason }
  | { kind: 'compacting' | 'compactFailed' | 'compactSkipped' };

// Transient controls only. Durable completion and continuation belong to the run log.
export const useRunProgress = create<{
  entries: Record<string, Progress>;
  pending: Record<string, boolean>;
}>(() => ({ entries: {}, pending: {} }));

const wake = new Map<string, () => void>();

function publish(id: string, progress?: Progress) {
  useRunProgress.setState((state) => {
    const entries = { ...state.entries };
    delete entries[id];
    if (progress) entries[id] = progress;
    // Bound historical notices without evicting active countdowns.
    if (Object.keys(entries).length > 200) {
      const oldest = Object.keys(entries).find(
        (key) => entries[key].kind === 'paused',
      );
      if (oldest) delete entries[oldest];
    }
    return { entries };
  });
}

export function clearRunProgress(id: string) {
  wake.get(id)?.();
  publish(id);
}

export function setRunPause(id: string, reason: PauseReason) {
  publish(id, { kind: 'paused', reason });
}

export function setCompactionProgress(
  id: string,
  kind?: 'compacting' | 'compactFailed' | 'compactSkipped',
) {
  if (kind || useRunProgress.getState().entries[id]?.kind === 'compacting')
    publish(id, kind && { kind });
}

export function requestCompact(conversationId: string) {
  useRunProgress.setState((state) => ({
    pending: { ...state.pending, [conversationId]: true },
  }));
}

export function takeCompactRequest(conversationId: string) {
  const pending = { ...useRunProgress.getState().pending };
  if (!pending[conversationId]) return false;
  delete pending[conversationId];
  useRunProgress.setState({ pending });
  return true;
}

export function isRetryableDisconnect(error: unknown): boolean {
  if (isStreamTruncated(error)) return true;
  const err = error as {
    name?: string;
    message?: string;
    code?: string;
    status?: number;
  } | null;
  const status = Number(err?.status);
  if (status >= 400) return [502, 503, 504].includes(status);
  const description = [
    err?.name,
    err?.code,
    err?.message ?? String(error),
  ].join(' ');
  if (
    /\babort|cancel|\b4\d\d\b|invalid (api|request)|permission denied|context length/i.test(
      description,
    )
  )
    return false;
  // SSE_NETWORK_INTERRUPTED is emitted by src-tauri/src/lib/sse.rs; keep the aliases for older transports.
  return /SSE_NETWORK_INTERRUPTED|SSE transport ended before the provider completed|\b50[234]\b|econn(reset|refused|aborted)|enotfound|etimedout|epipe|socket hang up|fetch failed|failed to fetch|network\s*error|network connection was lost|typeerror: terminated|connection (lost|reset|closed|refused|terminated|timeout)|(?:premature|unexpected) eof|stream (?:interrupted|disconnected|ended unexpectedly|ended before a completion marker)|error decoding response body|网络连接中断|连接重置/i.test(
    description,
  );
}

export function retryNow(id: string) {
  wake.get(id)?.();
}

export function waitForRetry(
  id: string,
  attempt: number,
  max: number,
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      wake.delete(id);
      publish(id);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
    wake.set(id, finish);
    publish(id, { kind: 'retry', attempt, max, until: Date.now() + delayMs });
  });
}
