/**
 * The prompt tool track's stream rewrite.
 *
 * A run that cannot use native tools has `tools` removed from its request, so the
 * model writes its call as text — `<use_mcp_tool>…`, `<tool_call>…`, the
 * GPT-OSS channel form — and, without this, that text is simply displayed as the
 * answer. The composer (#163) tells such a run which tools it may call; this
 * turns the answer back into the `tool_call` events the rest of the agent loop
 * already consumes, so the existing card, approval and stop paths are the ones
 * that run.
 *
 * Native runs must never parse text: a model that supports tools can also echo a
 * call in prose, and executing that echo would run one tool twice for one
 * question. So the decision is the run's track, resolved once, not a heuristic.
 */

import { ToolChannelParser } from '@/lib/llm/adapters/ToolChannelParser';
import type { StreamEvent } from '@/lib/llm/types/stream-events';
import { createStreamEvent } from '@/lib/llm/types/stream-events';
import type { ToolTrack } from '@/lib/llm/types/tool-capability';

export interface PromptToolTrack {
  /** Feed every provider event through here; what survives is handed to `dispatch`. */
  onEvent(event: StreamEvent): Promise<void>;
  /**
   * End of the turn. Providers do not all emit `stream_complete` — completion is
   * the callback — so the buffered text is parsed here, once, before the answer
   * is finalised.
   */
  flush(): Promise<void>;
  /**
   * True when this turn produced something the user can see: surviving text, a
   * read call, or the not-executed card. The agent loop uses it so a card-only
   * turn is not reported as an empty answer.
   */
  producedOutput(): boolean;
}

export function createPromptToolTrack(input: {
  /** `native` and `disabled` runs are pass-throughs. */
  track: ToolTrack;
  /**
   * False for a regeneration: that run is not allowed to call tools, so text must
   * not become a call there either. Native runs have no equivalent text to parse,
   * which is why the two tracks behave the same without it.
   */
  allowTextCalls?: boolean;
  catalog?: import('@/lib/llm/adapters/decodeTextCall').ToolCatalog;
  onDuplicate?: () => void;
  acceptsFinish?: () => boolean;
  /** Where surviving events go: the orchestrator's event path, in order. */
  dispatch: (event: StreamEvent) => Promise<void> | void;
}): PromptToolTrack {
  const parseText = input.track === 'prompt' && input.allowTextCalls !== false;

  if (!parseText) {
    let forwardedContent = false;
    return {
      onEvent: async (event) => {
        if (event.type === 'content_token' && event.content) forwardedContent = true;
        await input.dispatch(event);
      },
      flush: async () => {},
      producedOutput: () => forwardedContent,
    };
  }

  const parser = new ToolChannelParser(input.catalog);
  // Only the transport's successful completion callback may release requests.
  // A finish_reason can arrive after the final closing tag, in a separate delta.
  const pending: Extract<StreamEvent,{type:'tool_call'}>[] = [];
  let complete: StreamEvent | undefined;
  let flushed = false;
  let produced = false;
  let unexpectedNative = false;
  const forward = async (event: StreamEvent, synthetic = false) => {
    const before = parser.duplicates;
    const events = parser.rewriteEvents([event]);
    for (let i = before; i < parser.duplicates; i++) input.onDuplicate?.();
    for (const next of events) {
      if (next.type === 'stream_complete') {
        if (!synthetic) complete = next;
      } else if (next.type === 'tool_call') {
        pending.push(next);
      } else {
        if (next.type === 'content_token') produced = true;
        await input.dispatch(next);
      }
    }
  };
  return {
    async onEvent(event) {
      if (flushed) return;
      // This request advertised no native tools. Never promote an unsolicited
      // second representation, even when it precedes the text in the stream.
      if (event.type === 'tool_call') unexpectedNative = true;
      else await forward(event);
    },
    async flush() {
      if (flushed) return;
      flushed = true;
      await forward(createStreamEvent.streamComplete(), true);
      if (unexpectedNative && !pending.length) pending.push(createStreamEvent.toolCall('', undefined, undefined, true));
      const rejected = input.acceptsFinish?.() === false;
      for (const event of pending) {
        produced = true;
        // The raw frame belongs only on a not-executed card. A compact JSON
        // frame is not a provider call ID, even if it fits its length limit.
        const card = rejected || event.notExecuted
          ? createStreamEvent.toolCall(event.toolCall, undefined, undefined, true)
          : { ...event, toolCall: '' };
        await input.dispatch(card);
      }
      if (complete) await input.dispatch(complete);
    },
    producedOutput: () => produced,
  };
}
