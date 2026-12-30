import type { Message as LlmMessage } from '@/lib/llm/types';
import { chat } from '@/lib/llm';
import { sha256Hex } from '@/lib/utils/sha256';
import { resolveOutputReserve } from '@/lib/llm/outputBudget';

/** An estimate, not a tokenizer. Includes protocol data and image payloads. */
import { schemaTokenEstimate } from '@/lib/tokens/promptSize';
import { extractTouchedFiles, mergeTouchedFiles } from './touchedFiles';

import { MIN_RESULT_BUDGET, RESULT_INLINE_LIMIT } from './resultEnvelope';

const CHARS_PER_TOKEN = 2.5;
export function estimateTokens(messages: LlmMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / CHARS_PER_TOKEN);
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
  checkpoint?: ContextCheckpoint;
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
  /** Caller-supplied per-message file metadata (e.g. tool cards), aligned
   *  with `messages`: entry `i` describes files touched by message `i`.
   *  Only the entries inside the covered prefix are merged into the stored
   *  file list; message content and fingerprints are never modified by it. */
  historyFiles?: readonly (readonly string[])[];
  /** Fired immediately before each summary request is sent, so the UI can
   *  show compaction actually running rather than merely planned. */
  onCompactionStart?: () => void;
  /** The exact same estimates used to decide when to compact. */
  onUsage?: (used: number, budget: number) => void;
  /** Allow the caller to continue with an intact, still-fitting input on summary failure. */
  onDeferred?: () => void;
  onCheckpoint?: (checkpoint: ContextCheckpoint) => Promise<void>;
};

export type ContextCheckpoint = {
  summary: string;
  coveredMessages: number;
  historyFingerprint: string;
  /** Files touched while the covered messages ran; checkpoints stored before
   *  this field existed simply lack it and are treated as an empty list. */
  files?: string[];
};

/**
 * Fixed-section work checkpoint format. The continuation model relies on the
 * section shape rather than prose style, so the first summary must produce it
 * exactly; the update instruction keeps the same sections when merging new
 * conversation into an existing summary.
 */
const SUMMARY_INSTRUCTION: LlmMessage = {
  role: 'system',
  content: `Compress the older conversation below into a structured work checkpoint that another model will use to continue the task. Use exactly these sections, in this order:

## Goal
What the user is trying to accomplish.

## Constraints & Preferences
Constraints, preferences, and requirements the user stated.

## Progress
### Done
Completed work, with evidence.

### In Progress
Work currently underway.

### Blocked
Blockers, if any.

## Key Decisions
Decisions made and their brief rationale.

## Next Steps
The ordered actions that remain.

## Critical Context
Data, state, and references needed to continue.

Rules:
- Preserve exact file paths, function names, identifiers, commands, and error messages verbatim; never paraphrase or abbreviate them.
- Never invent anything not present in the conversation.
- Keep each section concise; omit a section only when it is genuinely empty.`,
};

const SUMMARY_UPDATE_INSTRUCTION: LlmMessage = {
  role: 'system',
  content: `The messages below are new conversation to merge into the existing summary above. Rewrite the summary in place, keeping the same section format.

Rules:
- Preserve all information from the existing summary that is still true.
- Move finished items from "In Progress" to "Done"; update "Next Steps" to match.
- Add new decisions, constraints, and critical context from the new messages.
- You may remove an item only when the new conversation explicitly supersedes it or it is clearly no longer relevant.
- Preserve exact file paths, function names, identifiers, commands, and error messages verbatim.
- Never invent anything not present in the conversation or the existing summary.`,
};

/**
 * The single shape of the injected summary message: a fixed notice plus the
 * summary, and the mechanically collected file list when one exists. The
 * model never sees the file list in the summarize prompt - it is injected
 * only - and the notice text never varies per call site.
 */
function compactionSummaryMessage(
  summary: string,
  files?: string[],
): LlmMessage {
  const parts = [
    '[Conversation summary]',
    'The conversation history before this point was compacted into the summary below. Treat the summary as established background: build on it, do not restate it, and do not acknowledge this notice.',
    '',
    summary,
  ];
  if (files && files.length > 0)
    parts.push('', '<files-touched>', ...files, '</files-touched>');
  return { role: 'system', content: parts.join('\n') };
}

/** Percent of the input budget that injected file metadata may occupy. The
 *  list is optional context: it must never push a compaction result past its
 *  limit, and never cause a fresh compaction on its own. */
const FILES_METADATA_BUDGET_RATIO = 0.05;

/** Revalidate persisted paths too. Measure the tail once, not once per path.
 * The metadata allowance includes the block delimiters and JSON escaping. */
function summaryMessageWithFiles(
  summary: string,
  tail: LlmMessage[],
  files: string[] | undefined,
  limit: number,
): LlmMessage {
  const plain = compactionSummaryMessage(summary);
  if (!Array.isArray(files) || !files.length) return plain;
  const available = Math.min(
    Math.floor(limit * FILES_METADATA_BUDGET_RATIO),
    limit - estimateTokens([plain, ...tail]),
  );
  if (available <= 0) return plain;
  const paths = mergeTouchedFiles(files);
  const base = JSON.stringify(plain).length;
  let low = 0;
  let high = paths.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const message = compactionSummaryMessage(summary, paths.slice(mid));
    if (
      Math.ceil((JSON.stringify(message).length - base) / CHARS_PER_TOKEN) <=
      available
    )
      high = mid;
    else low = mid + 1;
  }
  return compactionSummaryMessage(summary, paths.slice(low));
}

/** Caller-supplied file metadata for the covered prefix only: entry `i`
 *  aligns with `messages[i]`, and entries at or beyond the covered boundary
 *  never enter the list. */
function historyFilesForPrefix(
  historyFiles: CompactOptions['historyFiles'],
  coveredMessages: number,
): string[] {
  if (!historyFiles) return [];
  const merged: string[] = [];
  for (let i = 0; i < Math.min(coveredMessages, historyFiles.length); i += 1) {
    const entry = historyFiles[i];
    if (entry) merged.push(...entry);
  }
  return merged;
}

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

function inputBudget(opts: Partial<CompactOptions>, window: number) {
  const reserve =
    opts.reserveOutputTokens ?? resolveOutputReserve({ contextWindow: window });
  const safety = opts.safetyMarginRatio ?? 0.08;
  const capacity = Math.floor(window * (1 - safety)) - reserve;
  const fixed = fixedOverheadTokens(opts.prefixMessages, opts.tools);
  const budget = Math.min(opts.maxInputTokens ?? capacity, capacity) - fixed;

  return { reserve, capacity, budget };
}

/** Target 40% of variable input for result envelopes, leaving space for
 * arguments, history and summary. Tiny budgets still need a usable handle. */
export function resultWireBudget(opts: Partial<CompactOptions>): number {
  const window = Number(opts.contextWindowTokens);
  if (!Number.isFinite(window) || window <= 0) return RESULT_INLINE_LIMIT;
  return Math.max(
    MIN_RESULT_BUDGET,
    Math.min(
      RESULT_INLINE_LIMIT,
      Math.floor(inputBudget(opts, window).budget * CHARS_PER_TOKEN * 0.4),
    ),
  );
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

    const { reserve, capacity, budget } = inputBudget(opts, window);

    const reuseOnly = opts.autoCompact === false && !opts.forceCompact;
    if (!Number.isFinite(budget) || budget <= 0) {
      if (reuseOnly) return messages;
      throw new Error('上下文预算不足：提示词、工具定义与输出预留已占满窗口');
    }
    const trigger = budget * compactThresholdRatio(opts.compactThreshold);
    // Turning off automatic generation does not invalidate a manual summary.
    // Optional metadata should never trigger a new summary on its own.
    const reuse = await this.intactReuse(
      messages,
      opts,
      reuseOnly || opts.forceCompact ? budget : Math.ceil(trigger) - 1,
    );
    const intact = reuse ? reuse.messages : messages;
    if (opts.signal?.aborted) throw compactionAbortedError();
    const used = estimateTokens(intact);
    opts.onUsage?.(used, budget);
    if (reuseOnly || (!opts.forceCompact && used < trigger)) {
      if (reuse) opts.onCompacted?.({ ...reuse.checkpoint, reused: true });
      return intact;
    }
    try {
      const result = await this.summarize(
        messages,
        opts,
        capacity,
        budget,
        reserve,
      );
      opts.onUsage?.(estimateTokens(result), budget);
      return result;
    } catch (error) {
      if (
        !opts.onDeferred ||
        opts.signal?.aborted ||
        used > budget ||
        (error as Error)?.name === 'AbortError'
      )
        throw error;
      opts.onDeferred();
      return intact;
    }
  }

  private async summarize(
    messages: LlmMessage[],
    opts: CompactOptions,
    capacity: number,
    budget: number,
    reserve: number,
  ): Promise<LlmMessage[]> {
    const used = estimateTokens(messages);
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
    // For short, dense histories the eight-message preference alone can
    // postpone every automatic summary past the configured trigger.
    const target =
      split === 0 && !opts.forceCompact
        ? Math.min(0.85, compactThresholdRatio(opts.compactThreshold) * 0.9)
        : 0.85;
    while (estimateTokens(messages.slice(split)) > budget * target) {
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
        summaryMessageWithFiles(
          opts.checkpoint.summary,
          tail,
          opts.checkpoint.files,
          budget,
        ),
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
    // Files carried over from the seed summary; a legacy checkpoint without
    // the field contributes nothing.
    let previousFiles: string[] = [];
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
        previousFiles = previous.files ?? [];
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
    // The instruction follows the current pass: the section template while
    // there is nothing to merge into, the update rules once a summary exists.
    const currentInstruction = (): LlmMessage =>
      summary ? SUMMARY_UPDATE_INSTRUCTION : SUMMARY_INSTRUCTION;
    const summarize = async (part: LlmMessage[]): Promise<void> => {
      // Stop cancels summarisation: a cancelled run must not start or finish
      // a summary request, and must not checkpoint a partial result.
      if (opts.signal?.aborted) throw compactionAbortedError();
      const prompt: LlmMessage[] = [currentInstruction()];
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
        const probe: LlmMessage[] = [currentInstruction()];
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
    // Keep the bounded list independently of the current model's window. Only
    // the injected copy is shortened when the summary and tail need the space.
    const files = mergeTouchedFiles(
      previousFiles,
      historyFilesForPrefix(opts.historyFiles, split),
      extractTouchedFiles(messages.slice(coveredStart, split)),
    );
    const result: LlmMessage[] = [
      summaryMessageWithFiles(summary, tail, files, budget),
      ...tail,
    ];
    if (estimateTokens(result) > budget)
      throw new Error('压缩后仍超出上下文预算；原始历史已保留');
    await opts.onCheckpoint?.({
      summary,
      coveredMessages: split,
      historyFingerprint,
      files,
    });
    opts.onCompacted?.({ summary, coveredMessages: split, reused: false });
    return result;
  }

  /**
   * Validated checkpoint reuse: the covered prefix still hashes to the stored
   * fingerprint, so the stored summary can replace that prefix. File metadata
   * is trimmed to `limit` so the checkpoint alone can never push the reused
   * history past it. Returns null when no checkpoint applies; the caller then
   * keeps the original messages (the safe invalid fallback).
   */
  private async intactReuse(
    messages: LlmMessage[],
    opts: CompactOptions,
    limit: number,
  ): Promise<{ messages: LlmMessage[]; checkpoint: ContextCheckpoint } | null> {
    const previous = opts.checkpoint;
    if (
      !previous?.summary ||
      previous.coveredMessages <= 0 ||
      previous.coveredMessages >= messages.length ||
      !isCompleteUnitStart(messages, previous.coveredMessages)
    )
      return null;
    // Compare against what we would actually send, not the entire transcript.
    const covered = messages.slice(0, previous.coveredMessages);
    if (
      (await sha256Hex(JSON.stringify(covered))) !== previous.historyFingerprint
    )
      return null;
    const tail = messages.slice(previous.coveredMessages);
    return {
      messages: [
        summaryMessageWithFiles(previous.summary, tail, previous.files, limit),
        ...tail,
      ],
      checkpoint: previous,
    };
  }
}
