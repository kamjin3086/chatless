import type { Message as LlmMessage } from '@/lib/llm/types';
import { chat } from '@/lib/llm';
import { sha256Hex } from '@/lib/utils/sha256';
import { resolveOutputReserve } from '@/lib/llm/outputBudget';

/** An estimate, not a tokenizer. Includes protocol data and image payloads. */
import { schemaTokenEstimate } from '@/lib/tokens/promptSize';

export function estimateTokens(messages: LlmMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / 2.5);
}

export type CompactOptions = {
  provider: string;
  model: string;
  maxInputTokens?: number;
  contextWindowTokens?: number;
  reserveOutputTokens?: number;
  safetyMarginRatio?: number;
  keepLastN?: number;
  allowSummarize?: boolean;
  prefixMessages?: LlmMessage[];
  tools?: unknown;
  checkpoint?: {
    summary: string;
    coveredMessages: number;
    historyFingerprint: string;
  };
  /** 本轮实际用上了历史摘要（复用或新生成）时回调，供界面显示"已压缩"。 */
  onCompacted?: (info: {
    summary: string;
    coveredMessages: number;
    reused: boolean;
  }) => void;
  /** Cancels the compaction request together with its owning run. */
  signal?: AbortSignal;
  /** When false the run never summarises on its own; an explicit manual
   *  request (forceCompact) still applies. Default true. */
  autoCompact?: boolean;
  /** Percent of the input budget that triggers automatic compaction.
   *  Values that are not finite positive numbers fall back to the 80%
   *  default; values above 100 are clamped to 100. Default 80. */
  compactThreshold?: number;
  /** Manual compaction request: summarise even below the automatic
   *  threshold, still only at a safe message boundary. */
  forceCompact?: boolean;
  /** Fired immediately before each summary request is sent, so the UI can
   *  show compaction actually running rather than merely planned. */
  onCompactionStart?: () => void;
  onCheckpoint?: (checkpoint: {
    summary: string;
    coveredMessages: number;
    historyFingerprint: string;
  }) => Promise<void>;
};

export type ContextCheckpoint = {
  summary: string;
  coveredMessages: number;
  historyFingerprint: string;
};

const summaryInstruction: LlmMessage = {
  role: 'system',
  content:
    'Compress the following older conversation into a concise record: the user goals and constraints, key findings with their sources, actions already taken and their side effects, what is still open, and how far the reading got. Never invent anything.',
};

/**
 * What a request carries besides history: the prompt prefix and the tool schemas.
 *
 * Extracted from `compact` so the divisor is testable on its own. Tool schemas are
 * English JSON - `docs/prompt-language.md` makes every model-facing prompt English -
 * so they get the English divisor; the old `/2.5` was a Chinese-text rule and overstated
 * them by about two thirds. Message and history estimation keeps its own conservative
 * divisor on purpose, because that content can be Chinese.
 */
export function fixedOverheadTokens(
  prefixMessages: LlmMessage[] | undefined,
  tools: unknown,
): number {
  return (
    estimateTokens(prefixMessages || []) + schemaTokenEstimate(tools || [])
  );
}

/** Percent of the budget that triggers automatic compaction; the 80% default
 *  for values that are not a finite positive number. */
function compactThresholdRatio(value: number | undefined): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0.8;
  return Math.min(parsed, 100) / 100;
}

function compactionAbortedError(): Error {
  const error = new Error('Compaction cancelled by the run stop');
  error.name = 'AbortError';
  return error;
}

/** Nearest index at or below `from` where the kept tail may legally start. */
function findTailBoundary(messages: LlmMessage[], from: number): number {
  let split = Math.max(0, from);
  while (split > 0 && !isCompleteUnitStart(messages, split)) split -= 1;
  return split;
}

function isCompleteUnitStart(messages: LlmMessage[], index: number): boolean {
  const message = messages[index];
  if (!message) return false;
  if (message.role === 'user') return true;
  // A tool message is always mid-round; never a boundary.
  if (message.role !== 'assistant') return false;
  const calls = message.tool_calls;
  if (!calls?.length) return true;
  // An assistant.tool_calls message only starts a complete unit when every
  // call is answered by a tool message before the next non-tool message.
  const answered = new Set<string>();
  for (
    let i = index + 1;
    i < messages.length && messages[i].role === 'tool';
    i += 1
  ) {
    const id = messages[i].tool_call_id;
    if (id) answered.add(String(id));
  }
  return calls.every((call) => answered.has(String(call.id)));
}

export class ContextWindowManager {
  async compact(
    messages: LlmMessage[],
    opts: CompactOptions,
  ): Promise<LlmMessage[]> {
    // 窗口未知时不做任何猜测：既不能判断"装不下"，也不该把历史摘要掉。
    // 之前这里默认 8192，于是 262K 窗口的模型被当成 8K：正常一轮被判超预算直接
    // 失败，刚聊几句又被提前压缩。压缩必须有真实窗口作为依据才做。
    const window = Number(opts.contextWindowTokens);
    if (!Number.isFinite(window) || window <= 0) {
      return messages;
    }

    // Automatic compaction is a user-facing setting. When it is off the
    // only summarisation is an explicit manual request; an over-budget
    // request then fails at the provider instead of being silently cut.
    if (opts.autoCompact === false && opts.forceCompact !== true) {
      return messages;
    }

    const reserve =
      opts.reserveOutputTokens ??
      resolveOutputReserve({ contextWindow: window });
    const safety = opts.safetyMarginRatio ?? 0.08;
    const capacity = Math.floor(window * (1 - safety)) - reserve;
    const fixed = fixedOverheadTokens(opts.prefixMessages, opts.tools);
    const budget = Math.min(opts.maxInputTokens ?? capacity, capacity) - fixed;

    if (!Number.isFinite(budget) || budget <= 0) {
      throw new Error('上下文预算不足：提示词、工具定义与输出预留已占满窗口');
    }
    const used = estimateTokens(messages);
    if (
      !opts.forceCompact &&
      used <= budget * compactThresholdRatio(opts.compactThreshold)
    ) {
      return messages;
    }

    // The kept tail starts at a complete unit: a user message, a plain
    // assistant message, or the head of a fully answered tool round. A long
    // single turn has no user message after the goal, so tool rounds are the
    // only legal boundary there; splitting inside an assistant.tool_calls
    // group would orphan calls from their results.
    let split = findTailBoundary(
      messages,
      Math.max(0, messages.length - Math.max(1, opts.keepLastN ?? 8)),
    );
    // A few large results can fill the window before the usual eight-message
    // tail is reached. Trim whole units, always retaining the newest one.
    while (estimateTokens(messages.slice(split)) > budget * 0.85) {
      let next = split + 1;
      while (next < messages.length && !isCompleteUnitStart(messages, next))
        next += 1;
      if (next === messages.length) break;
      split = next;
    }
    if (!opts.allowSummarize || split === 0) {
      if (used <= budget) return messages;
      throw new Error(
        '当前完整轮次超出上下文预算；原始历史已保留，请缩小输入或调整模型窗口',
      );
    }
    const tail = messages.slice(split);
    const historyFingerprint = await sha256Hex(
      JSON.stringify(messages.slice(0, split)),
    );
    if (
      opts.checkpoint?.coveredMessages === split &&
      opts.checkpoint.historyFingerprint === historyFingerprint
    ) {
      const reused: LlmMessage[] = [
        {
          role: 'system',
          content: `[Conversation summary]\n${opts.checkpoint.summary}`,
        },
        ...tail,
      ];
      if (estimateTokens(reused) <= budget) {
        opts.onCompacted?.({
          summary: opts.checkpoint.summary,
          coveredMessages: split,
          reused: true,
        });
        return reused;
      }
    }

    // 跨轮续写：上一轮的摘要覆盖了 [0, covered)，只要这段前缀没变就能接着用，
    // 只需把新增的 (covered, split) 追加进摘要。历史只能追加，所以前缀指纹一致
    // 就说明旧摘要仍然准确。
    let seedSummary = '';
    let coveredStart = 0;
    const previous = opts.checkpoint;
    if (
      previous?.summary &&
      previous.coveredMessages > 0 &&
      previous.coveredMessages < split
    ) {
      const prefixFingerprint = await sha256Hex(
        JSON.stringify(messages.slice(0, previous.coveredMessages)),
      );
      if (prefixFingerprint === previous.historyFingerprint) {
        seedSummary = previous.summary;
        coveredStart = previous.coveredMessages;
      }
    }
    // Compact in bounded segments instead of one oversized request: a long
    // completed history must not fail just because the prefix is big. Segments
    // are formed with the same budget arithmetic as the real request, so the
    // whole prefix still fits in a single summary when it genuinely fits.
    const summaryTokens = Math.max(
      512,
      Math.min(reserve, Math.floor(capacity * 0.25)),
    );
    const prefix = messages.slice(0, split);

    let summary = seedSummary;
    const summarize = async (part: LlmMessage[]): Promise<void> => {
      // Stop cancels summarisation: a cancelled run must not start or finish
      // a summary request, and must not checkpoint a partial result.
      if (opts.signal?.aborted) throw compactionAbortedError();
      const prompt: LlmMessage[] = [summaryInstruction];
      if (summary)
        prompt.push({
          role: 'system',
          content: `[Existing summary]\n${summary}`,
        });
      prompt.push(...part, {
        role: 'user' as const,
        content: 'Write the summary.',
      });
      if (estimateTokens(prompt) > capacity) {
        throw new Error('待压缩历史超出摘要请求预算；原始历史已保留');
      }
      // No statistics-only fallback: a failed summary must not erase constraints.
      opts.onCompactionStart?.();
      const response = await chat(opts.provider, opts.model, prompt, {
        temperature: 0.2,
        maxTokens: summaryTokens,
        __signal: opts.signal,
        __priority: 'low',
      });
      if (opts.signal?.aborted) throw compactionAbortedError();
      const next = String(response?.content || '').trim();
      if (!next) throw new Error('历史压缩返回空摘要；原始历史已保留');
      summary = next;
    };

    let segment: LlmMessage[] = [];
    for (let index = coveredStart; index < prefix.length; ) {
      const begin = index++;
      while (index < prefix.length && prefix[index].role === 'tool') index++;
      const unit = prefix.slice(begin, index);
      if (segment.length) {
        const probe: LlmMessage[] = [summaryInstruction];
        if (summary)
          probe.push({
            role: 'system',
            content: `[Existing summary]\n${summary}`,
          });
        probe.push(...segment, ...unit, {
          role: 'user' as const,
          content: 'Write the summary.',
        });
        if (estimateTokens(probe) > capacity) {
          await summarize(segment);
          segment = [];
        }
      }
      segment.push(...unit);
    }
    await summarize(segment);
    if (!summary) throw new Error('历史压缩返回空摘要；原始历史已保留');
    const result: LlmMessage[] = [
      { role: 'system', content: `[Conversation summary]\n${summary}` },
      ...tail,
    ];
    if (estimateTokens(result) > budget)
      throw new Error('压缩后仍超出上下文预算；原始历史已保留');
    await opts.onCheckpoint?.({
      summary,
      coveredMessages: split,
      historyFingerprint,
    });
    opts.onCompacted?.({ summary, coveredMessages: split, reused: false });
    return result;
  }
}
