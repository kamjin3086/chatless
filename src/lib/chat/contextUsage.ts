import { resolveOutputReserve } from '@/lib/llm/outputBudget';
import type { ThinkingTurnRecord } from '@/lib/llm/thinkingTelemetry';
import type { Message as LlmMessage } from '@/lib/llm/types';
import type { ContextUsageSample } from '@/store/contextCompactionStore';
import type { Message } from '@/types/chat';
import { getLatestVersionMessages } from './MessageVersionHelper';

export const CONTEXT_KEEP_LAST_MESSAGES = 8;
const SAFETY_MARGIN_RATIO = 0.08;

/** Approximate token count using the same formula as ContextWindowManager. */
export function estimateTokens(messages: LlmMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / 2.5);
}

/**
 * Project visible conversation messages the same way the send path's HistoryBuilder does.
 * Only user/assistant content, document context and images enter the context estimate.
 */
export function buildContextHistory(messages: Message[]): LlmMessage[] {
  const latest = getLatestVersionMessages(messages || []);
  const history: LlmMessage[] = [];
  for (const message of latest) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    let content = message.content || '';
    if (message.role === 'user' && message.context_data?.trim()) {
      content = `${content}\n\n[Document Context]\n${message.context_data}`;
    }
    const entry: LlmMessage = { role: message.role, content };
    if (message.images?.length) entry.images = message.images;
    history.push(entry);
  }
  return history;
}

export function estimateContextTokens(messages: Message[]): number {
  const history = buildContextHistory(messages);
  const used = history.length ? estimateTokens(history) : 0;
  return Number.isFinite(used) ? used : 0;
}

export function contextMeter(
  used: number,
  budget: number | undefined,
  threshold: number,
) {
  if (!budget || !Number.isFinite(budget) || budget <= 0)
    return { label: '—', tone: 'normal' };
  const pct = Math.max(0, Math.floor((100 * used) / budget));
  return {
    label: used > 0 && pct === 0 ? '1%' : String(pct) + '%',
    tone:
      pct >= threshold
        ? 'critical'
        : pct >= Math.max(1, threshold - 10)
          ? 'warning'
          : 'normal',
  };
}

/**
 * Local input-budget estimate for a known window. `reserveOutputTokens`
 * replaces the adaptive reserve when the caller has an explicit value; the
 * safety margin stays because the local estimate knows neither the prompt
 * prefix nor the tool schemas.
 */
export function estimatedInputBudget(
  window?: number,
  reserveOutputTokens?: number,
) {
  if (!window) return undefined;
  const requested = Number(reserveOutputTokens);
  const reserve =
    Number.isFinite(requested) && requested > 0
      ? Math.floor(requested)
      : resolveOutputReserve({ contextWindow: window });
  return Math.floor(window * (1 - SAFETY_MARGIN_RATIO)) - reserve;
}

/** Why a manual compaction is not offered right now; `null` means it would help. */
export type ContextCompressionBlock =
  | 'window-unknown'
  | 'nothing-to-summarize'
  | 'usage-too-low'
  | null;

/** A token-usage estimate sample for one of the conversation's turns. */
export type MeasuredUsage = { used: number; budget: number };

/**
 * The single availability decision for manual compaction: the ring, the popover's
 * action button and the Android settings entry all read it, so they cannot disagree.
 *
 * Mirrors ContextWindowManager's split rules as closely as the UI can without the
 * prompt/tool envelope: a summary can only replace history older than the kept tail,
 * so a head too small to pay for its own summary request must not be offered - even
 * when "older messages exist" alone would say yes. That is the 1%-usage case: a few
 * thousand tokens of history have nothing worth summarizing.
 */
export function contextCompressionBlock(
  messages: Message[],
  maxTokens?: number,
  measured?: MeasuredUsage,
): ContextCompressionBlock {
  const window = Math.floor(Number(maxTokens));
  if (!Number.isFinite(window) || window <= 0) return 'window-unknown';
  const history = buildContextHistory(messages);
  if (history.length === 0) return 'window-unknown';
  const budget = estimatedInputBudget(window) ?? 0;
  if (!Number.isFinite(budget) || budget <= 0) return 'window-unknown';
  // A measured sample is the exact estimate the last request used; the local
  // JSON estimate is only the fallback.
  const measuredUsed =
    measured && Number.isFinite(measured.used) && measured.used > 0
      ? measured.used
      : undefined;
  const used = measuredUsed ?? estimateTokens(history);
  const effectiveBudget =
    measured && Number.isFinite(measured.budget) && measured.budget > 0
      ? measured.budget
      : budget;
  return snapshotCompressionBlock(used, effectiveBudget, history);
}

/**
 * Whether a manual summary can cover at least one complete older unit while
 * keeping a recent tail. Delegates to {@link contextCompressionBlock} so every
 * entry point offers the same decision.
 */
export function canCompactContext(
  messages: Message[],
  maxTokens?: number,
): boolean {
  return contextCompressionBlock(messages, maxTokens) === null;
}

/**
 * The most recent usage estimate sample among a conversation's messages.
 * `onUsage` stores samples under the assistant message id of the turn that
 * reported them, so the conversation's own message order is the join key.
 */
export function latestMeasuredUsage(
  messages: Message[],
  usage: Record<string, MeasuredUsage | undefined>,
): MeasuredUsage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const sample = usage[messages[index]?.id ?? ''];
    if (
      sample &&
      Number.isFinite(sample.used) &&
      Number.isFinite(sample.budget)
    )
      return { used: sample.used, budget: sample.budget };
  }
  return undefined;
}

/** The send target a context snapshot is computed for. */
export type ContextSnapshotTarget = {
  provider: string;
  model: string;
  contextWindowTokens?: number;
  reserveOutputTokens?: number;
};

export type ContextSnapshot = {
  /** Live token estimate: the latest matching sample plus post-sample growth, or the local estimate. */
  used: number;
  /** Input budget for the meter and the block: the sample's, else the local estimate. */
  budget: number | undefined;
  meter: ReturnType<typeof contextMeter>;
  block: ContextCompressionBlock;
};

/**
 * The newest usage sample in the conversation, matched against the send target.
 * Only the latest sample is considered: once the model, provider or window
 * changes, earlier samples are stale and are never reused - not even when an
 * older one still matches the target.
 */
function latestMatchingSample(
  messages: Message[],
  usage: Record<string, ContextUsageSample | undefined>,
  target: ContextSnapshotTarget,
): { sample: ContextUsageSample; index: number } | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const id = messages[index]?.id;
    if (!id) continue;
    const sample = usage[id];
    if (!sample) continue;
    const usable =
      sample.provider === target.provider &&
      sample.model === target.model &&
      sample.window === target.contextWindowTokens &&
      Number.isFinite(sample.used) &&
      sample.used >= 0 &&
      Number.isFinite(sample.budget) &&
      sample.budget > 0;
    return usable ? { sample, index } : undefined;
  }
  return undefined;
}

/**
 * Tokens added after the sampled boundary: text streamed into the sampled
 * assistant message past its `assistantChars` mark, plus the turns recorded
 * after it. Same JSON-length formula as the sample's own estimate.
 */
function growthSinceSample(
  messages: Message[],
  sample: ContextUsageSample,
  index: number,
): number {
  const content = messages[index]?.content || '';
  const chars = Number(sample.assistantChars);
  const boundary = Number.isFinite(chars) && chars > 0 ? Math.floor(chars) : 0;
  let growth = 0;
  if (content.length > boundary) {
    growth += estimateTokens([
      { role: 'assistant', content: content.slice(boundary) },
    ]);
  }
  const following = messages.slice(index + 1);
  if (following.length)
    growth += estimateTokens(buildContextHistory(following));
  return growth;
}

/**
 * Manual-compaction availability for a snapshot's own numbers, mirroring
 * ContextWindowManager: short history can only trim whole units inside the
 * kept tail, and only past the manager's short-history line; otherwise the
 * head has to clear the same token floor a summary request has to pay for.
 */
function snapshotCompressionBlock(
  used: number,
  budget: number | undefined,
  history: LlmMessage[],
): ContextCompressionBlock {
  if (!budget || !Number.isFinite(budget) || budget <= 0 || !history.length)
    return 'window-unknown';
  const tailStart = Math.max(0, history.length - CONTEXT_KEEP_LAST_MESSAGES);
  if (!tailStart) {
    // Forced compression retains the newest complete unit and uses the 85% tail rule.
    return history.length > 1 && used > budget * 0.85
      ? null
      : 'nothing-to-summarize';
  }
  // The head is what a summary would replace: the snapshot total minus the
  // locally estimated kept tail. Token floor, not a fixed percentage.
  const headTokens = Math.max(
    0,
    used - estimateTokens(history.slice(tailStart)),
  );
  const floor = Math.max(1500, budget * 0.1);
  return headTokens >= floor ? null : 'usage-too-low';
}

/**
 * The single numbers the meter, the ring and the manual-compaction entry read.
 * A matching sample's `used` and its deducted `budget` win over the local
 * estimate; growth since the sample keeps the meter live mid-stream. An
 * unusable or stale sample falls back to the local estimate with the caller's
 * explicit reserve.
 */
export function contextSnapshot(
  messages: Message[],
  usage: Record<string, ContextUsageSample | undefined>,
  target: ContextSnapshotTarget,
  threshold: number,
): ContextSnapshot {
  const list = messages || [];
  const history = buildContextHistory(list);
  const match = latestMatchingSample(list, usage || {}, target);
  const used = match
    ? match.sample.used + growthSinceSample(list, match.sample, match.index)
    : history.length
      ? estimateTokens(history)
      : 0;
  const budget = match
    ? match.sample.budget
    : estimatedInputBudget(
        target.contextWindowTokens,
        target.reserveOutputTokens,
      );
  return {
    used,
    budget,
    meter: contextMeter(used, budget, threshold > 0 ? threshold : 80),
    block: snapshotCompressionBlock(used, budget, history),
  };
}

/** Token totals reported by the provider for one conversation's completed turns. */
export function sumSessionTokenUsage(
  turns: readonly ThinkingTurnRecord[],
  conversationId?: string,
): { promptTokens?: number; completionTokens?: number } {
  if (!conversationId) return {};
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  for (const turn of turns) {
    if (turn.conversationId !== conversationId) continue;
    if (typeof turn.promptTokens === 'number') {
      promptTokens = (promptTokens ?? 0) + turn.promptTokens;
    }
    if (typeof turn.completionTokens === 'number') {
      completionTokens = (completionTokens ?? 0) + turn.completionTokens;
    }
  }
  return { promptTokens, completionTokens };
}
