import { expect, it, vi } from 'vitest';
import { AgentRunControlPlane } from '@/lib/mcp/agentLoop/AgentRunControlPlane';
import { useContextCompactionStore } from '@/store/contextCompactionStore';
import { compactConversationNow } from '../compactConversationNow';
import { HistoryBuilder } from '../HistoryBuilder';

const chat = vi.hoisted(() => vi.fn());
vi.mock('@/lib/llm', () => ({ chat }));
vi.mock('@/lib/mcp/agentLoop/AgentRunEventStore', () => ({
  AgentRunEventStore: {},
}));
vi.mock('@/store/chatStore', () => ({
  useChatStore: {
    getState: () => ({ conversations: [{ id: 'round-trip', messages }] }),
  },
}));

const messages = Array.from({ length: 10 }, (_, index) => ({
  id: `m${index}`,
  role: index % 2 ? ('assistant' as const) : ('user' as const),
  content: index === 0 ? 'Old request' : `body ${index}`,
  context_data: index === 0 ? 'context'.repeat(1500) : undefined,
  segments:
    index % 2
      ? [
          {
            kind: 'toolCard',
            id: `tool${index}`,
            status: 'success',
            tool: 'read',
            args: { path: `src/file-${index}.ts` },
          },
        ]
      : [],
}));

it('reuses an idle manual checkpoint on the next actual round with auto-compaction off', async () => {
  const before = structuredClone(messages);
  const target = {
    provider: 'local',
    model: 'model',
    contextWindowTokens: 16384,
    reserveOutputTokens: 1024,
  };
  chat.mockResolvedValue({ content: 'Saved work', raw: null });
  const result = await compactConversationNow({
    conversationId: 'round-trip',
    ...target,
  });
  expect(result).toMatchObject({ status: 'compacted', coveredMessages: 2 });
  expect(JSON.stringify(chat.mock.calls[0][2])).not.toContain('src/file-');
  const sample = useContextCompactionStore.getState().usage.m9;
  const history = new HistoryBuilder()
    .addMany(
      messages.map(({ role, content, context_data }) => ({
        role,
        content,
        contextData: context_data,
      })),
    )
    .addUser('Continue')
    .take();
  const run = new AgentRunControlPlane(
    'next-run',
    'round-trip',
    'next-response',
  );
  const next = await run.assembleRoundMessages(
    {
      ...target,
      baseHistory: history,
      renderMode: 'text_wrapper',
      prefixMessages: [],
    },
    { autoCompact: false },
  );
  expect(next[0].role).toBe('system');
  expect(next[0].content).toContain('Saved work');
  expect(next[0].content).toContain('src/file-1.ts');
  expect(next[0].content).not.toContain('src/file-3.ts');
  expect(next.slice(1)).toEqual(history.slice(2));
  expect(sample).toMatchObject({
    provider: 'local',
    model: 'model',
    window: 16384,
  });
  expect(sample.used).toBeLessThan(1000);
  expect(chat).toHaveBeenCalledTimes(1);
  expect(messages).toEqual(before);
});
