import { beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  conversation: {
    id: 'conv',
    title: '归档',
    created_at: 1,
    updated_at: 2,
    model_id: 'm',
    messages: [],
    is_favorite: false,
  } as any,
  messages: [
    {
      id: 'm1',
      role: 'assistant',
      content: 'done',
      segments: [
        {
          kind: 'toolCard',
          id: 't',
          server: 'web_search',
          tool: 'search',
          status: 'error',
          args: { q: 'x' },
          errorMessage: 'failed',
        },
      ],
    },
  ] as any[],
  sqls: [] as string[],
}));

vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getConversationRepository: () => ({
        findById: async (id: string) =>
          id === 'conv' ? db.conversation : null,
      }),
      getMessageRepository: () => ({
        getMessagesByConversation: async () => db.messages,
      }),
      getDbManager: () => ({
        select: async (sql: string) => {
          db.sqls.push(sql);
          if (sql.includes('FROM agent_runs WHERE'))
            return [
              { id: 'r1', conversation_id: 'conv', metadata: '{"round":2}' },
            ];
          if (sql.includes('FROM agent_run_events'))
            return [
              {
                id: 'e1',
                run_id: 'r1',
                payload: '{"tool":"search","ok":false}',
              },
            ];
          if (sql.includes('FROM agent_approvals'))
            return [
              {
                id: 'a1',
                tool: 'search',
                normalized_args: '{"q":"x"}',
                status: 'granted',
              },
            ];
          if (sql.includes('FROM agent_run_checkpoints'))
            return [{ id: 'c1', run_id: 'r1', payload: '{"summary":"kept"}' }];
          return [];
        },
      }),
    }),
  },
}));
vi.mock('@/lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storage')>();
  return {
    ...actual,
    specializedStorage: {
      ...actual.specializedStorage,
      models: {
        ...actual.specializedStorage.models,
        getSessionParameters: async () => ({ thinkingLevel: 'high' }),
        getConversationSelectedModel: async () => ({
          provider: 'Local',
          modelId: 'm',
        }),
      },
    },
  };
});

import { historyService } from '../historyService';
beforeEach(() => {
  db.sqls.length = 0;
});

it('exports the full conversation archive with parsed tool events, approvals and checkpoints', async () => {
  const archive = await historyService.exportConversationArchive('conv');
  expect(archive).toMatchObject({
    schemaVersion: 1,
    conversation: db.conversation,
    messages: db.messages,
    sessionParameters: { thinkingLevel: 'high' },
    agentRuns: [{ id: 'r1', metadata: { round: 2 } }],
    agentRunEvents: [{ id: 'e1', payload: { tool: 'search', ok: false } }],
    agentApprovals: [
      { id: 'a1', normalized_args: { q: 'x' }, status: 'granted' },
    ],
    agentRunCheckpoints: [{ id: 'c1', payload: { summary: 'kept' } }],
  });
  expect(archive).toHaveProperty('selectedModel');
  expect((archive?.messages as any[])[0].segments[0].args).toEqual({ q: 'x' });
  expect(db.sqls).toHaveLength(4);
  expect(await historyService.exportConversationArchive('missing')).toBeNull();
});
