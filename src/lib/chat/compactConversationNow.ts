import {
  loadConversationCheckpoint,
  saveConversationCheckpoint,
} from '@/lib/mcp/agentLoop/AgentRunControlPlane';
import { setCompactionProgress } from '@/lib/mcp/agentLoop/runProgress';
import {
  type ContextCheckpoint,
  ContextWindowManager,
} from '@/lib/mcp/pipeline/context/ContextWindowManager';
import { useChatStore } from '@/store/chatStore';
import { useContextCompactionStore } from '@/store/contextCompactionStore';
import { buildContextHistory } from './contextUsage';
import { buildContextHistoryFiles } from './contextHistoryFiles';

export type CompactConversationNowResult = {
  status: 'compacted' | 'skipped' | 'failed';
  /** History entries the summary covers; set when a summary was applied or reused. */
  coveredMessages?: number;
};

const contextWindowManager = new ContextWindowManager();

/**
 * Run one manual compaction immediately, outside any run.
 *
 * The queued path (requestCompact) only takes effect at the next model boundary;
 * when the app is idle that never comes, so a tap looked dead. This builds the same
 * history the send path would (latest message versions, user/assistant turns, document
 * context - the shared buildContextHistory projection) and hands it to the same
 * ContextWindowManager with forceCompact, so the automatic threshold cannot veto it.
 *
 * The durable effect is the checkpoint: it is stored in the conversation-scoped cache
 * the control plane also reads, so the next request reuses the summary instead of
 * compacting again. That cache is process-memory only - the checkpoints table is keyed
 * by run id, so persisting a run-less checkpoint would need a schema change; after a
 * restart the next compaction simply summarizes once more.
 *
 * A failed summary surfaces here and now instead of silently at the next send; the
 * stored history is never touched either way - compaction only changes what the model
 * would receive.
 */
export async function compactConversationNow(params: {
  conversationId: string;
  provider: string;
  model: string;
  contextWindowTokens?: number;
  reserveOutputTokens?: number;
}): Promise<CompactConversationNowResult> {
  const conversation = useChatStore
    .getState()
    .conversations.find((item) => item.id === params.conversationId);
  let messages = conversation?.messages || [];
  // A trailing in-flight assistant turn is not history yet; summarizing it would
  // fold a message that is still being written into the record.
  const last = messages[messages.length - 1];
  if (last?.role === 'assistant' && last.status === 'loading')
    messages = messages.slice(0, -1);
  const history = buildContextHistory(messages);
  if (history.length === 0) return { status: 'skipped' };
  // One file list per history message, index-aligned with the projection above;
  // the manager consumes only the covered prefix.
  const historyFiles = buildContextHistoryFiles(messages);
  let coveredMessages: number | undefined;
  // The final onUsage sample of this compaction (the intact estimate, or the
  // post-summary estimate); written only when the compaction succeeds.
  let finalUsage: { used: number; budget: number } | undefined;
  try {
    const compacted = await contextWindowManager.compact(history, {
      provider: params.provider,
      model: params.model,
      contextWindowTokens: params.contextWindowTokens,
      reserveOutputTokens: params.reserveOutputTokens,
      allowSummarize: true,
      // A manual request ignores the automatic threshold entirely.
      forceCompact: true,
      checkpoint: loadConversationCheckpoint(params.conversationId),
      historyFiles,
      onUsage: (used, budget) => {
        finalUsage = { used, budget };
      },
      onCompactionStart: () =>
        setCompactionProgress(params.conversationId, 'compacting'),
      onCheckpoint: async (checkpoint: ContextCheckpoint) => {
        saveConversationCheckpoint(params.conversationId, checkpoint);
      },
      onCompacted: (info) => {
        coveredMessages = info.coveredMessages;
        // The same notice store the control plane writes, so the existing
        // "history compacted" marker keeps working. It is keyed by message id and
        // a manual compaction owns no new message, so the marker lands on the
        // conversation's latest assistant message.
        const anchor = [...messages]
          .reverse()
          .find((message) => message.role === 'assistant');
        if (!anchor) return;
        try {
          useContextCompactionStore.getState().setNotice({
            messageId: anchor.id,
            conversationId: params.conversationId,
            coveredMessages: info.coveredMessages,
            summary: info.summary,
            reused: info.reused,
            at: Date.now(),
          });
        } catch {
          // The notice is auxiliary; it must not fail the compaction.
        }
      },
    });
    if (compacted === history) return { status: 'skipped' };
    // Refresh the ring's usage sample on success: the same final estimate the
    // manager reported, anchored to the conversation's latest assistant message
    // (the same anchor the compaction notice uses). A failed compaction never
    // reaches here, so the previous sample stands.
    const anchor = [...messages]
      .reverse()
      .find((message) => message.role === 'assistant');
    if (
      anchor &&
      finalUsage &&
      typeof params.contextWindowTokens === 'number' &&
      Number.isFinite(params.contextWindowTokens)
    ) {
      try {
        useContextCompactionStore.getState().setUsage(anchor.id, {
          provider: params.provider,
          model: params.model,
          window: params.contextWindowTokens,
          used: finalUsage.used,
          budget: finalUsage.budget,
          assistantChars: anchor.content?.length ?? 0,
        });
      } catch {
        // The usage sample is auxiliary; it must not fail the compaction.
      }
    }
    return { status: 'compacted', coveredMessages };
  } catch {
    return { status: 'failed' };
  } finally {
    // Clear the busy marker whether the summary ran, reused or failed.
    setCompactionProgress(params.conversationId);
  }
}
