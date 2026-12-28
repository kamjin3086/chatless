import { useChatStore } from '@/store/chatStore';

/** Capture only immutable display data, never rewind committed tools or the run log. */
export function captureRunDraft(id: string): () => Promise<void> {
  const state = useChatStore.getState();
  const conversationId = state.agentRuns?.[id]?.conversationId;
  const owner = state.conversations.find((c) =>
    conversationId
      ? c.id === conversationId
      : c.messages?.some((m) => m.id === id),
  );
  const before = owner?.messages.find((m) => m.id === id);
  return async () => {
    if (!before) return;
    const store = useChatStore.getState();
    const current = store.conversations
      .find((c) => c.id === owner?.id)
      ?.messages.find((m) => m.id === id);
    if (current?.status !== 'loading') return;
    // Pending frame actions are not in the snapshot; discard them before restoring.
    store.dispatchMessageAction(id, { type: 'DISCARD_DRAFT_QUEUE' });
    await store.updateMessage(id, {
      content: before.content,
      segments: before.segments ?? [],
      segments_vm: before.segments_vm,
      thinking_duration: before.thinking_duration,
      thinking_start_time: before.thinking_start_time,
    });
  };
}
