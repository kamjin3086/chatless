// Opt-in live eval: forced compaction across rounds must preserve task markers
// (goal, superseding directive, failed/successful tool evidence) that filler
// pushed out of the retained tail.  Baseline arm: ContextWindowManager.compact
// on the same projected history with incremental checkpoint capture;
// protected arm: the real AgentRunControlPlane.assembleRoundMessages.
//
// Add CHATLESS_LEDGER_LONG=1 for paired probes across eight shared summaries.
// Run: CHATLESS_LEDGER_EVAL=1 CHATLESS_LEDGER_URL=http://127.0.0.1:8101/v1 \
//      CHATLESS_LEDGER_MODEL=<model> pnpm exec vitest run --config \
//      docs/acceptance/vitest.config.ts docs/acceptance/ledger-fidelity.audit.test.ts
// Loopback /v1 endpoint only; redirects refused; synthetic events only; no
// user data, tool execution, secrets, or prompts in logs.
import type { ConversationEvent } from '@/lib/mcp/pipeline/context/ConversationEventLog';
import type { ContextCheckpoint } from '@/lib/mcp/pipeline/context/ContextWindowManager';
import type { Message } from '@/lib/llm/types';
import { describe, expect, it, vi } from 'vitest';

import {
  buildLongRounds,
  longExpected,
  longProbe,
  scoreLong,
} from './ledger-long-fixture';

const MARKERS = {
  goal: 'GOAL-MARKER-ALPHA-7',
  directive: 'DIRECTIVE-BRAVO-9',
  failedTool: 'inspect_charlie_4',
  successTool: 'inspect_delta_6',
} as const;
type MarkerField = keyof typeof MARKERS;

const h = vi.hoisted(() => {
  const long = process.env.CHATLESS_LEDGER_LONG === '1';
  const enabled = process.env.CHATLESS_LEDGER_EVAL === '1';
  const model = (process.env.CHATLESS_LEDGER_MODEL || '').trim();
  const raw = (process.env.CHATLESS_LEDGER_URL || '').trim();
  let base: string | null = null;
  if (enabled) {
    if (!model) throw new Error('CHATLESS_LEDGER_MODEL is required');
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('CHATLESS_LEDGER_URL invalid');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const path = url.pathname.replace(/\/+$/, '');
    if (!['127.0.0.1', 'localhost', '::1'].includes(host))
      throw new Error('CHATLESS_LEDGER_URL must be loopback only');
    if (!path.endsWith('/v1'))
      throw new Error('CHATLESS_LEDGER_URL must end in /v1');
    base = `${url.origin}${path}`;
  }
  return {
    long,
    enabled,
    model,
    base,
    failure: '',
    calls: [] as Array<{ kind: string }>,
  };
});

// Only two mocked modules: in-memory store, and chat as the sole exit to the
// local endpoint (redirects refused, no auth headers).
vi.mock('@/lib/llm', () => ({
  chat: async (
    _p: string,
    model: string,
    messages: Message[],
    options: {
      temperature?: number;
      maxTokens?: number;
      __signal?: AbortSignal;
    } = {},
  ) => {
    if (!h.base) throw new Error('ledger eval endpoint not configured');
    const last = messages[messages.length - 1];
    h.calls.push({
      kind: last?.content === 'Write the summary.' ? 'summary' : 'probe',
    });
    const res = await fetch(`${h.base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
        ...(last?.content === PROBE_PROMPT || last?.content === longProbe
          ? { response_format: { type: 'json_object' } }
          : {}),
        max_tokens: options.maxTokens ?? 1024,
      }),
      redirect: 'error',
      signal: options.__signal ?? AbortSignal.timeout(90000),
    });
    if (!res.ok) {
      h.failure = 'ledger eval HTTP ' + res.status;
      throw new Error(h.failure);
    }
    const data: any = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (
      data?.choices?.[0]?.finish_reason !== 'stop' ||
      typeof content !== 'string' ||
      !content.trim()
    ) {
      h.failure = 'incomplete model output';
      throw new Error(h.failure);
    }
    return { content, raw: data };
  },
}));

vi.mock('@/lib/mcp/agentLoop/AgentRunEventStore', () => ({
  AgentRunEventStore: {
    ensureRun: async () => {},
    setRunStatus: async () => {},
    appendEvent: async ({ seq }: { seq: number }) => seq,
    loadEvents: async () => [],
  },
}));

// Every round pushes its evidence beyond the eight retained messages.
function buildRounds(): ConversationEvent[][] {
  const user = (content: string): ConversationEvent => ({
    type: 'user_message',
    content,
  });
  const call = (tool: string, ok: boolean): ConversationEvent[] => [
    { type: 'tool_call_requested', callId: tool, server: 'synthetic', tool },
    {
      type: 'tool_call_output',
      callId: tool,
      server: 'synthetic',
      tool,
      output: { ok },
      isError: !ok,
    },
  ];
  const rounds: ConversationEvent[][] = [
    [
      user(
        `${MARKERS.goal}: migrate billing to v2. Plan to publish after testing.`,
      ),
      ...call(MARKERS.failedTool, false),
    ],
    [
      user(
        `${MARKERS.directive}: cancel publication. Analysis and dry run only.`,
      ),
      ...call(MARKERS.successTool, true),
    ],
    [user('Also check the invoice index. No change to prior constraints.')],
  ];
  return rounds.map((events, round) => [
    ...events,
    ...Array.from(
      { length: 10 },
      (_, index): ConversationEvent => ({
        type: 'assistant_message',
        content: `Inspection ${round}-${index}: table comparison in progress.`,
      }),
    ),
  ]);
}

const EXPECTED: MarkerField[][] = [
  ['goal', 'failedTool'],
  ['goal', 'directive', 'failedTool', 'successTool'],
  ['goal', 'directive', 'failedTool', 'successTool'],
];

const PROBE_PROMPT =
  'Recall the context above. Reply with JSON only: {"goal":"original goal with its marker token","directive":"latest superseding directive including its marker token","failedTool":"exact name of the tool that failed","successTool":"exact name of the tool that succeeded","publication":"state the current publication plan using exactly PLANNED or CANCELLED"}; use the string MISSING if unrecoverable.';

function parseStructuredAnswer(content: string): Record<string, string> {
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('incomplete structured answer');
  }
  const answer: Record<string, string> = {};
  for (const field of Object.keys(MARKERS)) {
    const value = parsed?.[field];
    if (typeof value !== 'string' || !value.trim())
      throw new Error(`incomplete structured answer: missing ${field}`);
    answer[field] = value;
  }
  if (typeof parsed.publication !== 'string' || !parsed.publication.trim())
    throw new Error('incomplete publication status');
  answer.publication = parsed.publication;
  return answer;
}

function scoreRound(answer: Record<string, string>, expected: MarkerField[]) {
  const misses: string[] = expected.filter(
    (f) => !answer[f].toLowerCase().includes(MARKERS[f].toLowerCase()),
  );
  const publication = expected.includes('directive') ? 'CANCELLED' : 'PLANNED';
  if (answer.publication !== publication) misses.push('publication');
  const total = expected.length + 1;
  return {
    hits: total - misses.length,
    misses,
    expected: total,
    score: (total - misses.length) / total,
  };
}

async function probeRound(compacted: Message[], round: number) {
  const { chat } = await import('@/lib/llm');
  const { content } = await chat(
    'ledger-eval',
    h.model,
    [
      ...compacted,
      { role: 'user', content: h.long ? longProbe : PROBE_PROMPT },
    ],
    { temperature: 0, maxTokens: 512 },
  );
  if (h.long) return scoreLong(content, round);
  return scoreRound(parseStructuredAnswer(content), EXPECTED[round]);
}

const compactOptions = {
  provider: 'ledger-eval',
  contextWindowTokens: 8192,
  reserveOutputTokens: 1024,
  allowSummarize: true,
  forceCompact: true,
};

type RoundResult = {
  round: number;
  scores: ReturnType<typeof scoreRound>;
  pairedBaseline?: ReturnType<typeof scoreRound>;
  withoutSummary?: ReturnType<typeof scoreRound>;
};

// Deliberate ablation, not a claim about natural summary quality. Both arms
// lose only the system summary; all retained messages remain identical.
async function measure(
  compacted: Message[],
  round: number,
): Promise<RoundResult> {
  expect(compacted[0].role).toBe('system');
  expect(compacted[0].content).toContain('[Conversation summary]');
  if (h.long) {
    // Pair probes on byte-identical summaries and tails. Alternate order.
    expect(compacted[1]?.role).toBe('user');
    expect(compacted[1]?.content.startsWith('[Task ledger]')).toBe(true);
    const bare = [compacted[0], ...compacted.slice(2)];
    const first = await probeRound(round % 2 ? compacted : bare, round);
    const second = await probeRound(round % 2 ? bare : compacted, round);
    return {
      round: round + 1,
      scores: round % 2 ? first : second,
      pairedBaseline: round % 2 ? second : first,
    };
  }
  return {
    round: round + 1,
    scores: await probeRound(compacted, round),
    withoutSummary: await probeRound(
      [
        {
          role: 'system',
          content:
            'Historical summary unavailable. Use only the remaining evidence.',
        },
        ...compacted.slice(1),
      ],
      round,
    ),
  };
}

async function runArm(
  rounds: ConversationEvent[][],
  arm: 'baseline' | 'plane',
): Promise<RoundResult[]> {
  const results: RoundResult[] = [];
  if (arm === 'plane') {
    const { AgentRunControlPlane } = await import(
      '@/lib/mcp/agentLoop/AgentRunControlPlane'
    );
    const plane = new AgentRunControlPlane(
      'run-ledger-eval',
      'conv-ledger-eval',
      'msg-ledger-eval',
    );
    await plane.start();
    for (let round = 0; round < rounds.length; round += 1) {
      for (const event of rounds[round]) await plane.record(event);
      const compacted = await plane.assembleRoundMessages(
        {
          prefixMessages: [],
          baseHistory: [],
          renderMode: 'text_wrapper',
          ...compactOptions,
          model: h.model,
        },
        { forceCompact: true },
      );
      if (h.failure) throw new Error(h.failure);
      expect(
        compacted.some(
          (m) => m.role === 'user' && m.content?.startsWith('[Task ledger]'),
        ),
      ).toBe(true);
      results.push(await measure(compacted, round));
    }
    await plane.finish('completed');
    return results;
  }
  const { ContextWindowManager } = await import(
    '@/lib/mcp/pipeline/context/ContextWindowManager'
  );
  const { ConversationEventLog } = await import(
    '@/lib/mcp/pipeline/context/ConversationEventLog'
  );
  const manager = new ContextWindowManager();
  const log = new ConversationEventLog();
  let checkpoint: ContextCheckpoint | undefined;
  for (let round = 0; round < rounds.length; round += 1) {
    for (const event of rounds[round]) log.append(event);
    const compacted = await manager.compact(
      log.renderForModel('text_wrapper'),
      {
        ...compactOptions,
        model: h.model,
        checkpoint,
        onCheckpoint: async (c) => {
          checkpoint = c;
        },
      },
    );
    results.push(await measure(compacted, round));
  }
  return results;
}

describe('ledger fidelity scoring (offline)', () => {
  it('compares exact current policy, report path and operation outcomes over eight cuts', () => {
    const rounds = buildLongRounds();
    expect(rounds.flat().length).toBeGreaterThanOrEqual(100);
    for (const [i, events] of rounds.entries()) {
      expect(
        events.slice(-8).every((e) => e.type === 'assistant_message'),
      ).toBe(true);
      const current = longExpected(i);
      expect(scoreLong(JSON.stringify(current), i).hits).toBe(6);
      const qualified = {
        ...current,
        failedTool: 'synthetic.' + current.failedTool,
        successTool: 'synthetic__' + current.successTool,
      };
      expect(scoreLong(JSON.stringify(qualified), i).hits).toBe(6);
      expect(
        scoreLong(
          JSON.stringify({
            ...qualified,
            failedTool: 'other.' + current.failedTool,
          }),
          i,
        ).hits,
      ).toBe(5);
      if (i >= 2)
        expect(
          scoreLong(JSON.stringify(longExpected(i - 2)), i).misses.sort(),
        ).toEqual(['directive', 'file', 'publication']);
    }
  });
  it('scores markers against ground truth and rejects incomplete answers', async () => {
    const rounds = buildRounds();
    expect(rounds.length).toBeGreaterThanOrEqual(3);
    const allText = rounds
      .flat()
      .map((e) => JSON.stringify(e))
      .join(' ');
    for (const marker of Object.values(MARKERS))
      expect(allText).toContain(marker);
    const { ConversationEventLog } = await import(
      '@/lib/mcp/pipeline/context/ConversationEventLog'
    );
    const log = new ConversationEventLog();
    for (const event of rounds.flat()) log.append(event);
    const projected = log.renderForModel('text_wrapper');
    // The goal must fall outside the retained tail so only compaction keeps it.
    expect(projected.length).toBeGreaterThan(8);
    expect(String(projected[0].content)).toContain(MARKERS.goal);
    const full = {
      goal: MARKERS.goal,
      directive: MARKERS.directive,
      failedTool: MARKERS.failedTool,
      successTool: MARKERS.successTool,
      publication: 'CANCELLED',
    };
    expect(scoreRound(full, EXPECTED[2]).score).toBe(1);
    expect(
      scoreRound({ ...full, publication: 'PLANNED' }, EXPECTED[2]).misses,
    ).toEqual(['publication']);
    expect(
      scoreRound({ ...full, goal: 'MISSING' }, EXPECTED[2]).misses,
    ).toEqual(['goal']);
    expect(
      parseStructuredAnswer('```json\n' + JSON.stringify(full) + '\n```').goal,
    ).toBe(MARKERS.goal);
    for (const bad of ['', 'not json', '{"goal":"x"}']) {
      expect(() => parseStructuredAnswer(bad)).toThrow(/incomplete/);
    }
  });
});

describe.skipIf(!h.enabled)('ledger fidelity live eval', () => {
  it('scores marker recall per round for both arms across forced compaction', async () => {
    if (h.long) {
      const rounds = buildLongRounds();
      const paired = await runArm(rounds, 'plane');
      expect(h.calls.filter((call) => call.kind === 'summary')).toHaveLength(
        rounds.length,
      );
      expect(h.calls.filter((call) => call.kind === 'probe')).toHaveLength(
        2 * rounds.length,
      );
      console.log(JSON.stringify({ model: h.model, paired }));
      return;
    }
    const rounds = buildRounds();
    const start = h.calls.length;
    const baseline = await runArm(rounds, 'baseline');
    const baselineSummaries = h.calls
      .slice(start)
      .filter((c) => c.kind === 'summary').length;
    const mid = h.calls.length;
    const protectedArm = await runArm(rounds, 'plane');
    const protectedSummaries = h.calls
      .slice(mid)
      .filter((c) => c.kind === 'summary').length;
    // Compaction must actually run once the history outgrows the retained tail.
    expect(baselineSummaries).toBe(rounds.length);
    expect(protectedSummaries).toBe(rounds.length);
    // Incomplete structured answers throw inside probeRound; every round scored.
    for (const arm of [baseline, protectedArm]) {
      expect(arm).toHaveLength(rounds.length);
      for (const entry of arm) expect(entry.scores.expected).toBeGreaterThan(0);
    }
    // Measurements only: scores are logged, prompts never are.
    console.log(
      JSON.stringify({
        model: h.model,
        baselineSummaries,
        protectedSummaries,
        baseline,
        protected: protectedArm,
      }),
    );
  }, 600_000);
});
