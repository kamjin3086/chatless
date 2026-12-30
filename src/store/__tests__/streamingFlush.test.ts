/**
 * 流式写入的回归门槛。
 *
 * 背景：会话列表项（ConversationItem）的 memo 比较 updated_at，聊天页与侧边栏又都
 * 订阅 conversations。流式期间只要每帧改 updated_at 或每 chunk 写一次 store，
 * 整棵树就会跟着重渲染。这里固定住三条规则：
 *   1. 流式 flush 不更新会话 updated_at；
 *   2. STREAM_END 才更新一次；
 *   3. segments 仍然按帧写入（UI 的渲染依据）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  // node 环境没有 rAF：用 setTimeout 模拟一帧。
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as NodeJS.Timeout));
});

vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({ select: async () => [] }),
      getConversationRepository: () => ({}),
      getMessageRepository: () => ({ update: async () => {} }),
      isInitialized: () => false,
    }),
  },
}));

import { useChatStore } from '../chatStore';
import { captureRunDraft } from '@/lib/mcp/agentLoop/runDraft';

const CONVERSATION = 'conv-stream';
const MESSAGE = 'msg-stream';

function seed() {
  useChatStore.setState({
    conversations: [{
      id: CONVERSATION,
      title: '流式测试',
      created_at: 1,
      updated_at: 111,
      messages: [{
        id: MESSAGE,
        conversation_id: CONVERSATION,
        role: 'assistant',
        content: '',
        created_at: 1,
        updated_at: 1,
        status: 'loading',
        segments: [],
      }],
    }],
    currentConversationId: CONVERSATION,
    _messagesLoaded: { [CONVERSATION]: true },
  } as never);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

function conversationUpdatedAt(): number {
  return Number(useChatStore.getState().conversations[0]?.updated_at);
}

function currentSegments(): any[] {
  return (useChatStore.getState().conversations[0]?.messages?.[0] as any)?.segments || [];
}

beforeEach(() => {
  seed();
});

describe('streaming store writes', () => {
  it('never revives a stopped message when abort races rollback', async () => {
    const restore = captureRunDraft(MESSAGE);
    await useChatStore.getState().updateMessage(MESSAGE, { status: 'aborted' });
    await restore();
    expect(useChatStore.getState().conversations[0].messages[0].status).toBe('aborted');
  });

  it('rolls back only the disconnected attempt including still queued tokens', async () => {
    const store = useChatStore.getState();
    store.dispatchMessageAction(MESSAGE, { type: 'TOKEN_APPEND', chunk: 'previous' });
    await flush();
    const restore = captureRunDraft(MESSAGE);
    store.dispatchMessageAction(MESSAGE, { type: 'TOKEN_APPEND', chunk: 'discard' });
    await flush();
    store.dispatchMessageAction(MESSAGE, { type: 'TOKEN_APPEND', chunk: 'queued' });
    await restore();
    store.dispatchMessageAction(MESSAGE, { type: 'TOKEN_APPEND', chunk: 'retry' });
    await flush();
    expect(currentSegments().map(s => s.text).join('')).toBe('previousretry');
  });
  it('writes segments per flush but leaves updated_at alone until the stream ends', async () => {
    const store = useChatStore.getState();

    store.dispatchMessageAction(MESSAGE, { type: 'TOKEN_APPEND', chunk: '你好' } as never);
    await flush();
    expect(currentSegments().map((s: any) => s.text).join('')).toContain('你好');
    expect(conversationUpdatedAt()).toBe(111);

    useChatStore.getState().dispatchMessageAction(MESSAGE, { type: 'TOKEN_APPEND', chunk: '，世界' } as never);
    await flush();
    expect(currentSegments().map((s: any) => s.text).join('')).toContain('，世界');
    expect(conversationUpdatedAt()).toBe(111);
  });

  it('updates updated_at once when the stream ends', async () => {
    const store = useChatStore.getState();
    store.dispatchMessageAction(MESSAGE, { type: 'STREAM_END' } as never);
    await flush();

    expect(conversationUpdatedAt()).not.toBe(111);
  });

  it('holds the message in loading while the agent run is still active', async () => {
    // Between tool rounds the fsm leaves TOOL_RUNNING while the stream of that
    // round has ended; settling there would cut an in-flight run into "done".
    useChatStore
      .getState()
      .setAgentRunState({ assistantMessageId: MESSAGE, running: true, conversationId: CONVERSATION });

    useChatStore.getState().dispatchMessageAction(MESSAGE, { type: 'STREAM_END' } as never);
    await flush();
    const msg = () => (useChatStore.getState().conversations[0]?.messages?.[0] as any);
    expect(msg().status).toBe('loading');

    // The run ends: the next pass is allowed to settle the message.
    useChatStore
      .getState()
      .setAgentRunState({ assistantMessageId: MESSAGE, running: false, conversationId: CONVERSATION });
    useChatStore.getState().dispatchMessageAction(MESSAGE, { type: 'STREAM_END' } as never);
    await flush();
    expect(msg().status).toBe('sent');
  });

  it('settles a message with a failed tool as sent, not as a message-level error', async () => {
    // A single failed tool must not mark the whole message errored: the reply
    // can still settle normally, the card keeps its error state and the fold
    // row keeps showing the failure count. Only an explicit run failure
    // (written by the runner) errors the message.
    useChatStore.getState().dispatchMessageAction(MESSAGE, {
      type: 'TOOL_HIT', server: 'shell', tool: 'exec', cardId: 'card-1',
    } as never);
    useChatStore.getState().dispatchMessageAction(MESSAGE, {
      type: 'TOOL_RESULT', server: 'shell', tool: 'exec', ok: false,
      errorMessage: 'command failed', cardId: 'card-1',
    } as never);
    useChatStore.getState().dispatchMessageAction(MESSAGE, { type: 'STREAM_END' } as never);
    await flush();
    const msg = () => (useChatStore.getState().conversations[0]?.messages?.[0] as any);
    expect(msg().status).toBe('sent');
    const card = currentSegments().find((s: any) => s.kind === 'toolCard');
    expect(card.status).toBe('error');
    expect(card.errorMessage).toBe('command failed');
  });

  it('never overrides an explicit error status set by the runner', async () => {
    // The flush only touches loading messages; an explicit 'error' written by
    // AgentLoopRunner survives a late STREAM_END flush.
    await useChatStore.getState().updateMessage(MESSAGE, { status: 'error' });
    useChatStore.getState().dispatchMessageAction(MESSAGE, { type: 'STREAM_END' } as never);
    await flush();
    const msg = () => (useChatStore.getState().conversations[0]?.messages?.[0] as any);
    expect(msg().status).toBe('error');
  });
});
