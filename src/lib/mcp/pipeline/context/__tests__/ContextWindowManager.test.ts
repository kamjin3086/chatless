import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContextWindowManager,
  estimateTokens,
  fixedOverheadTokens,
} from '../ContextWindowManager';
import { legacyCharDivisorEstimate } from '@/lib/tokens/promptSize';
import { chat } from '@/lib/llm';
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
