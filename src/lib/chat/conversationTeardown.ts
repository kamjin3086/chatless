/**
 * Unified cancel and in-memory teardown for conversation deletion
 * (plan A / Runtime).
 *
 * The sidebar/header, history and privacy clear-all routes all pass through
 * here: before the delete commits, cancel the work the conversation started
 * (reusing the Stop button's cancel chain); after the delete commits, clear
 * the conversation-scoped memory remnants. Only the given conversations are
 * touched; other conversations are unaffected.
 *
 * Protection against late writes for a deleted conversation lives in the
 * database migration triggers and the runtime guards, not here.
 */

import { ModelParametersService } from '@/lib/model-parameters';
import { AgentLoopRunner } from '@/lib/mcp/agentLoop/AgentLoopRunner';
import { revokeConversationGrantsAndCancelScripts } from '@/lib/mcp/scriptGrant';
import { useAuthorizationStore } from '@/store/authorizationStore';
import { useChatStore } from '@/store/chatStore';
import { useConversationAccessStore } from '@/store/conversationAccessStore';
import { useConversationAttachmentStore } from '@/store/conversationAttachmentStore';
import { useContextCompactionStore } from '@/store/contextCompactionStore';

function normalizeIds(conversationIds: string[]): string[] {
  return [
    ...new Set(
      conversationIds.map((id) => String(id || '').trim()).filter(Boolean),
    ),
  ];
}

/**
 * Stop all work a conversation started, before its delete commits.
 *
 * Reuses the Stop button's cancel chain (AgentLoopRunner.cancel): the
 * coordinator mark, pending-approval rejection, stream abort and owned
 * background shells stop together; background processes the conversation
 * started (dev server, watcher) are stopped here too.
 * markStaleRunsCancelled only updates the DB status and cannot stop running
 * work, so it is not used. `null` means every conversation (clear-all route).
 */
export async function cancelConversationWork(
  conversationIds: string[] | null,
): Promise<void> {
  const ids = conversationIds === null ? null : normalizeIds(conversationIds);
  if (ids !== null && ids.length === 0) return;

  if (ids === null) {
    AgentLoopRunner.cancelAll();
    useAuthorizationStore.getState().rejectAllAuthorizations();
  } else {
    for (const id of ids) {
      AgentLoopRunner.cancelForConversation(id);
      useAuthorizationStore.getState().rejectAuthorizationsByConversationId(id);
    }
  }

  try {
    const { getProcessSandbox } = await import('@/lib/skills/sandbox');
    const sandbox = getProcessSandbox();
    const targets =
      ids ?? useChatStore.getState().conversations.map((c) => c.id);
    await Promise.all(
      targets.map((id) => sandbox.stopConversationProcesses(id).catch(() => 0)),
    );
  } catch {
    // Failing to stop processes must not block the delete itself (the Rust
    // side still cleans up on app exit).
  }
}

/**
 * After a delete commits, clear the conversation-scoped memory remnants: the
 * conversation body and selection, input drafts, load flags, run state, mount
 * and working-dir caches, conversation grants, compaction notices and session
 * parameters, then drain the durable tool-result cleanup queue once for the
 * whole delete operation. `null` means every conversation (clear-all route).
 * Each step is best-effort: a remnant that cannot be cleared does not undo the
 * completed delete. The user's files stay untouched - the drain only removes
 * app-generated tool result files, and cleaning other artifacts is an
 * explicit action in settings.
 */
export async function clearConversationInMemoryState(
  conversationIds: string[] | null,
): Promise<void> {
  const ids =
    conversationIds === null ? null : new Set(normalizeIds(conversationIds));
  const removed = (conversationId: string) =>
    ids === null || ids.has(conversationId);

  // 1) chatStore: conversation body, current selection, drafts, load flags,
  // run state, stream-start signal.
  {
    const state = useChatStore.getState();
    const conversations = state.conversations.filter((c) => !removed(c.id));
    const pickKeys = <T>(record: Record<string, T> | undefined) => {
      const next: Record<string, T> = {};
      for (const [key, value] of Object.entries(record || {})) {
        if (!removed(key)) next[key] = value;
      }
      return next;
    };
    // Runs are keyed by assistant message id. A targeted delete drops a run
    // only when it is provably tied to a deleted conversation: the run carries
    // that conversationId, or its message id belongs to a deleted
    // conversation. A run without a conversationId whose message is unknown
    // is kept - dropping it would touch state unrelated to the delete. Ids are
    // compared as-is; nothing is trimmed or normalized into a different owner.
    const agentRuns: Record<
      string,
      { running: boolean; updatedAt: number; conversationId?: string }
    > = {};
    if (ids !== null) {
      const deletedMessageIds = new Set<string>();
      for (const conversation of state.conversations) {
        if (!ids.has(conversation.id)) continue;
        for (const message of conversation.messages || []) {
          deletedMessageIds.add(String(message.id));
        }
      }
      for (const [messageId, run] of Object.entries(state.agentRuns || {})) {
        const runConversationId = run?.conversationId;
        if (runConversationId) {
          if (!ids.has(runConversationId)) agentRuns[messageId] = run;
        } else if (!deletedMessageIds.has(messageId)) {
          agentRuns[messageId] = run;
        }
      }
    }
    useChatStore.setState({
      conversations,
      currentConversationId:
        state.currentConversationId && removed(state.currentConversationId)
          ? (conversations[0]?.id ?? null)
          : state.currentConversationId,
      lastUsedModelPerChat: pickKeys(state.lastUsedModelPerChat),
      _messagesLoaded: pickKeys(state._messagesLoaded),
      inputDrafts: pickKeys(state.inputDrafts),
      agentRuns,
      lastStreamConvId:
        state.lastStreamConvId && removed(state.lastStreamConvId)
          ? null
          : state.lastStreamConvId,
    });
  }

  // 2) Conversation-scoped mounts and @WorkDir caches go away with it.
  try {
    const attachments = useConversationAttachmentStore.getState();
    const targets =
      ids === null
        ? [
            ...new Set([
              ...Object.keys(attachments.sessionDirByConversation),
              ...Object.keys(attachments.mountedDirByConversation),
              ...Object.keys(attachments.workspaceErrorByConversation),
              ...Object.keys(attachments.knowledgeBaseByConversation),
              ...Object.keys(attachments.archivedConversations),
            ]),
          ]
        : [...ids];
    for (const id of targets) {
      attachments.clearMountedDir(id);
      attachments.archiveConversation(id, false);
      attachments.clearWorkingDir(id);
      attachments.clearWorkspaceError(id);
      attachments.clearKnowledgeBase(id);
    }
  } catch (error) {
    console.warn(
      '[conversationTeardown] failed to clear attachment caches:',
      error,
    );
  }

  // 3) Conversation grants (per-conversation auto-approval and directory/tool
  // grants) only mean something inside that conversation. The whole-conversation
  // revoke also cancels the conversation's script jobs (#324): cancelConversationWork
  // above stops runs it can see, but a grant dropped here must not leave a
  // registered job alive on its own.
  try {
    const access = useConversationAccessStore.getState();
    const targets = ids === null ? Object.keys(access.conversations) : [...ids];
    for (const id of targets) revokeConversationGrantsAndCancelScripts(id);
  } catch (error) {
    console.warn(
      '[conversationTeardown] failed to clear conversation grants:',
      error,
    );
  }

  // 4) Session parameter settings.
  try {
    if (ids === null) {
      // Keys in session-parameters.json are `session_${conversationId}_params`
      // (StorageUtil.setSessionParameters, src/lib/storage.ts). Parse with a
      // strict prefix/suffix match: a substring replace could cut inside an id
      // that itself contains the prefix or suffix and name the wrong owner.
      const prefix = 'session_';
      const suffix = '_params';
      const keys = await ModelParametersService.getAllSessionParameterKeys();
      for (const key of keys) {
        if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
        const conversationId = key.slice(
          prefix.length,
          key.length - suffix.length,
        );
        if (!conversationId) continue;
        await ModelParametersService.removeSessionParameters(conversationId);
      }
    } else {
      for (const id of ids)
        await ModelParametersService.removeSessionParameters(id);
    }
  } catch (error) {
    console.warn(
      '[conversationTeardown] failed to clear session parameters:',
      error,
    );
  }

  // 5) In-process compaction notices (keyed by message; the value carries the
  // conversation).
  try {
    const compaction = useContextCompactionStore.getState();
    for (const [messageId, notice] of Object.entries(compaction.notices)) {
      if (notice?.conversationId && removed(notice.conversationId))
        compaction.clearNotice(messageId);
    }
  } catch (error) {
    console.warn(
      '[conversationTeardown] failed to clear compaction notices:',
      error,
    );
  }

  // 6) Drain the durable tool-result cleanup queue once for the whole delete
  // operation: the single, batch and clear-all routes all land here, so the
  // drain runs exactly once per committed delete. Best-effort - the drain
  // never rejects on its own, and even an unexpected failure leaves the
  // completed delete standing.
  try {
    const { drainQueuedToolResultCleanupBestEffort } = await import(
      '@/lib/mcp/toolResultCleanup'
    );
    await drainQueuedToolResultCleanupBestEffort();
  } catch {
    // The queue module or database may be unavailable; the delete stands.
  }
}
