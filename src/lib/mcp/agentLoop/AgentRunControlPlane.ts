import type { Message as LlmMessage } from '@/lib/llm/types';
import {
  ConversationEventLog,
  type ConversationEvent,
  type RenderMode,
} from '@/lib/mcp/pipeline/context/ConversationEventLog';
import { RunTaskLedger } from '@/lib/mcp/pipeline/context/runTaskLedger';
import { ContextWindowManager, estimateTokens, resultWireBudget, type ContextCheckpoint } from '@/lib/mcp/pipeline/context/ContextWindowManager';
import { setCompactionProgress } from './runProgress';
import { AgentRunEventStore, type AgentRunStatus } from './AgentRunEventStore';
import { enforceSingleLeadingSystem } from '@/lib/mcp/prompt/systemPlacement';
import { useContextCompactionStore } from '@/store/contextCompactionStore';

const contextWindowManager = new ContextWindowManager();

/**
 * 会话级摘要检查点（进程内）。
 *
 * 运行检查点按 assistantMessageId 存，而每发一条消息就是一个新 run，于是同一段旧
 * 历史会被反复摘要、反复花 token。这里按会话缓存最近一次摘要，历史没变就直接续用。
 * 进程重启后退化为重新摘要一次——这是最省事的做法，不值得为此加表或改结构。
 */
const conversationCheckpoints = new Map<string, ContextCheckpoint>();

/**
 * 会话级检查点的读写入口，供运行之外手动压缩（compactConversationNow）使用：
 * 手动压缩没有自己的 runId，只能落在会话缓存上。与缓存本身同为进程内生命周期，
 * 持久化需要按 run 之外的键改表结构，暂不做。
 */
export function loadConversationCheckpoint(
  conversationId: string,
): ContextCheckpoint | undefined {
  return conversationCheckpoints.get(conversationId);
}

export function saveConversationCheckpoint(
  conversationId: string,
  checkpoint: ContextCheckpoint,
): void {
  conversationCheckpoints.set(conversationId, checkpoint);
}

/** Per-round overrides wired from run settings and manual controls. */
export type AssembleRoundOptions = {
  /** Run cancellation: a stopped run must not start or continue a summary. */
  signal?: AbortSignal;
  /** false disables automatic compaction; a manual forceCompact still applies. */
  autoCompact?: boolean;
  /** Percent of the input budget that triggers automatic compaction (default 80). */
  compactThreshold?: number;
  /** Manual compaction request: compact even below the automatic threshold. */
  forceCompact?: boolean;
};

export class AgentRunControlPlane {
  readonly eventLog = new ConversationEventLog();
  private readonly ledger = new RunTaskLedger();
  private seq = 0;
  private summaryDeferred = false;
  private cancelled = false;
  private writes: Promise<void> = Promise.resolve();
  private checkpoint: ContextCheckpoint | undefined = undefined;

  constructor(
    readonly runId: string,
    readonly conversationId: string,
    readonly assistantMessageId: string,
    readonly source?: { parentRunId?: string; runKind?: 'normal' | 'continuation' | 'regeneration' },
  ) {}

  async start(): Promise<void> {
    await AgentRunEventStore.ensureRun({
      runId: this.runId,
      conversationId: this.conversationId,
      assistantMessageId: this.assistantMessageId,
      parentRunId: this.source?.parentRunId,
      runKind: this.source?.runKind,
    });
    const existing = await AgentRunEventStore.loadEvents(this.runId);
    for (const event of existing) {
      this.eventLog.append(event);
      this.seq += 1;
    }
    const loadCheckpoint = (AgentRunEventStore as typeof AgentRunEventStore & {
      loadLatestCheckpoint?: typeof AgentRunEventStore.loadLatestCheckpoint;
    }).loadLatestCheckpoint;
    this.checkpoint = typeof loadCheckpoint === 'function'
      ? await loadCheckpoint.call(AgentRunEventStore, this.runId)
      : undefined;
  }

  record(event: ConversationEvent): Promise<void> {
    // Serialize sequence allocation and persistence. Failed writes poison the
    // queue so later events cannot hide a missing durable boundary.
    this.writes = this.writes.then(async () => {
      const expectedSeq = this.seq + 1;
      const assigned = await AgentRunEventStore.appendEvent({
        runId: this.runId, conversationId: this.conversationId, seq: expectedSeq, event,
      });
      // Older test adapters and third-party callers returned void.  The Rust
      // store returns the authoritative sequence; retain the expected value
      // only for that backwards-compatible in-memory path.
      this.seq = typeof assigned === 'number' ? assigned : expectedSeq;
      this.eventLog.append(event);
    });
    return this.writes;
  }

  commitModelStep(events: ConversationEvent[]): Promise<void> {
    if (!events.length) return Promise.resolve();
    const commit = (AgentRunEventStore as typeof AgentRunEventStore & {
      commitModelStep?: typeof AgentRunEventStore.commitModelStep;
    }).commitModelStep;
    if (typeof commit !== 'function') {
      return events.reduce((promise, event) => promise.then(() => this.record(event)), Promise.resolve());
    }
    this.writes = this.writes.then(async () => {
      const finalSeq = await commit.call(AgentRunEventStore, { runId: this.runId,
        conversationId: this.conversationId, events });
      this.seq = finalSeq;
      events.forEach((event) => this.eventLog.append(event));
    });
    return this.writes;
  }

  async compactHistory(messages: LlmMessage[], provider: string, model: string): Promise<LlmMessage[]> {
    return contextWindowManager.compact(messages, { provider, model, allowSummarize: true });
  }

  markCancelled(): void {
    this.cancelled = true;
  }

  async recordCancelled(): Promise<void> {
    this.cancelled = true;
    await this.record({
      type: 'context_change',
      kind: 'other',
      content: 'agent_run_cancelled',
    });
  }

  buildLlmMessages(baseHistory: LlmMessage[], renderMode: RenderMode = 'text_wrapper', resultBudget?: number): LlmMessage[] {
    const projected = this.eventLog.renderForModel(renderMode, resultBudget);
    if (projected.length === 0) return baseHistory;
    // Repeated user text can be an intentional correction or repeated request.
    // The caller owns the boundary between base history and this run's events.
    return [...baseHistory, ...projected];
  }

  /**
   * Assemble messages for one LLM round: stable prefix (never compacted) + compacted variable suffix.
   */
  async assembleRoundMessages(
    params: {
      prefixMessages: LlmMessage[];
      baseHistory: LlmMessage[];
      renderMode: RenderMode;
      provider: string;
      model: string;
      contextWindowTokens?: number;
      assistantChars?: number;
      reserveOutputTokens?: number;
      tools?: unknown;
      /** Per-history-message tool files, index-aligned with the base history
       *  (excluding the current input); compaction takes the covered prefix. */
      historyFiles?: readonly (readonly string[])[];
    },
    options?: AssembleRoundOptions,
  ): Promise<LlmMessage[]> {
    const variable = this.buildLlmMessages(params.baseHistory, params.renderMode, params.contextWindowTokens ? resultWireBudget(params) : undefined);
    let currentBudget = 0;
    let newSummary: string | undefined;
    const publishUsage = (used: number, budget: number) => {
      if (params.contextWindowTokens) useContextCompactionStore.getState().setUsage(this.assistantMessageId, {
        used, budget, provider: params.provider, model: params.model, window: params.contextWindowTokens,
        assistantChars: params.assistantChars ?? 0,
      });
    };
    const compactedVariable = await contextWindowManager.compact(variable, {
      provider: params.provider, model: params.model,
      contextWindowTokens: params.contextWindowTokens,
      reserveOutputTokens: params.reserveOutputTokens,
      prefixMessages: params.prefixMessages, tools: params.tools,
      historyFiles: params.historyFiles,
      allowSummarize: true,
      signal: options?.signal,
      autoCompact: options?.autoCompact,
      // After a failed background summary keep the run moving, rather than
      // retrying the summary at every tool boundary while the input still fits.
      compactThreshold: this.summaryDeferred ? 100 : options?.compactThreshold,
      onUsage: (used, budget) => {
        currentBudget = budget;
        publishUsage(used, budget);
      },
      onDeferred: () => {
        this.summaryDeferred = true;
        setCompactionProgress(this.assistantMessageId, 'compactFailed');
      },
      forceCompact: options?.forceCompact,
      onCompactionStart: () => setCompactionProgress(this.assistantMessageId, 'compacting'),
      // 本 run 的检查点优先；没有就用会话上一次的，实现跨轮续写。
      checkpoint: this.checkpoint ?? conversationCheckpoints.get(this.conversationId),
      onCheckpoint: async (checkpoint) => {
        const saveCheckpoint = (AgentRunEventStore as typeof AgentRunEventStore & {
          saveCheckpoint?: typeof AgentRunEventStore.saveCheckpoint;
        }).saveCheckpoint;
        if (typeof saveCheckpoint === 'function') {
          await saveCheckpoint.call(AgentRunEventStore, this.runId, checkpoint);
        }
        this.summaryDeferred = false;
        this.checkpoint = checkpoint;
        conversationCheckpoints.set(this.conversationId, checkpoint);
      },
      onCompacted: (info) => {
        if (!info.reused && info.coveredMessages > params.baseHistory.length) newSummary = info.summary;
        try {
          useContextCompactionStore.getState().setNotice({
            messageId: this.assistantMessageId,
            conversationId: this.conversationId,
            coveredMessages: info.coveredMessages,
            summary: info.summary,
            reused: info.reused,
            at: Date.now(),
          });
        } catch {
          // 提示只是辅助信息，写不进去不影响本轮
        }
      },
    }).catch(error => {
      if (!options?.signal?.aborted) setCompactionProgress(this.assistantMessageId, 'compactFailed');
      throw error;
    }).finally(() => setCompactionProgress(this.assistantMessageId));
    if (options?.forceCompact && compactedVariable === variable && !this.summaryDeferred) {
      setCompactionProgress(this.assistantMessageId, 'compactSkipped');
    }
    // A deferred rewrite can still return a validated previous checkpoint
    // without firing onCompacted. Raw histories are returned by identity.
    const projected = compactedVariable !== variable && currentBudget > 0
      ? this.ledger.attach(compactedVariable, this.eventLog.snapshot(), currentBudget, newSummary)
      : compactedVariable;
    if (projected !== compactedVariable) publishUsage(estimateTokens(projected), currentBudget);
    return enforceSingleLeadingSystem([...params.prefixMessages, ...projected]);
  }

  isCancelled(): boolean {
    return this.cancelled;
  }

  async finish(status: AgentRunStatus): Promise<void> {
    // Drain failure diagnostics queued by stream callbacks before closing the run.
    await this.writes.catch(() => {});
    await AgentRunEventStore.setRunStatus(this.runId, status);
  }
}
