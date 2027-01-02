import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamCallbacks, Message } from '@/lib/llm/types';
import type { Conversation, Message as ChatMessage } from '@/types/chat';
import { AgentLoopRunner, EMPTY_MODEL_OUTPUT_NOTICE } from '../AgentLoopRunner';

import { clockFrames } from '@/lib/llm/providers/__tests__/clockFrames';
import {SKILL_USAGE_TOOLS} from '@/lib/mcp/nativeTools/skillUnifiedTools';
import { SCRIPT_RUN_TOOL_DEFINITION } from '@/lib/mcp/nativeTools/androidScript';

const mocks = vi.hoisted(() => {
  const conversations: Conversation[] = [];
  return { guidance: false, web: false, fetch: vi.fn(), stream: vi.fn(), execute: vi.fn(), append: vi.fn(), status: vi.fn(), cite: vi.fn(),
    loadEvents: vi.fn(), capability: vi.fn(), evidence: vi.fn(),
    store: { conversations, setAgentRunState: vi.fn(), updateMessage: vi.fn(), updateMessageContentInMemory: vi.fn(), dispatchMessageAction: vi.fn() },
  };
});
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.fetch }));
vi.mock('@/lib/llm', () => ({ streamChat: mocks.stream, cancelStream: vi.fn(), chat: vi.fn() }));
vi.mock('@/lib/llm/ProviderRegistry', () => ({ ProviderRegistry: { get: () => ({ cancelStream: vi.fn() }) } }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/mcp/pipeline', () => ({
  ToolInvocation: class { constructor(params: unknown) { Object.assign(this, params); } },
  ToolExecutionPipeline: class { run = mocks.execute; },
}));
vi.mock('@/lib/mcp/pipeline/adapters', () => ({ createDefaultAdapters: () => [] }));
vi.mock('@/lib/mcp/ToolCallCoordinator', () => ({ ToolCallCoordinator: { getInstance: () => ({
  isMessageCancelled: () => false, cancelMessage: vi.fn(), markToolCallComplete: vi.fn(),
}) } }));
vi.mock('@/store/chatStore', () => ({ useChatStore: { getState: () => mocks.store } }));
vi.mock('@/store/toolLoadRequestStore', () => ({ useToolLoadRequestStore: { getState: () => ({ reset: vi.fn() }) } }));
vi.mock('@/lib/rag/CitationService', () => ({ applyCitations: mocks.cite }));
vi.mock('@/lib/rag/EvidenceRegistry', () => ({
  listEvidence: mocks.evidence, clearEvidenceRegistry: vi.fn(), restoreEvidence: vi.fn(),
}));
vi.mock('@/lib/mcp/promptInjector', () => ({ buildMcpSystemInjections: async () => ({ useNativeTools: true,
  systemMessages: mocks.guidance ? [{id:'builtin:android-scripting',layer:'conversation',order:75,content:'ESSENTIALS'}] : [],
  builtinGuides: new Map([['android-scripting',{id:'builtin:android-scripting',layer:'turn',order:75,content:'FULL_WORKFLOW'}]]),
  nativeTools: [...(mocks.web ? [{name:'web__search',parameters:{type:'object'}}] : []),
    {name:'skill__guide',parameters:(SKILL_USAGE_TOOLS.find(t=>t.name==='guide')!.input_schema as {schema:unknown}).schema},
    {name: 'script__run', parameters: (SCRIPT_RUN_TOOL_DEFINITION.input_schema as { schema: unknown }).schema}] }) }));

vi.mock('../resolveAgentToolCapability', () => ({ resolveAgentToolCapability: mocks.capability }));
vi.mock('../AgentRunEventStore', () => ({ AgentRunEventStore: {
  ensureRun: vi.fn(), loadEvents: mocks.loadEvents, appendEvent: mocks.append, setRunStatus: mocks.status,
} }));
vi.mock('@/lib/chat/stream/StreamOrchestrator', () => ({ StreamOrchestrator: class {
  content = '';
  constructor(private config: any) {}
  getContext() { return { content: this.content }; }
  createCallbacks() {
    return {
      onStart:(simulateBypass=false)=>simulateBypass && this.config.onToolCall({server:'script',tool:'run',args:{source:'1'},callId:'bypass',cardId:'bypass',lockKey:'bypass'}),
      onEvent: async (event: any) => {
        await Promise.resolve(); // Exercise providers that do not await callbacks.
        if (event.type === 'tool_call' && !event.notExecuted) {
          // A native event carries `request`; the prompt track's synthesised
          // event carries the parsed call and the handler mints the ids.
          await this.config.onToolCall(event.request ?? {
            server: event.parsed?.serverName,
            tool: event.parsed?.toolName,
            args: event.parsed?.arguments ? JSON.parse(event.parsed.arguments) : {},
            callId: event.toolCall || 'prompt-call',
            cardId: 'card',
            lockKey: event.toolCall,
          });
        }
        if (event.type === 'content_token') this.content += event.content;
      },
      onComplete: vi.fn(), onError: this.config.onError,
    };
  }
} }));

import { DEFAULT_RUN_SETTINGS, getRunSettings } from '../runSettings';
import { useRunProgress, requestCompact } from '../runProgress';
vi.mock('../runSettings', async importOriginal => ({
  ...await importOriginal<typeof import('../runSettings')>(), getRunSettings: vi.fn(),
}));
const params = {
  assistantMessageId: 'run', conversationId: 'conversation', provider: 'test', model: 'model',
  historyForLlm: [{ role: 'user', content: 'write' }] as Message[], originalUserContent: 'write',
};
function tool(callbacks: StreamCallbacks, id: string, preResult?: unknown) {
  callbacks.onEvent?.({ type: 'tool_call', request: {
    server: 'fs', tool: 'write', callId: id, cardId: id, lockKey: id, args: { path: id }, preResult,
  } } as any);
}
function finish(callbacks: StreamCallbacks) { callbacks.onComplete?.(); }

beforeEach(() => {
  // Reset queued one-shot implementations as well as call history. A test
  // may fail at a durable boundary before consuming its prepared transport.
  vi.resetAllMocks();
  vi.mocked(getRunSettings).mockResolvedValue({ ...DEFAULT_RUN_SETTINGS, retryDelayMs: 0, retryEnabled: false });
  mocks.guidance = false;
  mocks.web = false;
  mocks.store.conversations = [];
  mocks.capability.mockReturnValue({ track: 'native', useNativeTools: true, renderMode: 'tool_role' });
  mocks.append.mockResolvedValue(undefined);
  mocks.status.mockResolvedValue(undefined);
  mocks.loadEvents.mockResolvedValue([]);
  mocks.evidence.mockReturnValue([]);
  mocks.store.updateMessage.mockResolvedValue(undefined);
  mocks.execute.mockResolvedValue({ ok: true });
  mocks.stream.mockImplementation(async (_p, _m, _history, cb) => finish(cb));
});

describe('AgentLoopRunner execution boundaries', () => {
  it.each(['SYNTAX','RUNTIME','SCRIPT_GRANT_REQUIRED'])('adds guidance only after confirmed %s without replay',async code=>{
    mocks.guidance = true;
    mocks.execute.mockResolvedValue({ok:false,error:{code,message:'private exception'}});
    mocks.stream.mockImplementationOnce(async (_p,_m,_history,cb)=>{
      cb.onEvent({type:'tool_call', request:{server:'script',tool:'run',args:{source:'1'},callId:'one',cardId:'one',lockKey:'one'}});
      finish(cb);
    }).mockImplementationOnce(async (_p,_m,_history,cb)=>{
      cb.onEvent({type:'content_token',content:'done'});
      finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    const systems=mocks.stream.mock.calls.map(([, ,messages])=>JSON.stringify(messages.filter((m:Message)=>m.role==='system')));
    expect(systems[0]).toContain('ESSENTIALS');
    expect(systems[1]).toContain(code==='SCRIPT_GRANT_REQUIRED'?'ESSENTIALS':'FULL_WORKFLOW');
    expect(systems[1]).not.toContain('private exception');
  });
  it.each([true,false])('does not duplicate guides after repeated failures (read first: %s)',async readFirst=>{
    mocks.guidance = true;
    const sequence = readFirst ? ['skill','script','script'] : ['script','script'];
    mocks.execute.mockImplementation(async ({server})=> server === 'skill' ? {ok:true} : {ok:false,error:{code:'RUNTIME'}});
    let step=0;
    mocks.stream.mockImplementation(async (_p,_m,_history,cb)=>{
      const server=sequence[step++];
      const callId=String(step);
      if(server) cb.onEvent({type:'tool_call',request:{server,tool:server==='skill'?'guide':'run',args:server==='skill'?{id:'android-scripting'}:{source:callId},callId,cardId:callId,lockKey:callId}});
      else cb.onEvent({type:'content_token',content:'done'});
      finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledTimes(sequence.length);
    const prefix=mocks.stream.mock.calls.at(-1)![2].filter((m:Message)=>m.role==='system');
    expect(JSON.stringify(prefix).match(/FULL_WORKFLOW/g)??[]).toHaveLength(readFirst?0:1);
  });
  function configure(maxToolRounds = 50, retryDelayMs = 0) {
    vi.mocked(getRunSettings).mockResolvedValue({ ...DEFAULT_RUN_SETTINGS, maxToolRounds, retryDelayMs });
  }
  it('allows fifty default batches and still accepts the closing answer', async () => {
    vi.mocked(getRunSettings).mockResolvedValue(DEFAULT_RUN_SETTINGS);
    let count = 0;
    mocks.stream.mockImplementation(async (_p, _m, _history, cb) => {
      if (++count <= 50) tool(cb, 'round-' + count);
      else cb.onEvent({ type: 'content_token', content: 'done' });
      finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledTimes(50);
    expect(mocks.stream).toHaveBeenCalledTimes(51);
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
  });
  it('counts batches, permits final text and never executes an over-budget request', async () => {
    configure(1);
    mocks.stream.mockImplementation(async (_p, _m, _history, cb) => {
      tool(cb, 'a'); tool(cb, 'b'); finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(mocks.stream.mock.calls[1][4].toolChoice).toBe('none');
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'paused');
    expect(useRunProgress.getState().entries.run).toEqual({ kind: 'paused', reason: 'rounds' });
    expect(mocks.append.mock.calls.filter(([p]) => p.event.type === 'tool_call_requested')).toHaveLength(2);
  });
  it('recovers only the failed model step after tools, ignoring late callbacks and draft calls', async () => {
    configure(1);
    const onStreamError = vi.fn();
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'a'); finish(cb); });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      tool(cb, 'draft'); cb.onError(new Error('connection lost')); finish(cb);
    });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: 'done' }); finish(cb);
    });
    await AgentLoopRunner.run({ ...params, runtimeHooks: { onStreamError } });
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.stream.mock.calls[2][2]).toEqual(mocks.stream.mock.calls[1][2]);
    expect(onStreamError).not.toHaveBeenCalled();
  });
  it.each([['connection lost', 5], ['HTTP 401', 1]] as const)('bounds retries for %s', async (reason, count) => {
    configure();
    mocks.stream.mockImplementation(async (_p, _m, _history, cb) => cb.onError(new Error(reason)));
    await AgentLoopRunner.run(params);
    expect(mocks.stream).toHaveBeenCalledTimes(count);
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
  });
  it('offers continuation rather than an empty-answer error when the final pass cannot answer', async () => {
    configure(1);
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'a'); finish(cb); });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'paused');
    expect(useRunProgress.getState().entries.run).toEqual({ kind: 'paused', reason: 'rounds' });
  });
  it('sends a failed tool result back and reconnects only the model, without replaying the tool', async () => {
    configure();
    mocks.execute.mockResolvedValueOnce({ ok: false, resultStatus: 'failed', error: { message: 'lookup timed out' } });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'lookup'); finish(cb); });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => cb.onError(new Error('SSE_NETWORK_INTERRUPTED')));
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: 'The lookup failed.' }); finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.stream).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(mocks.stream.mock.calls[1][2])).toContain('lookup timed out');
    expect(mocks.stream.mock.calls[2][2]).toEqual(mocks.stream.mock.calls[1][2]);
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
  });
  async function thinkOnly(_p: unknown, _m: unknown, _h: unknown, cb: any) {
    cb.onEvent({ type: 'thinking_token', content: 'private-reasoning' });
    cb.onFinishReason?.('stop');
    finish(cb);
  }

  it.each(['native', 'prompt'])('recovers a completed thinking-only %s turn once without tools', async (track) => {
    mocks.capability.mockReturnValue({ track, useNativeTools: track === 'native', renderMode: 'tool_role' });
    const log = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      mocks.stream.mockImplementationOnce(thinkOnly).mockImplementationOnce(async (_p, _m, _h, cb) => {
        cb.onEvent({ type: 'content_token', content: 'No live data available.' });
        finish(cb);
      });
      await AgentLoopRunner.run(params);
      expect(mocks.stream).toHaveBeenCalledTimes(2);
      const [, , messages, , options] = mocks.stream.mock.calls[1];
      expect(options.tools).toBeUndefined();
      expect(options.toolChoice).toBe('none');
      expect(messages[0].role).toBe('system');
      expect(messages[0].content).toContain('Do not call tools');
      expect(JSON.stringify(messages)).not.toContain('private-reasoning');
      expect(JSON.stringify(mocks.append.mock.calls)).not.toContain('Do not call tools');
      expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
      const logs = JSON.stringify(log.mock.calls);
      expect(logs).toContain('thinkingChars');
      expect(logs).toContain('stop');
      expect(logs).not.toContain('private-reasoning');
      expect(logs).not.toContain('No live data available.');
    } finally { log.mockRestore(); }
  });

  it.each(['native', 'markup', 'thinking', 'disconnect'])('never executes or retries a recovery returning %s', async (kind) => {
    configure();
    mocks.stream.mockImplementationOnce(thinkOnly).mockImplementationOnce(async (p, m, h, cb) => {
      if (kind === 'disconnect') return cb.onError(new Error('connection lost'));
      if (kind === 'thinking') return thinkOnly(p, m, h, cb);
      if (kind === 'native') tool(cb, 'blocked');
      else cb.onEvent({ type: 'content_token', content: '<tool_call>{"server":"fs","tool":"write","args":{}}</tool_call>' });
      finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.append.mock.calls.some(([p]) => p.event.type === 'tool_call_requested')).toBe(false);
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
  });

  it('does not rerun a tool before recovering the final answer', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _h, cb) => { tool(cb, 'once'); finish(cb); })
      .mockImplementationOnce(thinkOnly)
      .mockImplementationOnce(async (_p, _m, _h, cb) => { cb.onEvent({ type: 'content_token', content: 'done' }); finish(cb); });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
  });

  it.each(['regenerate', 'length', 'content_filter', 'tool_calls', 'unknown', 'limit', 'image'])('does not recover %s', async (kind) => {
    if (kind === 'limit') configure(0);
    mocks.stream.mockImplementationOnce(async (_p, _m, _h, cb) => {
      cb.onEvent({ type: 'thinking_token', content: 'notes' });
      cb.onFinishReason?.(['length', 'content_filter', 'tool_calls', 'unknown'].includes(kind) ? kind : 'stop');
      finish(cb);
    });
    await AgentLoopRunner.run({ ...params, regenerate: kind === 'regenerate',
      input: kind === 'image' ? { text: 'write', images: ['photo'] } : undefined });
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('discards a thinking-only inline draft before a plain answer', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _h, cb) => {
      cb.onEvent({ type: 'content_token', content: '<think>private</think>  ' });
      finish(cb);
    }).mockImplementationOnce(async (_p, _m, _h, cb) => {
      cb.onEvent({ type: 'content_token', content: 'done' });
      finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocks.append.mock.calls)).not.toContain('private');
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
  });

  it('does not treat a completed empty response as a disconnect', async () => {
    configure();
    await AgentLoopRunner.run(params);
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
  });
  it('aborts the delay without making another request', async () => {
    configure(50, 30000);
    mocks.stream.mockImplementation(async (_p, _m, _history, cb) => cb.onError(new Error('connection lost')));
    const running = AgentLoopRunner.run(params);
    await vi.waitFor(() => expect(useRunProgress.getState().entries.run?.kind).toBe('retry'));
    AgentLoopRunner.cancel({ assistantMessageId: 'run' });
    await running;
    expect(mocks.stream).toHaveBeenCalledTimes(1);
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'cancelled');
  });
  it('continues the original task through two explicit runs without promoting queued steering early', async () => {
    const { chat } = await import('@/lib/llm');
    vi.mocked(chat).mockResolvedValue({ content: 'lossy summary', raw: null });
    const conversationId = 'ledger-chain';
    const parent = [
      { type: 'user_message', content: 'Protect Orion-998' },
      { type: 'tool_call_requested', callId: 'f1', server: 'fs', tool: 'read' },
      { type: 'tool_call_output', callId: 'f1', server: 'fs', tool: 'read', isError: true, output: { stored: true, resultStatus: 'failed', attachmentId: 'result_chain', truncated: true }, resultAttachmentId: 'result_chain' },
      { type: 'queued_user_input', inputId: 'rev', content: 'Switch to TSV' },
    ];
    const historyForLlm = Array.from({ length: 12 }, (_, i): Message => ({ role: 'assistant', content: `Prior ${i}` }));
    for (const [id, prior] of [['first', 'prior'], ['second', 'first']]) {
      mocks.loadEvents.mockImplementation(async runId => runId === prior ? parent : []);
      mocks.append.mockClear();
      requestCompact(conversationId);
      await AgentLoopRunner.run({ ...params, assistantMessageId: id, conversationId, historyForLlm,
        continuationRunId: prior, continuationPrompt: 'Continue the task',
        options: { contextWindowTokens: 16384, maxTokens: 1024 } });
      const wire = mocks.stream.mock.calls.at(-1)?.[2] as Message[];
      const note = wire.find(m => m.content?.startsWith('[Task ledger]'))?.content;
      expect(note).toContain('Protect Orion-998');
      expect(note).toContain('Switch to TSV');
      expect(note).toContain('fs.read');
      expect(note).toContain('result_chain');
      expect(note).not.toContain('Continue the task');
      const persisted = mocks.append.mock.calls.map(([row]) => row.event);
      parent.splice(0, parent.length, ...persisted);
    }
  });
  it('consumes manual compaction at a safe step boundary', async () => {
    requestCompact('conversation');
    await AgentLoopRunner.run(params);
    expect(useRunProgress.getState().pending.conversation).toBeUndefined();
  });
  it('injects only covered tool-card paths into the next model request', async () => {
    const { chat } = await import('@/lib/llm');
    vi.mocked(chat).mockResolvedValueOnce({ content: 'checkpoint', raw: null });
    const conversationId = 'round-files';
    requestCompact(conversationId);
    const historyForLlm = Array.from({ length: 10 }, (_, i): Message => ({
      role: i % 2 ? 'assistant' : 'user', content: `turn ${i}`,
    }));
    await AgentLoopRunner.run({
      ...params, conversationId, historyForLlm: [...historyForLlm, ...params.historyForLlm],
      historyFiles: [[], ['src/covered.ts'], [], ['src/recent.ts']],
      options: { contextWindowTokens: 16384, maxTokens: 1024 },
    });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(chat).mock.calls[0][2])).not.toContain('src/covered.ts');
    const sent = mocks.stream.mock.calls[0][2];
    expect(sent[0].content).toContain('src/covered.ts');
    expect(sent[0].content).not.toContain('src/recent.ts');
  });
  it('waits for complete callbacks even when the transport start returns early', async () => {
    let callbacks!: StreamCallbacks;
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { callbacks = cb; tool(cb, 'a'); });
    const running = AgentLoopRunner.run(params);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    expect(mocks.execute).not.toHaveBeenCalled();
    finish(callbacks);
    await running;
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.append.mock.calls.findIndex(([p]) => p.event.type === 'tool_call_requested')).toBeGreaterThanOrEqual(0);
  });

  it('discards tool calls from a failed partial stream', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      tool(cb, 'a'); cb.onError(new Error('connection lost'));
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
  });

  it('persists requests first and executes writes sequentially in call order', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: 'I will write both.' });
      tool(cb, 'a'); tool(cb, 'b'); finish(cb);
    });
    let release!: () => void;
    mocks.execute.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ ok: true }); }));
    const running = AgentLoopRunner.run(params);
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    expect(mocks.append.mock.calls.filter(([p]) => p.event.type === 'tool_call_requested')).toHaveLength(2);
    release();
    await running;
    expect(mocks.execute.mock.calls.map(([p]) => p.callId)).toEqual(['a', 'b']);
    const history = mocks.stream.mock.calls[1][2] as Message[];
    expect(history.find((m) => m.tool_calls)?.content).toBe('I will write both.');
    expect(history.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['a', 'b']);
    const started = mocks.append.mock.calls.filter(([p]) => p.event.type === 'tool_call_started').map(([p]) => p.event.callId);
    expect(started).toEqual(['a', 'b']);
  });

  it('delivers steering before dispatching later calls from the completed response', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      tool(cb, 'a'); tool(cb, 'b'); finish(cb);
    });
    let release!: () => void;
    mocks.execute.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ ok: true }); }));
    const running = AgentLoopRunner.run(params);
    await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
    await expect(AgentLoopRunner.steer('run', 'do something else')).resolves.toBe(true);
    release();
    await running;

    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const bOutput = mocks.append.mock.calls
      .map(([p]) => p.event)
      .find((event) => event.type === 'tool_call_output' && event.callId === 'b');
    expect(bOutput.output.error.code).toBe('NOT_DISPATCHED');
    const followUpHistory = mocks.stream.mock.calls[1][2] as Message[];
    const firstToolResult = followUpHistory.findIndex((message) => message.role === 'tool');
    const supplement = followUpHistory.findIndex((message) => message.role === 'user' && message.content === 'do something else');
    expect(firstToolResult).toBeGreaterThanOrEqual(0);
    expect(supplement).toBeGreaterThan(firstToolResult);
  });

  it('does not execute when persisting the request fails', async () => {
    mocks.append.mockRejectedValue(new Error('disk full'));
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'a'); finish(cb); });
    await expect(AgentLoopRunner.run(params)).rejects.toThrow('disk full');
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
  });

  it('stops dispatch when saving an executed result fails', async () => {
    mocks.append.mockImplementation(async ({ event }) => { if (event.type === 'tool_call_output') throw new Error('disk full'); });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'a'); tool(cb, 'b'); finish(cb); });
    await expect(AgentLoopRunner.run(params)).rejects.toThrow('disk full');
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.stream).toHaveBeenCalledTimes(1);
  });

  it('feeds argument errors back without executing and keeps current input once', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      tool(cb, 'a', { error: 'INVALID_ARGUMENTS' }); finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).not.toHaveBeenCalled();
    const history = mocks.stream.mock.calls[1][2] as Message[];
    expect(history.filter((m) => m.role === 'user' && m.content === 'write')).toHaveLength(1);
    expect(history.find((m) => m.role === 'tool')?.content).toContain('INVALID_ARGUMENTS');
  });

  it('pauses on unknown side effects and records remaining calls as unexecuted', async () => {
    mocks.execute.mockResolvedValueOnce({ ok: false, resultStatus: 'unknown' });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'a'); tool(cb, 'b'); finish(cb); });
    await AgentLoopRunner.run(params);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'paused');
    const outputs = mocks.append.mock.calls.filter(([p]) => p.event.type === 'tool_call_output').map(([p]) => p.event);
    expect(outputs).toHaveLength(2);
    expect(outputs[1].output.error.code).toBe('NOT_DISPATCHED');
  });

  it('records an MCP isError result as a failed tool output', async () => {
    mocks.execute.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'remote tool failed' }],
      isError: true,
      resultStatus: 'failed',
      errorDetails: { code: 'TOOL_FAILED', message: 'remote tool failed' },
    });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { tool(cb, 'a'); finish(cb); });

    await AgentLoopRunner.run(params);

    const output = mocks.append.mock.calls
      .map(([payload]) => payload.event)
      .find((event) => event.type === 'tool_call_output');
    expect(output.isError).toBe(true);
  });

  it('does not complete successfully when source-citation persistence fails', async () => {
    const message: ChatMessage = { id: 'run', conversation_id: 'conversation', role: 'assistant', content: 'Answer [[E1]].', status: 'sent', created_at: 1, updated_at: 1 };
    mocks.store.conversations = [{ id: 'conversation', title: 'Test', created_at: 1, updated_at: 1, messages: [message], model_id: 'model', is_favorite: false }];
    const citation = { id: 'E1', evidenceId: 'E1', n: 1, documentId: 'doc', documentName: 'source', sourceBlockIds: [], locator: {}, quote: 'source fact', score: 1 };
    mocks.evidence.mockReturnValue([citation]);
    mocks.cite.mockReturnValue({ displayAnswer: 'Answer [1].', citations: [citation] });
    mocks.stream.mockImplementation(async (_p, _m, _history, cb) => {
      await cb.onEvent?.({ type: 'content_token', content: 'Answer [[E1]].' }); finish(cb);
    });
    mocks.store.updateMessage.mockImplementation(async (_id: string, patch: Partial<ChatMessage>) => {
      if (patch.citations) throw new Error('citation disk failure');
    });
    await expect(AgentLoopRunner.run(params)).rejects.toThrow('citation disk failure');
    expect(mocks.status).toHaveBeenCalledWith('run', 'failed');
    expect(mocks.status).not.toHaveBeenCalledWith('run', 'completed');
  });

  it('propagates final status persistence failure and still releases the run', async () => {
    mocks.status.mockRejectedValueOnce(new Error('status write failed'));
    await expect(AgentLoopRunner.run(params)).rejects.toThrow('status write failed');
    await expect(AgentLoopRunner.run(params)).resolves.toBeUndefined();
  });

  it('does not expose tools while regenerating a prior answer', async () => {
    await AgentLoopRunner.run({ ...params, assistantMessageId: 'regenerate', regenerate: true });
    expect(mocks.stream.mock.calls[0][4]).toMatchObject({ toolChoice: 'none', __useNativeTools: false });
  });

  it('states the exact citation-marker contract for inherited evidence during regeneration', async () => {
    mocks.evidence.mockReturnValueOnce([{ id: 'E9', documentId: 'doc', documentName: 'source.docx', sourceBlockIds: [], locator: {}, quote: 'stored fact: 61 days', score: 1 }]);
    await AgentLoopRunner.run({ ...params, assistantMessageId: 'regen-evidence', regenerate: true, regenerationParentRunId: 'prior' });
    const history: Message[] = mocks.stream.mock.calls[0][2];
    expect(history.some((message) => message.role === 'user' && String(message.content).includes('stored fact: 61 days') &&
      String(message.content).includes('[[E9]]') && String(message.content).includes('Never renumber IDs'))).toBe(true);
    expect(mocks.stream.mock.calls[0][4]).toMatchObject({ toolChoice: 'none', __useNativeTools: false });
  });

  it('records regeneration lineage and carries prior tool results as facts', async () => {
    const { AgentRunEventStore } = await import('../AgentRunEventStore');
    mocks.loadEvents.mockImplementation(async (runId: string) => (runId === 'prior'
      ? [{ type: 'tool_call_output', callId: 'a', server: 'fs', tool: 'read_file',
          args: {}, output: { ok: true, text: 'file body' } },
        { type: 'tool_call_output', callId: 'b', server: 'fs', tool: 'write_file', isError: true,
          output: { ok: true, truncated: true, attachmentId: 'result_old', totalChars: 20000, preview: 'partial',
            message: 'The full tool result was saved. Use tool_result__read for more of it.' } }]
      : []));

    await AgentLoopRunner.run({ ...params, assistantMessageId: 'regen', regenerate: true,
      regenerationParentRunId: 'prior' });

    expect(vi.mocked(AgentRunEventStore.ensureRun)).toHaveBeenCalledWith(
      expect.objectContaining({ parentRunId: 'prior', runKind: 'regeneration' }));
    const history = mocks.stream.mock.calls[0][2] as Message[];
    // The notes are run notes tagged as user turns: a system message this late
    // in the conversation makes providers reject the whole request
    // ("message N has role 'system' after a non-system turn").
    const note = history.find((message) => message.role === 'user' && String(message.content).includes('file body'));
    expect(note).toBeDefined();
    expect(note?.content).toContain('"resultStatus":"failed"');
    expect(history.filter((message) => message.role === 'system').every((message) => history.indexOf(message) === 0))
      .toBe(true);
    // The facts are inserted before the user turn, so the model revises the
    // answer instead of continuing the previous one.
    const lastUserIndex = history.reduce((last, message, index) => (message.role === 'user' ? index : last), -1);
    expect(history.indexOf(note!)).toBeLessThan(lastUserIndex);
  });

  it('retains steering received during a final text response', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      await AgentLoopRunner.steer('run', 'write'); finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.stream.mock.calls[1][2].filter((m: Message) => m.role === 'user')).toHaveLength(2);
  });

  it('cancels a waiting stream without dispatching queued tools', async () => {
    let callbacks!: StreamCallbacks;
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => { callbacks = cb; tool(cb, 'a'); });
    const running = AgentLoopRunner.run(params);
    await vi.waitFor(() => expect(callbacks).toBeDefined());
    await expect(AgentLoopRunner.run({ ...params, assistantMessageId: 'other' })).rejects.toThrow('已有运行');
    AgentLoopRunner.cancel({ assistantMessageId: 'run' });
    await running;
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.status).toHaveBeenLastCalledWith('run', 'cancelled');
  });

  it('does not let a later request bypass a cancelled endpoint waiter', async () => {
    const callbacks: StreamCallbacks[] = [];
    mocks.stream.mockImplementation(async (_p, _m, _history, cb) => { callbacks.push(cb); });
    const first = AgentLoopRunner.run({ ...params, assistantMessageId: 'first', conversationId: 'one' });
    await vi.waitFor(() => expect(callbacks).toHaveLength(1));
    const second = AgentLoopRunner.run({ ...params, assistantMessageId: 'second', conversationId: 'two' });
    AgentLoopRunner.cancel({ assistantMessageId: 'second' });
    await second;
    const third = AgentLoopRunner.run({ ...params, assistantMessageId: 'third', conversationId: 'three' });
    await Promise.resolve();
    expect(callbacks).toHaveLength(1);
    finish(callbacks[0]);
    await first;
    await vi.waitFor(() => expect(callbacks).toHaveLength(2));
    finish(callbacks[1]);
    await third;
  });

  it('marks a run that produced no text and no tool calls as an explicit empty answer', async () => {
    // Default transport completes without content and without tool calls, which
    // is what a thinking-budget exhaustion looks like from the loop's side.
    mocks.store.updateMessage.mockResolvedValue(undefined);

    await AgentLoopRunner.run(params);

    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
    const recorded = mocks.append.mock.calls.map(([p]) => p.event);
    const reason = recorded.find((event) => event.type === 'context_change'
      && String(event.content).startsWith('agent_run_empty_output'));
    expect(reason).toBeDefined();
    expect(mocks.store.updateMessage).toHaveBeenCalledWith('run', {
      status: 'error',
      content: EMPTY_MODEL_OUTPUT_NOTICE,
    });
  });

  it('keeps a completed run that produced visible text free of the empty-answer notice', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: '答案' });
      finish(cb);
    });

    await AgentLoopRunner.run(params);

    expect(mocks.status).toHaveBeenLastCalledWith('run', 'completed');
    expect(mocks.store.updateMessage).toHaveBeenCalledWith('run', { status: 'sent' });
    const recorded = mocks.append.mock.calls.map(([p]) => p.event);
    expect(recorded.some((event) => String(event?.content || '').startsWith('agent_run_empty_output'))).toBe(false);
  });

  it('marks a run whose last step is empty as empty even when an earlier step answered', async () => {
    // The truncated shape seen in the field: a step with text plus a tool call,
    // then a final step with a truncated think and nothing else. The empty-output
    // guard is per step, so the earlier step's text must not save the run.
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: '中间答案' });
      tool(cb, 'a');
      finish(cb);
    });
    mocks.store.updateMessage.mockResolvedValue(undefined);

    await AgentLoopRunner.run(params);

    expect(mocks.status).toHaveBeenLastCalledWith('run', 'failed');
    expect(mocks.store.updateMessage).toHaveBeenCalledWith('run', {
      status: 'error',
      content: EMPTY_MODEL_OUTPUT_NOTICE,
    });
  });

  // #164: on a prompt-track run the model writes its call as text, because the
  // request carries no `tools`. The text must become a real tool call, and the
  // markup must never reach the answer that is shown and carried into round two.
  const TEXT_CALL = '<use_mcp_tool><server_name>mcp</server_name><tool_name>search</tool_name><arguments>{"q":"x"}</arguments></use_mcp_tool>';

  it('guards the collection boundary even if a handler bypasses event dispatch',async()=>{
    mocks.capability.mockReturnValue({track:'disabled',useNativeTools:false,renderMode:'text_wrapper'});
    mocks.stream.mockImplementationOnce(async (_p,_m,_history,cb)=>{cb.onStart(true);finish(cb);});
    await AgentLoopRunner.run(params);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it.each(['native','prompt','disabled','regenerate'])('does not run both representations on %s', async mode => {
    const track = mode === 'regenerate' ? 'native' : mode;
    mocks.capability.mockReturnValue({track, useNativeTools:track === 'native',renderMode:'tool_role'});
    mocks.stream.mockImplementationOnce(async (_p,_m,_history,cb) => {
      cb.onEvent({type:'content_token',content:'<tool_call>{"server":"fs","tool":"write","args":{"path":"id"}}</tool_call>'});
      tool(cb,'id');
      finish(cb);
    });
    await AgentLoopRunner.run({...params, regenerate:mode === 'regenerate'});
    expect(mocks.execute).toHaveBeenCalledTimes(mode === 'native' || mode === 'prompt' ? 1 : 0);
  });

  it.each(['length','content_filter','disconnect','malformed'])('does not dispatch or recover a %s text call', async mode => {
    mocks.capability.mockReturnValue({track:'prompt',useNativeTools:false,renderMode:'text_wrapper'});
    mocks.stream.mockImplementationOnce(async (_p,_m,_history,cb) => {
      cb.onEvent({type:'thinking_token',content:'reasoning'});
      cb.onEvent({type:'content_token',content:mode === 'malformed' ? '<tool_call>bad' : TEXT_CALL});
      if (mode === 'disconnect') return cb.onError(new Error('connection lost'));
      cb.onFinishReason(mode === 'malformed' ? 'stop' : mode);
      finish(cb);
    });
    await AgentLoopRunner.run(params);
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.execute).not.toHaveBeenCalled();
    if (mode === 'malformed') expect(mocks.status).toHaveBeenLastCalledWith('run','completed');
  });

  const photoHistory: Message[] = [
    {role:'user', content:'previous photo', images:['https://example.test/private.jpg']},
    {role:'assistant', content:'a keyboard'}, ...params.historyForLlm,
  ];

  it.each([true, false])(
    'sends native guide and script schemas and preserves both result IDs (search %s)',
    async (web) => {
      mocks.web = web;
      const { OpenAICompatibleProvider } = await import(
        '@/lib/llm/providers/OpenAICompatibleProvider'
      );
      const provider = new OpenAICompatibleProvider(
        'https://example.test/v1',
        undefined,
        'fixture',
      );
      vi.spyOn(provider as any, 'getApiKey').mockResolvedValue('fixture');
      const response = (delta: unknown, finish: string) =>
        new Response(
          [
            JSON.stringify({ choices: [{ delta }] }),
            JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] }),
            '[DONE]',
          ]
            .map((v) => 'data: ' + v + '\n\n')
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      const call = (id: string, name: string, args: unknown) =>
        response(
          {
            tool_calls: [
              {
                index: 0,
                id,
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          'tool_calls',
        );
      mocks.fetch
        .mockResolvedValueOnce(
          call('guide_id', 'skill__guide', { id: 'android-scripting' }),
        )
        .mockResolvedValueOnce(
          call('script_id', 'script__run', { source: '[0,1,1,2,3]' }),
        )
        .mockResolvedValueOnce(response({ content: '0,1,1,2,3' }, 'stop'));
      mocks.stream.mockImplementation((_p, m, history, cb, opts) =>
        provider.chatStream(m, history, cb, opts),
      );
      mocks.execute
        .mockResolvedValueOnce({ ok: true, content: 'Use JavaScript.' })
        .mockResolvedValueOnce({ ok: true, content: '0,1,1,2,3' });
      await AgentLoopRunner.run({
        ...params,
        originalUserContent: 'Fibonacci',
      });
      expect(mocks.capability).toHaveBeenCalledOnce();
      expect(mocks.fetch).toHaveBeenCalledTimes(3);
      const bodies = mocks.fetch.mock.calls.map(([, options]) => options.body);
      for (const body of bodies) {
        expect(body.tool_choice).toBe('auto');
        expect(body.tools.map((tool: any) => tool.function.name)).toEqual(
          expect.arrayContaining(['skill__guide', 'script__run']),
        );
        expect(
          body.tools.some((tool: any) => tool.function.name === 'web__search'),
        ).toBe(web);
        expect(JSON.stringify(body.messages)).not.toContain('<use_mcp_tool>');
      }
      expect(
        bodies[2].messages
          .filter((m: Message) => m.role === 'tool')
          .map((m: Message) => m.tool_call_id),
      ).toEqual(['guide_id', 'script_id']);
      expect(mocks.execute).toHaveBeenCalledTimes(2);
    },
  );

  it.each([true,false])('delivers the captured clock SSE once (web search in catalog: %s)', async web => {
    mocks.web = web;
    const debug = vi.spyOn(console,'debug').mockImplementation(() => {});
    const { OpenAICompatibleProvider } = await import('@/lib/llm/providers/OpenAICompatibleProvider');
    const provider = new OpenAICompatibleProvider('https://example.test/v1', undefined, 'fixture');
    vi.spyOn(provider as any, 'getApiKey').mockResolvedValue('fixture');
    mocks.fetch.mockResolvedValue(new Response(clockFrames().map(frame => 'data: '+frame+'\n\n').join(''), {
      headers: {'content-type':'text/event-stream'},
    }));
    mocks.capability.mockReturnValue({ track:'prompt', useNativeTools:false, renderMode:'text_wrapper' });
    mocks.stream.mockImplementationOnce((_p,m,history,cb) => provider.chatStream(m,history,cb))
      .mockImplementationOnce(async (_p,_m,_history,cb) => {
        cb.onEvent({type:'content_token',content:'It is 10:15.'}); finish(cb);
      });
    mocks.execute.mockResolvedValue({ok:true, content:'10:15'});
    await AgentLoopRunner.run({...params, historyForLlm:photoHistory});
    const counters = debug.mock.calls.filter(([label]) => label === '[AgentLoopRunner] step output').map(([,data]) => data);
    debug.mockRestore();
    expect(counters).toMatchObject([
      {providerChars:103,contentChars:103,thinkingChars:47,answerChars:0,parsedCalls:1,unreadableCalls:0,dispatchedCalls:1,recovery:false},
      {parsedCalls:0,recovery:false},
    ]);
    expect(JSON.stringify(counters)).not.toContain('clock.now');
    expect(mocks.append.mock.calls.filter(([p]) => p.event.type === 'tool_call_requested')).toHaveLength(1);
    expect(mocks.append.mock.calls.filter(([p]) => p.event.type === 'tool_call_output')).toHaveLength(1);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({server:'script',tool:'run',args:{source:'clock.now()'}});
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocks.stream.mock.calls[1][2])).toContain('10:15');
    expect(mocks.status).toHaveBeenLastCalledWith('run','completed');
  });

  it('never replays the latest photo supplement even after the request is compacted', async () => {
    mocks.stream.mockImplementationOnce(async (_p,_m,_history,cb) => {
      await AgentLoopRunner.steer('run', {text:'look',images:['new-photo']});
      requestCompact('conversation');
      finish(cb);
    }).mockImplementationOnce(thinkOnly);
    await AgentLoopRunner.run({...params, historyForLlm:photoHistory});
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(mocks.stream.mock.calls[1][4].toolChoice).not.toBe('none');
  });

  it('does not recover a continuation with pending photo input', async () => {
    mocks.loadEvents.mockResolvedValue([{type:'user_message',content:'first'},
      {type:'queued_user_input',inputId:'new',content:'look',images:['new-photo']}]);
    mocks.stream.mockImplementationOnce(thinkOnly);
    await AgentLoopRunner.run({...params, continuationRunId:'previous',continuationPrompt:'continue'});
    expect(mocks.stream).toHaveBeenCalledOnce();
  });

  it('omits historical photos on the text-only closing pass without changing history', async () => {
    const { OpenAICompatibleProvider } = await import('@/lib/llm/providers/OpenAICompatibleProvider');
    const provider = new OpenAICompatibleProvider('https://example.test/v1', undefined, 'fixture');
    vi.spyOn(provider as any, 'getApiKey').mockResolvedValue('fixture');
    for (const delta of [{reasoning_content:'thinking'}, {content:'I cannot check.'}]) {
      const data = JSON.stringify({choices:[{delta,finish_reason:'stop'}]});
      mocks.fetch.mockResolvedValueOnce(new Response('data: '+data+'\n\ndata: [DONE]\n\n', {headers:{'content-type':'text/event-stream'}}));
    }
    mocks.stream.mockImplementation((_p,m,history,cb,options) => provider.chatStream(m,history,cb,options));
    await AgentLoopRunner.run({...params,historyForLlm:photoHistory});
    expect(mocks.stream).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocks.stream.mock.calls[0][2])).toContain('private.jpg');
    const wire = JSON.stringify(mocks.fetch.mock.calls[1][1].body);
    expect(wire).toContain('images are not available');
    expect(wire).not.toMatch(/private\.jpg|image_url|data:image|clock.now|"tools"/);
    expect(mocks.status).toHaveBeenLastCalledWith('run','completed');
    expect(mocks.stream.mock.calls[1][4].toolChoice).toBe('none');
    expect(photoHistory[0].images).toHaveLength(1);
  });

  it('runs a text call on the prompt track and keeps its markup out of the answer', async () => {
    mocks.capability.mockReturnValueOnce({ track: 'prompt', useNativeTools: false, renderMode: 'text_wrapper' });
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: '我先查一下。\n' });
      cb.onEvent({ type: 'content_token', content: TEXT_CALL });
      finish(cb);
    });

    await AgentLoopRunner.run(params);

    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute.mock.calls[0][0]).toMatchObject({ server: 'mcp', tool: 'search', args: { q: 'x' } });
    const secondRound = mocks.stream.mock.calls[1][2] as Message[];
    expect(JSON.stringify(secondRound)).not.toContain('use_mcp_tool');
    expect(JSON.stringify(secondRound)).toContain('我先查一下。');
  });

  it('does not run a text call on the native track', async () => {
    mocks.stream.mockImplementationOnce(async (_p, _m, _history, cb) => {
      cb.onEvent({ type: 'content_token', content: TEXT_CALL });
      finish(cb);
    });

    await AgentLoopRunner.run(params);

    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
