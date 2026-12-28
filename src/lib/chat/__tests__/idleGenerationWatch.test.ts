import { afterEach, expect, it, vi } from 'vitest';
import {
  IDLE_GENERATION_MS,
  IDLE_CHECK_INTERVAL_MS,
  startIdleGenerationWatch,
} from '../idleGenerationWatch';
import {
  setCompactionProgress,
  waitForRetry,
} from '@/lib/mcp/agentLoop/runProgress';

const card = vi.hoisted(() => ({ kind: 'toolCard', status: 'running' }));
vi.mock('@/store/chatStore', () => ({
  useChatStore: {
    getState: () => ({
      conversations: [
        {
          id: 'c',
          messages: [{ id: 'a', role: 'assistant', segments: [card] }],
        },
      ],
    }),
  },
}));

afterEach(() => {
  vi.useRealTimers();
});
it.each(['tool', 'compacting', 'retry'])(
  'gives the next request its own idle window after %s',
  (phase) => {
    vi.useFakeTimers();
    const start = Date.now();
    const idle = vi.fn();
    const watch = startIdleGenerationWatch({
      conversationId: 'c',
      getLastActivityMs: () => start,
      onIdle: idle,
    });
    const ctrl = new AbortController();
    card.status = phase === 'tool' ? 'running' : 'done';
    if (phase === 'compacting') setCompactionProgress('a', 'compacting');
    if (phase === 'retry') void waitForRetry('a', 1, 4, 300000, ctrl.signal);
    vi.advanceTimersByTime(IDLE_GENERATION_MS * 2);
    card.status = 'done';
    ctrl.abort();
    setCompactionProgress('a');
    vi.advanceTimersByTime(IDLE_CHECK_INTERVAL_MS);
    expect(idle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(IDLE_GENERATION_MS);
    expect(idle).toHaveBeenCalledOnce();
    watch.stop();
  },
);
