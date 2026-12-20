import { useChatStore } from '@/store/chatStore';
import { useCallback, useState } from 'react';

/**
 * Per-conversation composer drafts (#214).
 *
 * The store is the single source of truth: the box renders
 * `inputDrafts[currentConversation]` read during render, so the first render
 * after a switch already shows the destination's own text - an empty string
 * included - or a blank box, never the outgoing conversation's text, and a
 * draft cleared elsewhere is never resurrected by a later commit. Typing
 * writes the current conversation's entry directly, skipping no-op writes;
 * with no conversation there is nothing to persist, so the text lives in a
 * scratch buffer that no conversation ever inherits.
 */
export function useConversationDraft(
  conversationId: string | null | undefined,
) {
  const id = conversationId || null;
  const stored = useChatStore((s) => (id ? s.inputDrafts?.[id] : undefined));
  const setInputDraft = useChatStore((s) => s.setInputDraft);
  const [scratchText, setScratchText] = useState('');
  // Text typed before any conversation existed is a scratch buffer: it must
  // not resurface once a conversation is around. Setting state during render
  // makes React re-render immediately, so the discarded render is never
  // shown (the documented "adjusting state when props change" pattern).
  if (id && scratchText !== '') setScratchText('');

  const setText = useCallback(
    (next: string) => {
      if (!id) {
        setScratchText(next);
        return;
      }
      const current = useChatStore.getState().inputDrafts?.[id];
      // No redundant write: the entry already holds this text (a failure
      // refill wrote it a moment ago, for one), or there is no entry and the
      // box is already blank.
      if ((current ?? '') === next) return;
      setInputDraft(id, next);
    },
    [id, setInputDraft],
  );

  const text = id ? (typeof stored === 'string' ? stored : '') : scratchText;
  return { text, setText };
}
