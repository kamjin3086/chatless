import type { Message } from '@/types/chat';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  messages: [] as Message[],
  compact: vi.fn(),
  loadCheckpoint: vi.fn(),
  saveCheckpoint: vi.fn(),
  setProgress: vi.fn(),
  setNotice: vi.fn(),
  setUsage: vi.fn(),
}));

vi.mock('@/store/chatStore', () => ({
  useChatStore: {
    getState: () => ({
      conversations: [{ id: 'c1', title: 't', messages: mocks.messages }],
    }),
  },
}));
vi.mock('@/lib/mcp/pipeline/context/ContextWindowManager', () => ({
  ContextWindowManager: class {
    compact = mocks.compact;
  },
}));
vi.mock('@/lib/mcp/agentLoop/AgentRunControlPlane', () => ({
  loadConversationCheckpoint: mocks.loadCheckpoint,
  saveConversationCheckpoint: mocks.saveCheckpoint,
}));
vi.mock('@/lib/mcp/agentLoop/runProgress', () => ({
  setCompactionProgress: mocks.setProgress,
}));
vi.mock('@/store/contextCompactionStore', () => ({
  useContextCompactionStore: {
    getState: () => ({ setNotice: mocks.setNotice, setUsage: mocks.setUsage }),
  },
}));

import { compactConversationNow } from '../compactConversationNow';

const msg = (
  id: string,
  role: 'user' | 'assistant',
  status: Message['status'] = 'sent',
): Message => ({
  id,
  conversation_id: 'c1',
  role,
  content: `content of ${id}`,
  created_at: 0,
  updated_at: 0,
  status,
});

const params = {
  conversationId: 'c1',
  provider: 'p',
  model: 'm',
  contextWindowTokens: 128000,
};

beforeEach(() => {
  mocks.messages = [msg('u1', 'user'), msg('a1', 'assistant')];
  mocks.compact.mockReset();
  mocks.loadCheckpoint.mockReset();
  mocks.saveCheckpoint.mockReset();
  mocks.setProgress.mockReset();
  mocks.setNotice.mockReset();
  mocks.setUsage.mockReset();
});

it('compacts now and reports the covered messages', async () => {
  mocks.compact.mockImplementation(async (history: unknown[], opts: any) => {
    await opts.onCompactionStart();
    await opts.onCheckpoint({
      summary: 's',
      coveredMessages: 2,
      historyFingerprint: 'f',
    });
    opts.onCompacted({ summary: 's', coveredMessages: 2, reused: false });
    return [{ role: 'system', content: '[Conversation summary]\ns' }];
  });
  const result = await compactConversationNow(params);
  expect(result).toEqual({ status: 'compacted', coveredMessages: 2 });
  expect(mocks.saveCheckpoint).toHaveBeenCalledWith('c1', {
    summary: 's',
    coveredMessages: 2,
    historyFingerprint: 'f',
  });
  // The notice store the control plane uses keeps working: the marker lands
  // on the conversation's latest assistant message.
  expect(mocks.setNotice).toHaveBeenCalledWith(
    expect.objectContaining({
      messageId: 'a1',
      conversationId: 'c1',
      coveredMessages: 2,
      reused: false,
    }),
  );
  expect(mocks.setProgress).toHaveBeenCalledWith('c1', 'compacting');
  expect(mocks.setProgress).toHaveBeenCalledWith('c1');
});

it('passes the conversation checkpoint and forceCompact to the manager', async () => {
  mocks.loadCheckpoint.mockReturnValue({
    summary: 'old',
    coveredMessages: 1,
    historyFingerprint: 'old-fp',
  });
  mocks.compact.mockResolvedValue([]);
  await compactConversationNow({ ...params, reserveOutputTokens: 512 });
  expect(mocks.compact).toHaveBeenCalledTimes(1);
  const [, opts] = mocks.compact.mock.calls[0];
  expect(opts.checkpoint).toEqual({
    summary: 'old',
    coveredMessages: 1,
    historyFingerprint: 'old-fp',
  });
  expect(opts.forceCompact).toBe(true);
  expect(opts.allowSummarize).toBe(true);
  // No automatic threshold gate on a manual request.
  expect(opts.compactThreshold).toBeUndefined();
  expect(opts.autoCompact).toBeUndefined();
  expect(opts.reserveOutputTokens).toBe(512);
});

it('reports skipped when the manager returns the history unchanged', async () => {
  mocks.compact.mockImplementation(async (history: unknown[]) => history);
  const result = await compactConversationNow(params);
  expect(result).toEqual({ status: 'skipped' });
  expect(mocks.saveCheckpoint).not.toHaveBeenCalled();
  expect(mocks.setNotice).not.toHaveBeenCalled();
});

it('reports skipped for an empty history without calling the manager', async () => {
  mocks.messages = [];
  const result = await compactConversationNow(params);
  expect(result).toEqual({ status: 'skipped' });
  expect(mocks.compact).not.toHaveBeenCalled();
});

it('reports failure when the model call rejects and leaves history untouched', async () => {
  const before = mocks.messages;
  mocks.compact.mockRejectedValue(new Error('offline'));
  const result = await compactConversationNow(params);
  expect(result).toEqual({ status: 'failed' });
  expect(mocks.messages).toBe(before);
  expect(mocks.saveCheckpoint).not.toHaveBeenCalled();
  // The busy marker is cleared even on failure.
  expect(mocks.setProgress).toHaveBeenCalledWith('c1');
});

it('excludes a trailing in-flight assistant message from the history', async () => {
  mocks.messages = [msg('u1', 'user'), msg('a1', 'assistant', 'loading')];
  mocks.compact.mockImplementation(async (history: unknown[]) => history);
  await compactConversationNow(params);
  const [history] = mocks.compact.mock.calls[0];
  expect(history).toHaveLength(1);
  expect((history[0] as { content: string }).content).toBe('content of u1');
});

it('passes a tool-file sidecar aligned with the projected history', async () => {
  mocks.messages = [
    { ...msg('u1', 'user') },
    {
      ...msg('a1', 'assistant'),
      segments: [
        {
          kind: 'toolCard',
          id: 'c1',
          server: 'fs',
          tool: 'read',
          args: { path: 'src/a.ts' },
          status: 'success',
          messageId: 'a1',
        },
        {
          kind: 'toolCard',
          id: 'c2',
          server: 'fs',
          tool: 'read',
          args: { path: 'src/b.ts' },
          status: 'success',
          messageId: 'a1',
        },
      ],
    },
    { ...msg('u2', 'user'), content: 'second question' },
    { ...msg('a2', 'assistant', 'loading') },
  ];
  mocks.compact.mockImplementation(async (history: unknown[]) => history);
  await compactConversationNow(params);
  const [, opts] = mocks.compact.mock.calls[0];
  // One list per projected history message; the excluded trailing assistant
  // contributes no entry, so the sidecar stays index-identical with history.
  expect(opts.historyFiles).toEqual([[], ['src/a.ts', 'src/b.ts'], []]);
});

it('records the final usage sample on successful manual compaction', async () => {
  mocks.compact.mockImplementation(async (_history: unknown[], opts: any) => {
    opts.onUsage?.(900, 4000);
    opts.onUsage?.(400, 2000);
    opts.onCompacted({ summary: 's', coveredMessages: 1, reused: false });
    return [{ role: 'system', content: '[Conversation summary]\ns' }];
  });
  const result = await compactConversationNow(params);
  expect(result.status).toBe('compacted');
  expect(mocks.setUsage).toHaveBeenCalledTimes(1);
  const [messageId, sample] = mocks.setUsage.mock.calls[0];
  // Same anchor as the compaction notice: the latest assistant message.
  expect(messageId).toBe('a1');
  expect(sample).toEqual({
    provider: 'p',
    model: 'm',
    window: 128000,
    used: 400,
    budget: 2000,
    assistantChars: 'content of a1'.length,
  });
});

it('does not record a usage sample when the compaction fails', async () => {
  mocks.compact.mockImplementation(async (_history: unknown[], opts: any) => {
    opts.onUsage?.(900, 4000);
    throw new Error('offline');
  });
  const result = await compactConversationNow(params);
  expect(result.status).toBe('failed');
  expect(mocks.setUsage).not.toHaveBeenCalled();
});
