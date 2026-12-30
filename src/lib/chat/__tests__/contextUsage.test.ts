import type { ContextUsageSample } from '@/store/contextCompactionStore';
import type { Message } from '@/types/chat';
import { describe, expect, it } from 'vitest';
import {
  buildContextHistory,
  canCompactContext,
  contextCompressionBlock,
  contextMeter,
  contextSnapshot,
  estimateContextTokens,
  estimateTokens,
  latestMeasuredUsage,
  sumSessionTokenUsage,
} from '../contextUsage';

const msg = (
  index: number,
  role: 'user' | 'assistant' = index % 2 ? 'assistant' : 'user',
): Message => ({
  id: `m${index}`,
  conversation_id: 'c',
  role,
  content: `message ${index}`,
  created_at: index,
  updated_at: index,
  status: 'sent',
});

describe('composer context usage', () => {
  it('shows estimated budget percentages without rounding across the configured threshold', () => {
    expect(contextMeter(436, 262144, 80)).toEqual({
      label: '1%',
      tone: 'normal',
    });
    expect(contextMeter(0, 1000, 80).label).toBe('0%');
    expect(contextMeter(200, 1000, 80).label).toBe('20%');
    expect(contextMeter(799, 1000, 80)).toEqual({
      label: '79%',
      tone: 'warning',
    });
    expect(contextMeter(650, 1000, 65).tone).toBe('critical');
    expect(contextMeter(0, undefined, 80).label).toBe('—');
  });
  it('sums reported request and response tokens for the current conversation', () => {
    const turns = [
      { conversationId: 'c', promptTokens: 1200, completionTokens: 240 },
      { conversationId: 'other', promptTokens: 999, completionTokens: 999 },
      { conversationId: 'c', promptTokens: 800, completionTokens: 160 },
    ] as never;
    expect(sumSessionTokenUsage(turns, 'c')).toEqual({
      promptTokens: 2000,
      completionTokens: 400,
    });
    expect(sumSessionTokenUsage(turns, 'missing')).toEqual({
      promptTokens: undefined,
      completionTokens: undefined,
    });
  });
  it('projects only the latest version of user/assistant messages with document context', () => {
    const history = buildContextHistory([
      {
        ...msg(1, 'user'),
        version_group_id: 'g',
        version_index: 0,
        content: 'old',
      },
      {
        ...msg(1, 'user'),
        version_group_id: 'g',
        version_index: 1,
        content: 'new',
        context_data: 'attachment text',
        images: ['data:image/png;base64,abc'],
      },
    ]);
    expect(history).toEqual([
      {
        role: 'user',
        content: 'new\n\n[Document Context]\nattachment text',
        images: ['data:image/png;base64,abc'],
      },
    ]);
    expect(estimateContextTokens([msg(1), msg(2)])).toBeGreaterThan(0);
  });

  it('allows compaction when a known window and older complete history exist', () => {
    expect(canCompactContext([], 128000)).toBe(false);
    expect(canCompactContext([msg(0)], 128000)).toBe(false);
    expect(
      canCompactContext(
        Array.from({ length: 9 }, (_, i) => msg(i)),
        undefined,
      ),
    ).toBe(false);
    // A couple of short messages past the tail have nothing worth summarizing:
    // the head cannot pay for its own summary request (issue-reported 1% case).
    expect(
      canCompactContext(
        Array.from({ length: 9 }, (_, i) => msg(i)),
        128000,
      ),
    ).toBe(false);
    expect(canCompactContext([msg(0), msg(1)], 8192)).toBe(false);
    const huge = [
      { ...msg(0), content: 'x'.repeat(30000) },
      { ...msg(1), content: 'y'.repeat(30000) },
    ];
    expect(canCompactContext(huge, 8192)).toBe(true);
  });
});

describe('contextCompressionBlock', () => {
  const short = Array.from({ length: 9 }, (_, i) => msg(i));

  it('reports an unknown window and an empty history as window-unknown', () => {
    expect(contextCompressionBlock(short, undefined)).toBe('window-unknown');
    expect(contextCompressionBlock(short, 0)).toBe('window-unknown');
    expect(contextCompressionBlock([], 128000)).toBe('window-unknown');
  });

  it('reports nothing-to-summarize inside the kept tail below the pressure line', () => {
    expect(
      contextCompressionBlock(
        Array.from({ length: 5 }, (_, i) => msg(i)),
        128000,
      ),
    ).toBe('nothing-to-summarize');
    // Past 85% of the budget even a short history can be trimmed by whole units.
    const dense = [
      { ...msg(0), content: 'x'.repeat(9000) },
      { ...msg(1), content: 'y'.repeat(9000) },
    ];
    expect(contextCompressionBlock(dense, 8192)).toBe(null);
  });

  it('blocks a small head on a big window by the token floor, not a percentage', () => {
    // 1% of a 200k window: the head is four short messages, far below the
    // max(1500, budget * 0.1) floor.
    expect(
      contextCompressionBlock(
        Array.from({ length: 12 }, (_, i) => msg(i)),
        200000,
      ),
    ).toBe('usage-too-low');
    // The same shape on a tiny window clears the 1500-token floor only when the
    // head itself is big: the rule scales with the window, not a fixed percent.
    expect(
      contextCompressionBlock(
        Array.from({ length: 12 }, (_, i) =>
          i < 4 ? { ...msg(i), content: 'z'.repeat(1200) } : msg(i),
        ),
        8192,
      ),
    ).toBe(null);
  });

  it('allows a big head that pays for itself', () => {
    const bigHead = Array.from({ length: 20 }, (_, i) =>
      i < 12 ? { ...msg(i), content: 'x'.repeat(5000) } : msg(i),
    );
    expect(contextCompressionBlock(bigHead, 128000)).toBe(null);
  });

  it('prefers a measured sample over the local estimate in both directions', () => {
    // Locally tiny, measured huge: the sample wins, compaction is offered.
    expect(
      contextCompressionBlock(short, 128000, { used: 200000, budget: 109568 }),
    ).toBe(null);
    // Locally big head, measured almost nothing: the sample wins, it is blocked.
    const bigHead = Array.from({ length: 20 }, (_, i) =>
      i < 12 ? { ...msg(i), content: 'x'.repeat(5000) } : msg(i),
    );
    expect(
      contextCompressionBlock(bigHead, 128000, { used: 100, budget: 109568 }),
    ).toBe('usage-too-low');
  });

  it('joins measured samples to the conversation by message id', () => {
    const messages = [msg(0), msg(1), msg(2)];
    expect(
      latestMeasuredUsage(messages, { m1: { used: 10, budget: 20 } }),
    ).toEqual({ used: 10, budget: 20 });
    // The newest message with a sample wins.
    expect(
      latestMeasuredUsage(messages, {
        m0: { used: 1, budget: 2 },
        m2: { used: 3, budget: 4 },
      }),
    ).toEqual({ used: 3, budget: 4 });
    expect(latestMeasuredUsage(messages, {})).toBeUndefined();
  });
});

describe('contextSnapshot', () => {
  const target = {
    provider: 'openai',
    model: 'gpt-x',
    contextWindowTokens: 128000,
  };
  // 128000-window local fallback: floor(128000 * 0.92) - 8192 adaptive reserve.
  const localBudget = 109568;
  const sample = (
    overrides: Partial<ContextUsageSample> = {},
  ): ContextUsageSample => ({
    provider: 'openai',
    model: 'gpt-x',
    window: 128000,
    used: 90000,
    budget: 100000,
    assistantChars: 9,
    ...overrides,
  });

  it('prefers the sample budget for meter and block over the local estimate', () => {
    // The sample sits on the last message, so there is no growth to add.
    const messages = [msg(0), msg(1)];
    const snap = contextSnapshot(messages, { m1: sample() }, target, 80);
    expect(snap.used).toBe(90000);
    // The sample's budget is already deducted for system prompt and tools; the
    // local 128k estimate (109568) must not leak into the meter or the block.
    expect(snap.budget).toBe(100000);
    expect(snap.meter).toEqual({ label: '90%', tone: 'critical' });
    // Short history (2 <= 8 kept) past the pressure line: offered.
    expect(snap.block).toBe(null);
  });

  it('falls back to the local estimate with an explicit reserve override', () => {
    const messages = [msg(0), msg(1)];
    const snap = contextSnapshot(messages, {}, target, 80);
    expect(snap.used).toBe(estimateContextTokens(messages));
    expect(snap.budget).toBe(localBudget);
    const reserved = contextSnapshot(
      messages,
      {},
      { ...target, reserveOutputTokens: 4096 },
      80,
    );
    // 117760 - 4096: the explicit reserve replaces the adaptive one.
    expect(reserved.budget).toBe(113664);
    const unknown = contextSnapshot(
      messages,
      {},
      { provider: 'openai', model: 'gpt-x' },
      80,
    );
    expect(unknown.budget).toBeUndefined();
    expect(unknown.meter.label).toBe('—');
    expect(unknown.block).toBe('window-unknown');
    expect(unknown.used).toBe(estimateContextTokens(messages));
  });

  it('ignores samples from another model after a switch', () => {
    const messages = [msg(0), msg(1)];
    const snap = contextSnapshot(
      messages,
      { m1: sample({ model: 'old-model' }) },
      target,
      80,
    );
    expect(snap.used).toBe(estimateContextTokens(messages));
    expect(snap.used).not.toBe(90000);
    expect(snap.budget).toBe(localBudget);
  });

  it('never reuses an older matching sample when the latest one is stale', () => {
    const messages = [msg(0), msg(1), msg(2), msg(3)];
    const usage = {
      // Older sample matches the target, but the newest one does not.
      m1: sample({ used: 50000 }),
      m3: sample({ model: 'new-model', used: 70000 }),
    };
    const snap = contextSnapshot(messages, usage, target, 80);
    expect(snap.used).toBe(estimateContextTokens(messages));
    expect(snap.budget).toBe(localBudget);
  });

  it('treats a sample recorded under a different window or provider as stale', () => {
    const messages = [msg(0), msg(1)];
    const windowSnap = contextSnapshot(
      messages,
      { m1: sample({ window: 200000 }) },
      target,
      80,
    );
    expect(windowSnap.budget).toBe(localBudget);
    const providerSnap = contextSnapshot(
      messages,
      { m1: sample({ provider: 'anthropic' }) },
      target,
      80,
    );
    expect(providerSnap.budget).toBe(localBudget);
  });

  it('never offers to compact the only unit, even above budget', () => {
    const messages = [{ ...msg(0), content: 'x'.repeat(20000) }];
    expect(
      contextSnapshot(
        messages,
        {},
        { ...target, contextWindowTokens: 4096 },
        50,
      ).block,
    ).toBe('nothing-to-summarize');
  });

  it('uses the automatic threshold for color, not the forced short-history split', () => {
    // 4 messages: everything sits inside the kept tail (short history).
    const messages = [msg(0), msg(1), msg(2), msg(3)];
    const usage = { m3: sample({ used: 5000, budget: 10000 }) };
    const low = contextSnapshot(messages, usage, target, 50);
    // A manual request uses the 85% tail rule regardless of the automatic threshold.
    expect(low.block).toBe('nothing-to-summarize');
    expect(low.meter.tone).toBe('critical');
    const high = contextSnapshot(messages, usage, target, 95);
    expect(high.block).toBe('nothing-to-summarize');
    expect(high.meter.tone).toBe('normal');
    // An unusable threshold falls back to the manager's 0.8 default.
    const zero = contextSnapshot(messages, usage, target, 0);
    expect(zero.block).toBe(contextSnapshot(messages, usage, target, 80).block);
  });

  it('shows the post-compaction sample after a manual success', () => {
    // The pre-compaction turn reported 95k used; manual compaction succeeded
    // and the next turn reported the compacted history. The freshest matching
    // sample wins, so the meter drops instead of keeping the stale number.
    const messages = [msg(0), msg(1), msg(2), msg(3), msg(4), msg(5)];
    const usage = {
      m1: sample({ used: 95000 }),
      m5: sample({ used: 12000 }),
    };
    const snap = contextSnapshot(messages, usage, target, 80);
    expect(snap.used).toBe(12000);
    expect(snap.budget).toBe(100000);
    expect(snap.meter).toEqual({ label: '12%', tone: 'normal' });
    // 12% of the budget on a short history: nothing worth summarizing.
    expect(snap.block).toBe('nothing-to-summarize');
  });

  it('counts assistant growth and following turns on top of the sample', () => {
    const messages = [msg(0), msg(1), msg(2)];
    // Sampled mid-stream: 4 of the 9 content chars were already in the request.
    const usage = { m1: sample({ used: 90000, assistantChars: 4 }) };
    const expected =
      90000 +
      estimateTokens([{ role: 'assistant', content: 'ge 1' }]) +
      estimateTokens(buildContextHistory([msg(2)]));
    expect(contextSnapshot(messages, usage, target, 80).used).toBe(expected);
  });

  it('never subtracts tokens when the sampled message shrank', () => {
    // Regenerated or edited shorter: assistantChars beyond the current content.
    const messages = [msg(0), msg(1)];
    const usage = { m1: sample({ used: 90000, assistantChars: 500 }) };
    expect(contextSnapshot(messages, usage, target, 80).used).toBe(90000);
  });

  it('keeps the head floor for histories past the kept tail', () => {
    // 12 messages: the kept tail is the last 8, the head the first 4.
    const messages = Array.from({ length: 12 }, (_, i) => msg(i));
    const low = contextSnapshot(
      messages,
      { m11: sample({ used: 2000 }) },
      target,
      80,
    );
    // Head ~2000 minus the tail estimate, far below max(1500, 100000 * 0.1).
    expect(low.block).toBe('usage-too-low');
    const high = contextSnapshot(
      messages,
      { m11: sample({ used: 90000 }) },
      target,
      80,
    );
    expect(high.block).toBe(null);
  });
});
