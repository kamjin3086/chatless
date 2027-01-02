import { describe, expect, it, vi } from 'vitest';
import { CLOCK_BODY } from '@/lib/llm/providers/__tests__/clockFrames';
import { createStreamEvent } from '@/lib/llm/types/stream-events';
import { SCRIPT_RUN_TOOL_DEFINITION } from '@/lib/mcp/nativeTools/androidScript';
import { ToolCallEventHandler } from '../handlers/ToolCallEventHandler';
import { createPromptToolTrack } from '../promptTrack';
import type { StreamContext } from '../types';

const dispatchMessageAction = vi.hoisted(() => vi.fn());
vi.mock('@/store/chatStore', () => ({
  useChatStore: { getState: () => ({ dispatchMessageAction }) },
}));

const catalog = [
  {
    name: 'script__run',
    parameters: (SCRIPT_RUN_TOOL_DEFINITION.input_schema as { schema: unknown })
      .schema,
  },
];
const compact =
  '<tool_call>{"server":"script","tool":"run","args":{"source":"clock.now()"}}</tool_call>';

describe('prompt actions at the real card and coordinator boundary', () => {
  it.each([CLOCK_BODY, compact])(
    'one request, one running card and one unreadable neighbour: %s',
    async (raw) => {
      dispatchMessageAction.mockClear();
      const onToolCall = vi.fn();
      const context = {
        messageId: crypto.randomUUID(),
        conversationId: 'phone',
        metadata: { onToolCall },
      } as unknown as StreamContext;
      const handler = new ToolCallEventHandler();
      const track = createPromptToolTrack({
        track: 'prompt',
        catalog,
        dispatch: async (event) => {
          if (handler.canHandle(event)) await handler.handle(event, context);
        },
      });
      await track.onEvent(
        createStreamEvent.contentToken(
          raw + compact + '<tool_call>bad</tool_call>',
        ),
      );
      await track.onEvent(createStreamEvent.streamComplete());
      expect(onToolCall).not.toHaveBeenCalled();
      await track.flush();
      await track.flush();
      expect(onToolCall).toHaveBeenCalledOnce();
      expect(onToolCall.mock.calls[0][0]).toMatchObject({
        server: 'script',
        tool: 'run',
        args: { source: 'clock.now()' },
        callId: undefined,
      });
      const actions = dispatchMessageAction.mock.calls.map(
        ([, action]) => action,
      );
      expect(actions.map((action) => action.type)).toEqual([
        'TOOL_HIT',
        'TOOL_HIT',
        'TOOL_RESULT',
      ]);
      expect(actions[2]).toMatchObject({
        ok: false,
        cardId: actions[1].cardId,
      });
      expect(actions[0].cardId).not.toEqual(actions[1].cardId);
    },
  );
});
