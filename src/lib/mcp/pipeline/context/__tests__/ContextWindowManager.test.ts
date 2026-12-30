import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContextWindowManager,
  estimateTokens,
  fixedOverheadTokens,
} from '../ContextWindowManager';
import { legacyCharDivisorEstimate } from '@/lib/tokens/promptSize';
import { IncompleteResponseError } from '@/lib/llm/providers/incompleteResponse';
import { chat } from '@/lib/llm';
import { sha256Hex } from '@/lib/utils/sha256';
import type { Message } from '@/lib/llm/types';

vi.mock('@/lib/llm', () => ({ chat: vi.fn() }));
const manager = new ContextWindowManager();
const opts = {
  provider: 'test',
  model: 'Qwen3.8-Flash-Next',
  allowSummarize: true,
};
beforeEach(() => vi.resetAllMocks());

describe('context preservation', () => {
  it.each([8192, 32768, 262144])(
    'leaves small histories intact at %i tokens',
    async (contextWindowTokens) => {
      const history: Message[] = [{ role: 'user', content: 'hello' }];
      expect(
        await manager.compact(history, { ...opts, contextWindowTokens }),
      ).toBe(history);
      expect(chat).not.toHaveBeenCalled();
    },
  );

  it('counts tools, opaque protocol data and images', async () => {
    expect(
      estimateTokens([
        { role: 'user', content: '', images: ['x'.repeat(10000)] },
      ]),
    ).toBeGreaterThan(4000);
    expect(
      estimateTokens([
        {
          role: 'assistant',
          content: '',
          providerData: { reasoning_content: 'x'.repeat(10000) },
        },
      ]),
    ).toBeGreaterThan(4000);
    // 已知窗口下，提示词+工具定义占满窗口必须报错（证明工具确实被计入预算）。
    await expect(
      manager.compact([], {
        ...opts,
        contextWindowTokens: 8192,
        tools: ['x'.repeat(30000)],
      }),
    ).rejects.toThrow('预算不足');
    // 窗口未知时同样只做保守规划，不阻断发送。
    await expect(
      manager.compact([], { ...opts, tools: ['x'.repeat(30000)] }),
    ).resolves.toEqual([]);
  });

  it('rejects an oversized single turn without a fake summary when the window is known', async () => {
    const history: Message[] = [{ role: 'user', content: 'x'.repeat(25000) }];
    const snapshot = structuredClone(history);
    await expect(
      manager.compact(history, { ...opts, contextWindowTokens: 8192 }),
    ).rejects.toThrow('原始历史已保留');
    expect(history).toEqual(snapshot);
    expect(chat).not.toHaveBeenCalled();
  });

  it('never compacts or fails when the window is unknown', async () => {
    // 真实场景：服务端没上报窗口（或还没被记录）。没有依据时既不压缩历史，
    // 也不用猜测值让整轮发送失败——之前按 8K 猜，正常一轮会被误判超预算。
    const history: Message[] = [{ role: 'user', content: 'x'.repeat(25000) }];
    const snapshot = structuredClone(history);
    const result = await manager.compact(history, opts);
    expect(result).toBe(history);
    expect(history).toEqual(snapshot);
    expect(chat).not.toHaveBeenCalled();
  });

  const history: Message[] = [
    { role: 'user', content: 'Preserve these constraints. '.repeat(400) },
    { role: 'assistant', content: 'Prior work.' },
    { role: 'user', content: 'Continue.' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'a',
          type: 'function',
          function: { name: 'fs__read', arguments: '{}' },
        },
      ],
    },
    { role: 'tool', content: 'file contents', tool_call_id: 'a' },
  ];
  it('keeps the latest tool round together', async () => {
    vi.mocked(chat).mockResolvedValue({
      content: 'Constraints and prior work.',
    } as any);
    // 压缩必须以真实窗口为依据：窗口未知时不压缩（见下一条测试）。
    const result = await manager.compact(history, {
      ...opts,
      contextWindowTokens: 8192,
      maxInputTokens: 3000,
      keepLastN: 1,
    });
    // The kept tail starts at the head of the latest complete tool round
    // (assistant.tool_calls plus its tool result), not at the older user
    // message: a complete round is a legal boundary on its own.
    expect(result.slice(1)).toEqual(history.slice(3));
    expect(chat).toHaveBeenCalledOnce();
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]?.[2] || []);
    expect(prompt).not.toContain('file contents');
  });

  it('propagates summary failure instead of discarding constraints', async () => {
    vi.mocked(chat).mockRejectedValue(new Error('model offline'));
    const snapshot = structuredClone(history);
    await expect(
      manager.compact(history, {
        ...opts,
        contextWindowTokens: 8192,
        maxInputTokens: 3000,
        keepLastN: 1,
      }),
    ).rejects.toThrow('model offline');
    expect(history).toEqual(snapshot);
  });

  it('rejects an empty summary and over-budget summary output', async () => {
    vi.mocked(chat)
      .mockResolvedValueOnce({ content: '' } as any)
      .mockResolvedValueOnce({ content: 'x'.repeat(15000) } as any);
    await expect(
      manager.compact(history, {
        ...opts,
        contextWindowTokens: 8192,
        maxInputTokens: 3000,
        keepLastN: 1,
      }),
    ).rejects.toThrow('空摘要');
    await expect(
      manager.compact(history, {
        ...opts,
        contextWindowTokens: 8192,
        maxInputTokens: 3000,
        keepLastN: 1,
      }),
    ).rejects.toThrow('压缩后仍超出');
  });

  const longHistory = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as Message['role'],
      content: `MSG-${i} ${'x'.repeat(800)}`,
    }));

  it('reuses the checkpoint without another summary request when nothing changed', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history = longHistory(12);
    let checkpoint: any;
    await manager.compact(history, {
      ...opts,
      contextWindowTokens: 8192,
      maxInputTokens: 3000,
      keepLastN: 1,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    expect(checkpoint?.summary).toBe('S1');
    const callsAfterFirst = vi.mocked(chat).mock.calls.length;

    const info: any = {};
    const again = await manager.compact(history, {
      ...opts,
      contextWindowTokens: 8192,
      maxInputTokens: 3000,
      keepLastN: 1,
      checkpoint,
      onCompacted: (i) => {
        info.value = i;
      },
    });

    expect(vi.mocked(chat).mock.calls.length).toBe(callsAfterFirst);
    expect(info.value?.reused).toBe(true);
    expect(String((again[0] as any).content)).toContain(
      '[Conversation summary]',
    );
  });

  it('continues from an older checkpoint instead of re-summarizing the whole history', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    let checkpoint: any;
    await manager.compact(longHistory(12), {
      ...opts,
      contextWindowTokens: 8192,
      maxInputTokens: 3000,
      keepLastN: 1,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });

    // 会话继续：只追加了两条新消息，被压缩的那段前缀没变。
    vi.mocked(chat).mockResolvedValue({ content: 'S2' } as any);
    const info: any = {};
    await manager.compact(longHistory(14), {
      ...opts,
      compactThreshold: 10,
      contextWindowTokens: 8192,
      maxInputTokens: 3000,
      keepLastN: 1,
      checkpoint,
      onCompacted: (i) => {
        info.value = i;
      },
    });

    const prompt = JSON.stringify(vi.mocked(chat).mock.calls.at(-1)?.[2] || []);
    // 旧摘要被带上继续写，且最早的消息不再重复送进摘要请求。
    expect(prompt).toContain('[Existing summary]');
    expect(prompt).toContain('S1');
    expect(prompt).not.toContain('MSG-0');
    expect(info.value?.reused).toBe(false);
    expect(info.value?.coveredMessages).toBeGreaterThan(
      checkpoint.coveredMessages,
    );
  });
});

describe('fixed overhead', () => {
  it('sizes English tool schemas at the English divisor', () => {
    // A schema blob big enough that the divisor is unmistakable: 4000 ASCII characters
    // is about 1000 tokens, not the 1600 a Chinese-text divisor would claim.
    const tools = [{ name: 'x', description: 'a'.repeat(4000) }];
    const overhead = fixedOverheadTokens([], tools);
    expect(overhead).toBeGreaterThanOrEqual(950);
    expect(overhead).toBeLessThanOrEqual(1050);
    expect(legacyCharDivisorEstimate(tools)).toBeGreaterThan(1500);
  });

  it('still counts the prompt prefix', () => {
    const tools = [{ name: 'x', description: 'a'.repeat(400) }];
    const prefix: Message[] = [{ role: 'system', content: 'b'.repeat(800) }];
    expect(fixedOverheadTokens(prefix, tools)).toBeGreaterThan(
      fixedOverheadTokens([], tools),
    );
  });
});

// One native-tool round: an assistant message carrying tool_calls plus the
// tool result answering it. Both halves must stay on the same side of a
// compaction split.
const toolRound = (index: number, size = 1400): Message[] => [
  {
    role: 'assistant',
    content: '',
    tool_calls: [
      {
        id: `c${index}`,
        type: 'function',
        function: { name: 'fs__read', arguments: '{}' },
      },
    ],
  },
  {
    role: 'tool',
    content: `OUT-${index} ${'x'.repeat(size)}`,
    tool_call_id: `c${index}`,
  },
];

// A long single turn: the goal user message followed by native tool rounds.
// After the goal there is no further user message, so the old
// walk-back-to-user split could never compact this shape.
const singleTurnHistory = (rounds: number): Message[] => [
  { role: 'user', content: `GOAL-MARKER finish the task. ${'g'.repeat(300)}` },
  ...Array.from({ length: rounds }, (_, i) => toolRound(i)).flat(),
];

const alternating = (count: number): Message[] =>
  Array.from({ length: count }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as Message['role'],
    content: `MSG-${i} ${'x'.repeat(750)}`,
  }));

// window 8192 => capacity 5488; maxInputTokens 3000 => budget 3000.
const windowOpts = {
  ...opts,
  contextWindowTokens: 8192,
  maxInputTokens: 3000,
  keepLastN: 2,
};

describe('single-turn compression at tool boundaries', () => {
  it('never splits native calls across the summary requests themselves', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1', raw: null });
    const history: Message[] = [
      { role: 'user', content: 'x'.repeat(12500) },
      ...toolRound(1, 2300),
      ...toolRound(2, 200),
      ...toolRound(3, 200),
    ];
    await manager.compact(history, windowOpts);
    expect(vi.mocked(chat).mock.calls.length).toBeGreaterThan(1);
    for (const [, , prompt] of vi.mocked(chat).mock.calls) {
      const ids = prompt.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []);
      expect(
        prompt.filter((m) => m.role === 'tool').map((m) => m.tool_call_id),
      ).toEqual(ids);
    }
  });

  it('keeps the most recent complete batch when the usual tail alone exceeds budget', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1', raw: null });
    const history = singleTurnHistory(8);
    const result = await manager.compact(history, {
      ...windowOpts,
      maxInputTokens: 1600,
      keepLastN: 8,
    });
    expect(result.slice(-2)).toEqual(history.slice(-2));
    expect(estimateTokens(result)).toBeLessThanOrEqual(1600);
  });

  it('does not publish an unusable checkpoint', async () => {
    vi.mocked(chat).mockResolvedValue({
      content: 'S'.repeat(10000),
      raw: null,
    });
    const onCheckpoint = vi.fn();
    await expect(
      manager.compact(singleTurnHistory(5), { ...windowOpts, onCheckpoint }),
    ).rejects.toThrow();
    expect(onCheckpoint).not.toHaveBeenCalled();
  });
  it('compacts a long native-tool turn at the latest complete round', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history = singleTurnHistory(5);
    // Over the budget on purpose: the old code rejected this shape instead
    // of compacting it because no user message followed the goal.
    expect(estimateTokens(history)).toBeGreaterThan(3000);
    const result = await manager.compact(history, windowOpts);
    expect(chat).toHaveBeenCalledOnce();
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]?.[2] || []);
    // The goal and the older rounds are summarized...
    expect(prompt).toContain('GOAL-MARKER');
    expect(prompt).toContain('OUT-0');
    // ...while the newest complete round stays verbatim in the tail.
    expect(prompt).not.toContain('OUT-4');
    expect(result[0]?.role).toBe('system');
    expect(String(result[0]?.content)).toContain('[Conversation summary]');
    expect(result.slice(1)).toEqual(history.slice(9));
  });

  it('rejects instead of splitting an unanswered tool call', async () => {
    const history: Message[] = [
      { role: 'user', content: 'x'.repeat(9000) },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'c0',
            type: 'function',
            function: { name: 'fs__write', arguments: '{}' },
          },
        ],
      },
    ];
    const snapshot = structuredClone(history);
    await expect(
      manager.compact(history, { ...windowOpts, keepLastN: 1 }),
    ).rejects.toThrow('原始历史已保留');
    expect(history).toEqual(snapshot);
    expect(chat).not.toHaveBeenCalled();
  });

  it('compacts a prompt-track turn whose tool results are user messages', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history: Message[] = [
      { role: 'user', content: 'GOAL-PROMPT finish the task.' },
      { role: 'assistant', content: 'working' },
      ...Array.from({ length: 5 }, (_, i) => ({
        role: 'user' as const,
        content: `[Tool result]\nTool: fs.read\nResult: OUT-${i} ${'x'.repeat(1400)}`,
      })),
    ];
    expect(estimateTokens(history)).toBeGreaterThan(2400);
    const result = await manager.compact(history, windowOpts);
    expect(chat).toHaveBeenCalledOnce();
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]?.[2] || []);
    expect(prompt).toContain('GOAL-PROMPT');
    expect(prompt).not.toContain('OUT-4');
    expect(result.slice(1)).toEqual(history.slice(-2));
  });
});

describe('compaction threshold and switches', () => {
  it('can intervene at the threshold before eight messages without splitting the latest turn', async () => {
    const history = alternating(6);
    vi.mocked(chat).mockResolvedValue({ content: 'summary' } as any);
    const result = await manager.compact(history, {
      ...windowOpts,
      keepLastN: 8,
      compactThreshold: 60,
    });
    expect(chat).toHaveBeenCalledOnce();
    expect(result.at(-1)).toEqual(history.at(-1));
  });

  it('keeps a fitting request intact if proactive summarization fails', async () => {
    const history = alternating(8);
    const onDeferred = vi.fn();
    vi.mocked(chat).mockRejectedValue(new Error('offline'));
    expect(await manager.compact(history, { ...windowOpts, onDeferred })).toBe(
      history,
    );
    expect(onDeferred).toHaveBeenCalledOnce();
    await expect(
      manager.compact(singleTurnHistory(8), { ...windowOpts, onDeferred }),
    ).rejects.toThrow();
    expect(onDeferred).toHaveBeenCalledOnce();
  });
  it('measures the reused summary and new tail before deciding to summarize again', async () => {
    const history = alternating(8);
    let checkpoint:
      | import('../ContextWindowManager').ContextCheckpoint
      | undefined;
    vi.mocked(chat).mockResolvedValue({ content: 'short summary' } as any);
    await manager.compact(history, {
      ...windowOpts,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    const onUsage = vi.fn();
    const grown = [...history, { role: 'user' as const, content: 'more' }];
    const result = await manager.compact(grown, {
      ...windowOpts,
      checkpoint,
      onUsage,
    });
    expect(chat).toHaveBeenCalledOnce();
    expect(result.at(-1)?.content).toBe('more');
    expect(result[0].content).toContain('short summary');
    expect(onUsage).toHaveBeenCalledWith(
      estimateTokens(result),
      expect.any(Number),
    );
  });
  it('leaves history under the default 80% threshold untouched', async () => {
    const history = alternating(6);
    expect(estimateTokens(history)).toBeLessThanOrEqual(2400);
    expect(await manager.compact(history, windowOpts)).toBe(history);
    expect(chat).not.toHaveBeenCalled();
  });

  it('compacts the same history when the threshold is lowered', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history = alternating(6);
    const result = await manager.compact(history, {
      ...windowOpts,
      compactThreshold: 50,
    });
    expect(chat).toHaveBeenCalledOnce();
    expect(result[0]?.role).toBe('system');
  });

  it('raises the trigger with a higher threshold', async () => {
    const history = alternating(8);
    const used = estimateTokens(history);
    expect(used).toBeGreaterThan(2400);
    expect(used).toBeLessThanOrEqual(2700);
    expect(
      await manager.compact(history, { ...windowOpts, compactThreshold: 90 }),
    ).toBe(history);
    expect(chat).not.toHaveBeenCalled();
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    expect(await manager.compact(history, windowOpts)).not.toBe(history);
    expect(chat).toHaveBeenCalledOnce();
  });

  it('skips automatic compaction when autoCompact is off', async () => {
    const history = alternating(8);
    expect(estimateTokens(history)).toBeGreaterThan(2400);
    expect(
      await manager.compact(history, { ...windowOpts, autoCompact: false }),
    ).toBe(history);
    expect(chat).not.toHaveBeenCalled();
  });

  it('still compacts a manual request when autoCompact is off', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history = alternating(6);
    const result = await manager.compact(history, {
      ...windowOpts,
      autoCompact: false,
      forceCompact: true,
    });
    expect(chat).toHaveBeenCalledOnce();
    expect(result[0]?.role).toBe('system');
  });

  it('compacts below the automatic threshold when forceCompact is set', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history = alternating(6);
    const result = await manager.compact(history, {
      ...windowOpts,
      forceCompact: true,
    });
    expect(chat).toHaveBeenCalledOnce();
    expect(result[0]?.role).toBe('system');
  });
});

describe('abort support', () => {
  it('discards even the last summary if cancellation arrives in flight', async () => {
    const ctrl = new AbortController();
    const onCheckpoint = vi.fn();
    vi.mocked(chat).mockImplementationOnce(async () => {
      ctrl.abort();
      return { content: 'stale summary', raw: null };
    });
    await expect(
      manager.compact(singleTurnHistory(5), {
        ...windowOpts,
        signal: ctrl.signal,
        onCheckpoint,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(onCheckpoint).not.toHaveBeenCalled();
  });
  it('throws before summarizing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const onCheckpoint = vi.fn();
    await expect(
      manager.compact(singleTurnHistory(5), {
        ...windowOpts,
        signal: controller.signal,
        onCheckpoint,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(chat).not.toHaveBeenCalled();
    expect(onCheckpoint).not.toHaveBeenCalled();
  });

  it('stops between segments when the run is cancelled mid-summary', async () => {
    const controller = new AbortController();
    vi.mocked(chat).mockImplementation(async () => {
      controller.abort();
      return { content: 'S1' } as any;
    });
    // Prefix big enough to require two summary requests.
    const history: Message[] = [
      { role: 'user', content: 'x'.repeat(7000) },
      ...Array.from({ length: 5 }, (_, i) => toolRound(i, 1600)).flat(),
    ];
    const onCheckpoint = vi.fn();
    await expect(
      manager.compact(history, {
        ...windowOpts,
        signal: controller.signal,
        onCheckpoint,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(chat).toHaveBeenCalledOnce();
    expect(onCheckpoint).not.toHaveBeenCalled();
  });

  it('fires onCompactionStart right before each summary request', async () => {
    const calls: string[] = [];
    vi.mocked(chat).mockImplementation(async () => {
      calls.push('chat');
      return { content: 'S1' } as any;
    });
    await manager.compact(singleTurnHistory(5), {
      ...windowOpts,
      onCompactionStart: () => {
        calls.push('start');
      },
    });
    expect(calls).toEqual(['start', 'chat']);
  });
});

describe('checkpoint validity within a single turn', () => {
  it('continues from the checkpoint when the turn grows by one tool round', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history = singleTurnHistory(5);
    let checkpoint: any;
    await manager.compact(history, {
      ...windowOpts,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    expect(checkpoint?.coveredMessages).toBe(9);

    vi.mocked(chat).mockResolvedValue({ content: 'S2' } as any);
    const grown = [...history, ...toolRound(5)];
    const info: any = {};
    await manager.compact(grown, {
      ...windowOpts,
      compactThreshold: 10,
      checkpoint,
      onCompacted: (i) => {
        info.value = i;
      },
    });

    const prompt = JSON.stringify(vi.mocked(chat).mock.calls.at(-1)?.[2] || []);
    // The old summary seeds the new one; the already-covered segment (with
    // the goal) is not re-sent.
    expect(prompt).toContain('[Existing summary]');
    expect(prompt).toContain('S1');
    expect(prompt).not.toContain('GOAL-MARKER');
    expect(prompt).not.toContain('OUT-3');
    expect(info.value?.reused).toBe(false);
    expect(info.value?.coveredMessages).toBe(11);
  });
});

describe('structured summary sections and touched-file list', () => {
  const longHistory = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as Message['role'],
      content: `MSG-${i} ${'x'.repeat(800)}`,
    }));

  // A covered region carrying a tool round whose arguments name files: the
  // mechanical file list must come from the calls, never from the model.
  const historyWithFiles: Message[] = [
    { role: 'user', content: `GOAL compact this. ${'g'.repeat(700)}` },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'f1',
          type: 'function',
          function: {
            name: 'fs__write',
            arguments: JSON.stringify({
              file_path: '/repo/src/a.ts',
              paths: ['/repo/README.md'],
            }),
          },
        },
      ],
    },
    { role: 'tool', content: 'written', tool_call_id: 'f1' },
    ...alternating(6),
  ];

  it('asks for the fixed work-checkpoint sections on the initial summary', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    await manager.compact(alternating(6), {
      ...windowOpts,
      keepLastN: 8,
      compactThreshold: 60,
    });
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]?.[2] || []);
    for (const header of [
      '## Goal',
      '## Constraints & Preferences',
      '## Progress',
      '### Done',
      '### In Progress',
      '### Blocked',
      '## Key Decisions',
      '## Next Steps',
      '## Critical Context',
    ]) {
      expect(prompt).toContain(header);
    }
    // Verbatim preservation is one of the fixed rules, not optional prose.
    expect(prompt).toContain('verbatim');
  });

  it('uses the update instruction when merging into an existing summary', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    let checkpoint: any;
    await manager.compact(longHistory(12), {
      ...windowOpts,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    vi.mocked(chat).mockResolvedValue({ content: 'S2' } as any);
    await manager.compact(longHistory(14), {
      ...windowOpts,
      compactThreshold: 10,
      checkpoint,
    });
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls.at(-1)?.[2] || []);
    expect(prompt).toContain('merge into the existing summary');
    expect(prompt).not.toContain('Use exactly these sections');
  });

  it('injects the notice and the file list, and never puts the list in the summary prompt', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    let checkpoint: any;
    const result = await manager.compact(historyWithFiles, {
      ...windowOpts,
      compactThreshold: 50,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]?.[2] || []);
    // The model never manages the file list: no list shape in its prompt.
    expect(prompt).not.toContain('<files-touched>');
    expect(checkpoint.files).toEqual(['/repo/src/a.ts', '/repo/README.md']);
    const injected = String(result[0].content);
    expect(injected).toContain('[Conversation summary]');
    expect(injected).toContain('compacted into the summary below');
    expect(injected).toContain('<files-touched>');
    expect(injected).toContain('/repo/src/a.ts');
    expect(injected).toContain('</files-touched>');
  });

  it('re-injects stored files in both reuse paths and round-trips them through storage', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    let checkpoint: any;
    await manager.compact(historyWithFiles, {
      ...windowOpts,
      compactThreshold: 50,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    // Round-trip through the JSON payload the event store persists.
    const restored: any = JSON.parse(JSON.stringify(checkpoint));

    // intact reuse in compact(): fingerprint match, no new summary request.
    const calls = vi.mocked(chat).mock.calls.length;
    const intact = await manager.compact(historyWithFiles, {
      ...windowOpts,
      checkpoint: restored,
    });
    expect(vi.mocked(chat).mock.calls.length).toBe(calls);
    expect(String(intact[0].content)).toContain('<files-touched>');
    expect(String(intact[0].content)).toContain('/repo/src/a.ts');

    // checkpoint reuse inside summarize(): forceCompact reaches it directly.
    const forced = await manager.compact(historyWithFiles, {
      ...windowOpts,
      checkpoint: restored,
      forceCompact: true,
    });
    expect(vi.mocked(chat).mock.calls.length).toBe(calls);
    expect(String(forced[0].content)).toContain('<files-touched>');
  });

  it('treats a legacy checkpoint without files as an empty list', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    let checkpoint: any;
    await manager.compact(historyWithFiles, {
      ...windowOpts,
      compactThreshold: 50,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    const legacy = { ...checkpoint };
    delete legacy.files;
    const result = await manager.compact(historyWithFiles, {
      ...windowOpts,
      checkpoint: legacy,
      forceCompact: true,
    });
    expect(String(result[0].content)).toContain(
      'compacted into the summary below',
    );
    expect(String(result[0].content)).not.toContain('<files-touched>');
  });

  it('merges the seed summary files with the newly covered ones', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const base: Message[] = [
      { role: 'user', content: `GOAL. ${'g'.repeat(700)}` },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'f1',
            type: 'function',
            function: {
              name: 'fs__write',
              arguments: '{"file_path":"/repo/old.ts"}',
            },
          },
        ],
      },
      { role: 'tool', content: 'written', tool_call_id: 'f1' },
      ...alternating(4),
    ];
    let checkpoint: any;
    await manager.compact(base, {
      ...windowOpts,
      compactThreshold: 50,
      onCheckpoint: async (cp) => {
        checkpoint = cp;
      },
    });
    expect(checkpoint.files).toEqual(['/repo/old.ts']);

    vi.mocked(chat).mockResolvedValue({ content: 'S2' } as any);
    const grown: Message[] = [
      ...base,
      { role: 'user', content: 'more work' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'f2',
            type: 'function',
            function: {
              name: 'fs__write',
              arguments: '{"path":"/repo/new.ts"}',
            },
          },
        ],
      },
      { role: 'tool', content: 'ok', tool_call_id: 'f2' },
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'done' },
    ];
    let updated: any;
    await manager.compact(grown, {
      ...windowOpts,
      compactThreshold: 10,
      checkpoint,
      onCheckpoint: async (cp) => {
        updated = cp;
      },
    });
    expect(updated.files).toEqual(['/repo/old.ts', '/repo/new.ts']);
  });

  it('never checkpoints a summary that failed with an incomplete response', async () => {
    // A history that fits the budget but crosses the trigger: the deferred
    // path may continue intact, but a failed summary must not persist.
    const history = alternating(8);
    const onCheckpoint = vi.fn();
    const onDeferred = vi.fn();
    vi.mocked(chat).mockRejectedValue(new IncompleteResponseError('length'));
    expect(
      await manager.compact(history, {
        ...windowOpts,
        onCheckpoint,
        onDeferred,
      }),
    ).toBe(history);
    expect(chat).toHaveBeenCalledOnce();
    expect(onDeferred).toHaveBeenCalledOnce();
    expect(onCheckpoint).not.toHaveBeenCalled();
  });
});

describe('autoCompact-off checkpoint reuse and bounded file metadata', () => {
  // A checkpoint whose fingerprint actually matches the covered prefix.
  const validCheckpoint = async (
    history: Message[],
    coveredMessages: number,
    files: string[],
  ) => ({
    summary: 'SUM',
    coveredMessages,
    historyFingerprint: await sha256Hex(
      JSON.stringify(history.slice(0, coveredMessages)),
    ),
    files,
  });

  const filesHistory: Message[] = [
    { role: 'user', content: 'goal' },
    { role: 'user', content: 'continue.' },
  ];

  it('reuses a validated checkpoint with autoCompact off without generating', async () => {
    const history: Message[] = [
      { role: 'user', content: 'goal' },
      { role: 'user', content: 'middle' },
      { role: 'user', content: 'tail one' },
      { role: 'user', content: 'tail two' },
    ];
    const checkpoint = await validCheckpoint(history, 2, [
      '/repo/one.ts',
      '/repo/two.ts',
    ]);
    const onCompacted = vi.fn();
    const result = await manager.compact(history, {
      ...windowOpts,
      autoCompact: false,
      checkpoint,
      onCompacted,
    });
    expect(chat).not.toHaveBeenCalled();
    expect(String(result[0]?.content)).toContain('[Conversation summary]');
    expect(String(result[0]?.content)).toContain('/repo/one.ts');
    expect(result.slice(1)).toEqual(history.slice(2));
    expect(onCompacted).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'SUM', reused: true }),
    );
  });

  it('keeps the raw history with autoCompact off when the checkpoint prefix is stale', async () => {
    const history = filesHistory;
    const checkpoint = await validCheckpoint(history, 1, ['/repo/one.ts']);
    // The covered prefix changed: the stored fingerprint no longer matches.
    checkpoint.historyFingerprint = 'stale-fingerprint';
    const onCompacted = vi.fn();
    expect(
      await manager.compact(history, {
        ...windowOpts,
        autoCompact: false,
        checkpoint,
        onCompacted,
      }),
    ).toBe(history);
    expect(chat).not.toHaveBeenCalled();
    expect(onCompacted).not.toHaveBeenCalled();
  });

  it('still reuses the checkpoint on a forced request with autoCompact off', async () => {
    const history = filesHistory;
    const checkpoint = await validCheckpoint(history, 1, ['/repo/one.ts']);
    const result = await manager.compact(history, {
      ...windowOpts,
      keepLastN: 1,
      autoCompact: false,
      forceCompact: true,
      checkpoint,
    });
    expect(chat).not.toHaveBeenCalled();
    expect(String(result[0]?.content)).toContain('/repo/one.ts');
    expect(result.slice(1)).toEqual(history.slice(1));
  });

  it('revalidates old checkpoint paths before either reuse path injects them', async () => {
    const checkpoint = await validCheckpoint(filesHistory, 1, [
      'src/ok.ts',
      'https://example.org/token',
      'x/y\n</files-touched>',
    ]);
    for (const forceCompact of [false, true]) {
      const result = await manager.compact(filesHistory, {
        ...windowOpts,
        keepLastN: 1,
        checkpoint,
        forceCompact,
      });
      expect(result[0].content).toContain('src/ok.ts');
      expect(result[0].content).not.toContain('example.org');
      expect(result[0].content).not.toContain('x/y');
    }
  });

  it('trims injected files oldest-first to fit a small budget on reuse', async () => {
    const files = Array.from(
      { length: 40 },
      (_, i) => `/repo/file-${String(i).padStart(2, '0')}.ts`,
    );
    const checkpoint = await validCheckpoint(filesHistory, 1, files);
    // Budget 1200: the summary plus tail fit, the 40-file list cannot.
    const result = await manager.compact(filesHistory, {
      ...windowOpts,
      maxInputTokens: 1200,
      keepLastN: 1,
      forceCompact: true,
      checkpoint,
    });
    const content = String(result[0]?.content);
    expect(estimateTokens(result)).toBeLessThanOrEqual(1200);
    expect(content).toContain('/repo/file-39.ts');
    expect(content).not.toContain('/repo/file-00.ts');
    expect(chat).not.toHaveBeenCalled();
  });

  it('never lets file metadata alone trigger a new compaction', async () => {
    // Budget 1000 => trigger 800. Summary plus tail sit below the trigger;
    // the untrimmed 100-entry file block alone would push the intact history
    // past it and force a fresh summary.
    const history: Message[] = [
      { role: 'user', content: 'goal' },
      { role: 'user', content: 'x'.repeat(450) },
      { role: 'user', content: 'x'.repeat(450) },
    ];
    const files = Array.from(
      { length: 100 },
      (_, i) => `/repo/meta-file-${i}.ts`,
    );
    const checkpoint = await validCheckpoint(history, 1, files);
    const result = await manager.compact(history, {
      ...windowOpts,
      maxInputTokens: 1000,
      keepLastN: 2,
      checkpoint,
    });
    expect(chat).not.toHaveBeenCalled();
    expect(estimateTokens(result)).toBeLessThan(800);
    const content = String(result[0]?.content);
    expect(content).not.toContain('/repo/meta-file-0.ts');
    expect(content).toContain('/repo/meta-file-99.ts');
  });

  it('merges caller historyFiles for the covered prefix only, out of prompt and hash', async () => {
    vi.mocked(chat).mockResolvedValue({ content: 'S1' } as any);
    const history: Message[] = [
      { role: 'user', content: 'goal' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'n1',
            type: 'function',
            function: {
              name: 'fs__read',
              arguments: '{"path":"/native/seen.ts"}',
            },
          },
        ],
      },
      { role: 'tool', content: 'ok', tool_call_id: 'n1' },
      { role: 'user', content: 'latest' },
    ];
    const snapshot = structuredClone(history);
    const onCheckpoint = vi
      .fn<
        (
          value: import('../ContextWindowManager').ContextCheckpoint,
        ) => Promise<void>
      >()
      .mockResolvedValue(undefined);
    const result = await manager.compact(history, {
      ...windowOpts,
      keepLastN: 1,
      forceCompact: true,
      // Aligned with `messages`; the entry for the uncovered message must be
      // ignored even though it is present.
      historyFiles: [['/caller/covered.ts'], [], [], ['/caller/uncovered.ts']],
      onCheckpoint,
    });
    expect(history).toEqual(snapshot);
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]?.[2] || []);
    expect(prompt).not.toContain('<files-touched>');
    expect(prompt).not.toContain('/caller/covered.ts');
    expect(prompt).not.toContain('/caller/uncovered.ts');
    const saved = onCheckpoint.mock.calls[0]?.[0];
    expect(saved.coveredMessages).toBe(3);
    expect(saved.historyFingerprint).toBe(
      await sha256Hex(JSON.stringify(history.slice(0, 3))),
    );
    expect(saved.files).toEqual(
      expect.arrayContaining(['/caller/covered.ts', '/native/seen.ts']),
    );
    expect(saved.files).not.toContain('/caller/uncovered.ts');
    const injected = String(result[0]?.content);
    expect(injected).toContain('/caller/covered.ts');
    expect(injected).not.toContain('/caller/uncovered.ts');
    expect(result.slice(1)).toEqual(history.slice(3));
  });
});
