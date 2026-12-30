import type { ContextSnapshot } from '@/lib/chat/contextUsage';
import type { Message } from '@/types/chat';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  requestCompact: vi.fn(),
  queued: false,
  runActive: false,
  compactConversationNow: vi.fn(),
  provider: 'conv-provider' as string | undefined,
  model: 'conv-model' as string | undefined,
  modelParamsThrows: false,
  threshold: 80,
  usage: {} as Record<string, unknown>,
  messages: [] as Message[],
  contextSnapshot: vi.fn(
    (): ContextSnapshot => ({
      used: 4200,
      budget: 117760,
      meter: { label: '4%', tone: 'normal' },
      block: null,
    }),
  ),
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock('@/i18n/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/lib/mcp/agentLoop/runProgress', () => ({
  requestCompact: mocks.requestCompact,
  useRunProgress: (
    select: (state: { pending: Record<string, boolean> }) => unknown,
  ) => select({ pending: { 'conv-1': mocks.queued } }),
}));
vi.mock('@/hooks/useRunSettingsSnapshot', () => ({
  useRunSettingsSnapshot: () => ({ compactThreshold: mocks.threshold }),
}));
vi.mock('@/store/contextCompactionStore', () => ({
  useContextCompactionStore: (
    select: (state: { usage: Record<string, unknown> }) => unknown,
  ) => select({ usage: mocks.usage }),
}));
vi.mock('@/lib/chat/contextUsage', () => ({
  contextSnapshot: mocks.contextSnapshot,
}));
vi.mock('@/store/chatStore', () => {
  const snapshot = () => ({
    currentConversationId: 'conv-1',
    agentRuns: mocks.runActive
      ? { a1: { running: true, conversationId: 'conv-1', updatedAt: 0 } }
      : {},
    conversations: [
      {
        id: 'conv-1',
        title: 't',
        messages: mocks.messages,
        model_id: mocks.model,
        model_provider: mocks.provider,
      },
    ],
  });
  return {
    useChatStore: Object.assign(
      (select: (state: ReturnType<typeof snapshot>) => unknown) =>
        select(snapshot()),
      { getState: snapshot },
    ),
  };
});
vi.mock('@/lib/model-parameters', () => ({
  MODEL_PARAMETERS_CHANGED_EVENT: 'changed',
  ModelParametersService: {
    getModelParameters: async () => {
      if (mocks.modelParamsThrows) throw new Error('params unavailable');
      return { contextWindow: 128000 };
    },
    getSessionParameters: async () => null,
    resolveBudgetParameters: (model: unknown) => model,
    effectiveContextWindow: (p: { contextWindow?: number }) => p.contextWindow,
    convertToChatOptions: () => ({}),
    applyOutputBudget: (options: Record<string, unknown>) => options,
  },
}));
vi.mock('@/lib/chat/compactConversationNow', () => ({
  compactConversationNow: mocks.compactConversationNow,
}));

import { useManualCompact } from '../useManualCompact';

const message = (index: number): Message => ({
  id: `m${index}`,
  conversation_id: 'conv-1',
  role: index % 2 ? 'assistant' : 'user',
  content: `message ${index}`,
  created_at: index,
  updated_at: index,
  status: 'sent',
});

function capture(
  conversationId?: string,
  options?: { provider?: string | null; model?: string | null },
) {
  let result: ReturnType<typeof useManualCompact> | undefined;
  function Probe() {
    result = useManualCompact(conversationId, options);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return result!;
}

beforeEach(() => {
  vi.stubGlobal('React', React);
  mocks.queued = false;
  mocks.runActive = false;
  mocks.modelParamsThrows = false;
  mocks.threshold = 80;
  mocks.usage = {};
  mocks.messages = [message(1), message(2)];
  mocks.provider = 'conv-provider';
  mocks.model = 'conv-model';
  mocks.contextSnapshot.mockClear();
  mocks.contextSnapshot.mockImplementation(() => ({
    used: 4200,
    budget: 117760,
    meter: { label: '4%', tone: 'normal' },
    block: null,
  }));
  mocks.success.mockClear();
  mocks.error.mockClear();
  mocks.requestCompact.mockClear();
  mocks.compactConversationNow.mockReset();
  mocks.compactConversationNow.mockResolvedValue({
    status: 'compacted',
    coveredMessages: 3,
  });
});

it('compacts immediately when idle and reports the covered history', async () => {
  const result = capture('conv-1');
  expect(result.pending).toBe(false);
  expect(result.request()).toBe(true);
  await vi.waitFor(() => {
    expect(mocks.compactConversationNow).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      provider: 'conv-provider',
      model: 'conv-model',
      contextWindowTokens: 128000,
      reserveOutputTokens: undefined,
    });
  });
  expect(mocks.requestCompact).not.toHaveBeenCalled();
  expect(mocks.success).toHaveBeenCalledWith('compressionSettings.compacted');
  expect(mocks.error).not.toHaveBeenCalled();
});

it('prefers the composer pair when one is given', async () => {
  const result = capture('conv-1', {
    provider: 'composer-p',
    model: 'composer-m',
  });
  result.request();
  await vi.waitFor(() => {
    expect(mocks.compactConversationNow).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'composer-p', model: 'composer-m' }),
    );
  });
});

it('queues instead of compacting while a run is active', () => {
  mocks.runActive = true;
  const result = capture('conv-1');
  expect(result.request()).toBe(true);
  expect(mocks.requestCompact).toHaveBeenCalledWith('conv-1');
  expect(mocks.compactConversationNow).not.toHaveBeenCalled();
  expect(mocks.success).not.toHaveBeenCalled();
});

it('ignores taps while a request is already queued', () => {
  mocks.queued = true;
  const result = capture('conv-1');
  expect(result.pending).toBe(true);
  expect(result.request()).toBe(false);
  expect(mocks.requestCompact).not.toHaveBeenCalled();
  expect(mocks.compactConversationNow).not.toHaveBeenCalled();
});

it('surfaces a failure immediately as a toast', async () => {
  mocks.compactConversationNow.mockResolvedValue({ status: 'failed' });
  const result = capture('conv-1');
  result.request();
  await vi.waitFor(() => {
    expect(mocks.error).toHaveBeenCalledWith('agentProgress.compactFailed');
  });
  expect(mocks.success).not.toHaveBeenCalled();
});

it('does nothing without a conversation id', () => {
  const result = capture(undefined);
  expect(result.request()).toBe(false);
  expect(mocks.requestCompact).not.toHaveBeenCalled();
  expect(mocks.compactConversationNow).not.toHaveBeenCalled();
});

it('exposes the shared snapshot used, budget, meter and block', () => {
  const result = capture('conv-1');
  expect(result.used).toBe(4200);
  expect(result.budget).toBe(117760);
  expect(result.meter).toEqual({ label: '4%', tone: 'normal' });
  expect(result.block).toBe(null);
});

it('refuses to run while the shared snapshot blocks compaction', () => {
  mocks.contextSnapshot.mockImplementation(() => ({
    used: 100,
    budget: 117760,
    meter: { label: '0%', tone: 'normal' },
    block: 'usage-too-low',
  }));
  const result = capture('conv-1');
  expect(result.block).toBe('usage-too-low');
  expect(result.request()).toBe(false);
  expect(mocks.compactConversationNow).not.toHaveBeenCalled();
  expect(mocks.requestCompact).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
});

it('refuses to queue a blocked request even while a run is active', () => {
  mocks.runActive = true;
  mocks.contextSnapshot.mockImplementation(() => ({
    used: 0,
    budget: undefined,
    meter: { label: '—', tone: 'normal' },
    block: 'window-unknown',
  }));
  const result = capture('conv-1');
  expect(result.request()).toBe(false);
  expect(mocks.requestCompact).not.toHaveBeenCalled();
  expect(mocks.compactConversationNow).not.toHaveBeenCalled();
});

it('shares one lock per conversation across hook instances', async () => {
  let settle: (value: {
    status: 'compacted';
    coveredMessages: number;
  }) => void = () => {};
  mocks.compactConversationNow.mockReturnValue(
    new Promise((resolve) => {
      settle = resolve;
    }),
  );
  const first = capture('conv-1');
  const second = capture('conv-1');
  expect(first.request()).toBe(true);
  // The second instance sees the first one's in-flight request through the
  // shared lock, not through its own local state.
  expect(second.request()).toBe(false);
  settle({ status: 'compacted', coveredMessages: 2 });
  await vi.waitFor(() => {
    expect(mocks.success).toHaveBeenCalled();
  });
  // Every path releases the lock, so the conversation is requestable again.
  expect(second.request()).toBe(true);
  await vi.waitFor(() => {
    expect(mocks.compactConversationNow).toHaveBeenCalledTimes(2);
  });
});

it('releases the lock and toasts when target resolution fails', async () => {
  mocks.modelParamsThrows = true;
  const result = capture('conv-1');
  expect(result.request()).toBe(true);
  await vi.waitFor(() => {
    expect(mocks.error).toHaveBeenCalledWith('agentProgress.compactFailed');
  });
  expect(mocks.compactConversationNow).not.toHaveBeenCalled();
  // A failed resolution must not wedge the conversation: the next tap retries.
  mocks.modelParamsThrows = false;
  expect(result.request()).toBe(true);
  await vi.waitFor(() => {
    expect(mocks.compactConversationNow).toHaveBeenCalledTimes(1);
  });
});

it('feeds the snapshot the selected pair, the stored usage and the live threshold', () => {
  mocks.threshold = 55;
  mocks.usage = {
    m2: {
      provider: 'conv-provider',
      model: 'conv-model',
      window: 128000,
      used: 9000,
      budget: 117000,
      assistantChars: 10,
    },
  };
  capture('conv-1', { provider: 'composer-p', model: 'composer-m' });
  expect(mocks.contextSnapshot).toHaveBeenCalledWith(
    mocks.messages,
    mocks.usage,
    expect.objectContaining({ provider: 'composer-p', model: 'composer-m' }),
    55,
  );
});

it('falls back to the conversation stored pair for the snapshot', () => {
  capture('conv-1');
  expect(mocks.contextSnapshot).toHaveBeenCalledWith(
    mocks.messages,
    {},
    expect.objectContaining({ provider: 'conv-provider', model: 'conv-model' }),
    80,
  );
});
