import { normalizeToolCallServerAndTool } from '@/lib/mcp/normalizeToolCallName';
import { BaseProvider, CheckResult, LlmMessage, StreamCallbacks } from './BaseProvider';
import { getStaticModels } from '../../provider/staticModels';
import { SSEClient } from '@/lib/sse-client';
import { ThinkingStrategyFactory, type ThinkingModeStrategy } from './thinking';
import type { StreamEvent } from '@/lib/llm/types/stream-events';
import { createStreamEvent } from '../types/stream-events';
import { toOpenAIMessage } from './messageMapping';
import { getGatewayExtraHeaders } from '@/lib/provider/attribution';
import { parsePromptCacheUsage, recordPromptCacheUsage } from '@/lib/llm/promptCacheMetrics';
import { readContextWindow } from '@/lib/llm/modelWindow';
import { dumpLlmRequest, isLlmDebugEnabled, reportTurnBoundary } from '../debugLog';
import { toWireOptions } from '../wireOptions';
import { IncompleteResponseError } from './incompleteResponse';
import { StreamTruncatedError } from './streamTruncated';
import {
  DEFAULT_PROVIDER_CONFIG,
  mapProviderFields,
} from '../provider-field-support';
import { 
  type ToolDefinition, 
  toOpenAITools, 
  toOpenAIToolChoice 
} from '../types/tool-schema';

/**
 * One terminal signal per request.
 *
 * A single request can report more than one terminal event: a server error
 * followed by the transport closing, or a completion marker followed by EOF.
 * Only the first one reaches the caller.  Without that rule the later, vaguer
 * transport message overwrites the provider's real explanation and the user is
 * told to check their configuration for a request the server already rejected
 * with a specific reason.
 */
// An omitted role continues the assistant stream. An explicit different role
// must not turn a tool result or echoed user input into the next action.
function assistantFrame(json: any, terminal: ReturnType<typeof createStreamTerminal>): boolean {
  const choice = json?.choices?.[0];
  const role = choice?.delta?.role ?? choice?.message?.role;
  if (role == null || role === 'assistant') return true;
  terminal.fail(new Error('Unexpected response role in assistant stream'));
  return false;
}

function createStreamTerminal(cb: StreamCallbacks) {
  let settled = false;
  return {
    get settled(): boolean {
      return settled;
    },
    complete(): boolean {
      if (settled) return false;
      settled = true;
      cb.onComplete?.();
      return true;
    },
    fail(error: Error): boolean {
      if (settled) return false;
      settled = true;
      cb.onError?.(error);
      return true;
    },
  };
}

type ProviderHttpError = Error & { code?: string; status?: number };

function createProviderHttpError(status: number, statusText: string, detail: string): ProviderHttpError {
  const suffix = detail ? `: ${detail}` : '';
  const error = new Error(`HTTP ${status} ${statusText}`.trim() + suffix) as ProviderHttpError;
  error.code = 'PROVIDER_HTTP_ERROR';
  error.status = status;
  return error;
}

/**
 * OpenAI 兼容 Provider（宽松解析版）
 * - 专供各类 OpenAI 兼容聚合/代理服务
 * - 兼容两种事件负载："data: {json}" 与 直接 "{json}"，并识别 "[DONE]"
 * - ✅ 支持结构化事件输出（onEvent优先）
 */
export class OpenAICompatibleProvider extends BaseProvider {
  readonly toolAdapter = 'openai-compatible' as const;
  private sseClient: SSEClient;
  private aborted: boolean = false;
  private currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private thinkingStrategy: ThinkingModeStrategy;
  /** Avoids repeating the turn-boundary warning for one stream. */
  private turnBoundaryReported: boolean = false;

  constructor(baseUrl: string, apiKey?: string, displayName: string = 'OpenAI-Compatible') {
    super(displayName, baseUrl, apiKey);
    this.sseClient = new SSEClient('OpenAICompatibleProvider');
    // 使用标准thinking策略（兼容<think>标签，新架构）
    this.thinkingStrategy = ThinkingStrategyFactory.createStandardStrategy();
  }

  private buildHeaders(apiKey?: string | null, extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = {
      ...extra,
      ...getGatewayExtraHeaders(this.name, this.baseUrl),
    };
    if (apiKey) h.Authorization = `Bearer ${apiKey}`;
    return h;
  }

  async fetchModels(): Promise<Array<{ name: string; label?: string; aliases?: string[]; contextWindow?: number }> | null> {
    // 通用兜底：按 OpenAI 兼容协议拉取 /models。
    // 只有真的拿到模型数组，空列表才表示“服务端确认没有模型”；请求失败是“未知”。
    let respondedWithList = false;
    try {
      const apiKey = await this.getApiKey();
      const base = (this as any).baseUrl?.replace(/\/$/, '') || '';
      if (!base) throw new Error('no base url');
      const url = `${base}/models`;
      const { tauriFetch } = await import('@/lib/request');
      const resp: any = await tauriFetch(url, { method: 'GET', headers: this.buildHeaders(apiKey), fallbackToBrowserOnError: true, verboseDebug: true, debugTag: 'ModelList' });
      const items: any[] | null = Array.isArray(resp?.data) ? resp.data : (Array.isArray(resp) ? resp : null);
      if (items) respondedWithList = true;
      if (items && items.length) {
        return items.map((it: any) => {
          const id = it?.id || it?.name;
          const label = it?.label || it?.id || it?.name;
          return {
            name: String(id),
            label: String(label),
            aliases: [String(id)],
            contextWindow: readContextWindow(it),
          };
        });
      }
    } catch (e) {
      // 静态兜底，避免界面空白
      console.warn('[OpenAICompatibleProvider] fetchModels fallback to static list', e);
    }
    const key = this.name || 'OpenAI-Compatible';
    const list = getStaticModels(key);
    if (list?.length) {
      return list.map((m) => ({ name: m.id, label: m.label, aliases: [m.id] }));
    }
    // 没有静态兜底可给时，失败必须返回 null：空数组会被 ProviderModelService 当成
    // “权威空列表”，把用户手动添加的模型当成已删除并从仓库里清掉。
    return respondedWithList ? [] : null;
  }

  async checkConnection(): Promise<CheckResult> {
    const apiKey = await this.getApiKey();
    const { probeOpenAICompatibleBase } = await import('./healthcheck');
    return probeOpenAICompatibleBase(this.baseUrl, {
      apiKey,
      debugTag: 'OpenAICompat-HealthCheck',
    });
  }

  async chatStream(
    model: string,
    messages: LlmMessage[],
    cb: StreamCallbacks,
    opts: Record<string, any> = {}
  ): Promise<void> {
    const apiKey = await this.getApiKey(model);
    // 允许“无需密钥”的 Provider（例如 LM Studio）跳过密钥校验
    const requiresKey: boolean = (typeof (this as any).requiresKey === 'boolean') ? !!(this as any).requiresKey : true;
    if (requiresKey && !apiKey) {
      const err = new Error('NO_KEY');
      (err as any).code = 'NO_KEY';
      (err as any).userMessage = '未配置 API 密钥，请前往设置为该 Provider 或模型配置密钥';
      cb.onError?.(err);
      return;
    }

    const url = `${this.baseUrl.replace(/\/$/, '')}/chat/completions`;
    // 过滤扩展字段（例如 mcpServers/extensions），只保留通用参数
    const { 
      extensions: _extensions, 
      mcpServers: _mcpServers,
      // 这些字段仅用于应用内部追踪/调试，不应发送到 OpenAI-compatible 后端（LM Studio 会记录并可能触发兼容问题）
      conversationId: _conversationId,
      messageId: _messageId,
      __useNativeTools: _useNativeTools,
      tools: toolDefs,
      toolChoice,
      parallelToolCalls,
      ...restOpts 
    } = (opts as any) || {};
    // #151: the bag also carries the scheduler lease, the request id and `streaming`.
    // Only wire fields may continue; the mapping below reads the original `opts`.
    // A compatible endpoint with no row of its own speaks the documented default (the
    // OpenAI row). The row fills only its declared wire keys; native fields keep precedence.
    const mapped: any = mapProviderFields(
      DEFAULT_PROVIDER_CONFIG,
      opts,
      toWireOptions(restOpts),
    );
    // A native `thinking` object is not an OpenAI-compatible chat field.
    delete mapped.thinking;
    // No default `stop` list. It used to carry the chat-template boundary tokens, on top
    // of the client-side cut that fixed the invented-turn bug; a sampling parameter the
    // user never set is not this app's to invent, and it shows up in every request they
    // inspect. The boundary is still cut as the stream arrives
    // (`providers/thinking/turnBoundary.ts`), which is what makes the continuation
    // impossible to display.

    const body: Record<string, unknown> = {
      model,
      messages: messages
        // 兼容：过滤“空 assistant 消息”（既无内容也无 tool_calls），避免污染上下文或触发后端校验问题
        .filter((m) => {
          if (m.role !== 'assistant') return true;
          const anyMsg: any = m as any;
          const hasToolCalls = Array.isArray(anyMsg.tool_calls) && anyMsg.tool_calls.length > 0;
          const hasContent = !!String(m.content || '').trim();
          return hasContent || hasToolCalls;
        })
        .map(toOpenAIMessage),
      stream: true,
      ...mapped,
    };

    
    // 添加原生工具调用支持（如果提供了工具定义）
    if (toolDefs && Array.isArray(toolDefs) && toolDefs.length > 0) {
      body.tools = toOpenAITools(toolDefs as ToolDefinition[]);
      
      if (toolChoice) {
        body.tool_choice = toOpenAIToolChoice(toolChoice);
      }
      
      if (parallelToolCalls !== undefined) {
        body.parallel_tool_calls = parallelToolCalls;
      }
    }

    cb.onToolWire?.(Array.isArray(body.tools) ? body.tools.length : 0, body.tool_choice);
    // DevTools / opt-in debug log：打印完整请求体
    if (process.env.NODE_ENV === 'development' || isLlmDebugEnabled()) {
      dumpLlmRequest({ provider: this.name, model, url, body });
    }


    // 防止重复触发终态回调：同一条 SSE 流可能同时命中 [DONE]、finish_reason、
    // reader.done 等多条完成分支，也可能在服务端报错后再收到一次传输关闭。
    const terminal = createStreamTerminal(cb);

    try {
      this.aborted = false;
      this.turnBoundaryReported = false;
      // 重置策略状态
      this.thinkingStrategy.reset();
      
      // 优先：Tauri HTTP（跨域/证书更稳健）
      let resp: any = null;
      try {
        const { tauriFetch } = await import('@/lib/request');
        resp = await tauriFetch(url, {
          method: 'POST',
          rawResponse: true,
          browserHeaders: true,
          headers: this.buildHeaders(apiKey, {
            'Content-Type': 'application/json',
            'Accept': 'application/x-ndjson, application/json, text/event-stream',
          }),
          body,
          debugTag: 'OpenAICompatStream',
        });
      } catch {
        resp = null;
      }

      if (!resp && cb.onProbeCall) {
        terminal.fail(new Error('Probe transport failed'));
        return;
      }
      // 次选：浏览器 fetch
      if (!resp) {
        try {
          resp = await fetch(url, {
            method: 'POST',
            headers: this.buildHeaders(apiKey, {
              'Content-Type': 'application/json',
              'Accept': 'application/x-ndjson, application/json, text/event-stream',
            }),
            body: JSON.stringify(body),
          });
        } catch {
          resp = null;
        }
      }

      // 只有“根本没有响应”才是传输失败。HTTP 错误响应本身带着服务端的解释，
      // 再换一条传输重发同一请求会真的发出第二次请求，并把这份解释盖掉。
      if (!resp) {
        await this.startSSEFallback(url, apiKey || null, body, cb, model);
        return;
      }
      if (!resp.ok) {
        const detail = await this.readErrorBody(resp);
        terminal.fail(createProviderHttpError(resp.status, resp.statusText, detail));
        return;
      }

      const contentType = (resp.headers.get?.('Content-Type') || '').toLowerCase();

      
      if (contentType.includes('text/event-stream')) {
        // 🔧 修复：直接使用当前响应的 body 流，而不是重新发起请求
        // 之前的实现会调用 startSSEFallback 再次发送请求，导致服务端收到两个相同请求
        await this.processSSEResponse(resp, cb, model);
        return;
      }

      // NDJSON/JSON 流解析
      cb.onStart?.();
      const reader = resp.body?.getReader();
      if (!reader) throw new Error('ReadableStream reader not available');
      this.currentReader = reader;
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      // —— 诊断：统计信息（便于判断是否"模型无输出"还是"解析丢失"）——
      let rawLineCount = 0;
      let parsedOkCount = 0;
      let contentEmittedChars = 0;

      
      // 工具调用增量状态
      const toolCallState: Map<number, {
        id: string;
        name: string;
        arguments: string;
      }> = new Map();
      let reasoningContent = '';
      // True once any content/reasoning was delivered: tells "the connection
      // dropped mid-answer" apart from "the endpoint closed an empty stream",
      // which stays a completion (the runner owns empty-answer semantics).
      let modelOutputReceived = false;
      
      const processDelta = (json: any) => {
        if (!json || terminal.settled) return;
        const finishReason = json?.choices?.[0]?.finish_reason;
        if (finishReason && finishReason !== 'null') cb.onFinishReason?.(finishReason);
        if (finishReason === 'length' || finishReason === 'content_filter') {
          toolCallState.clear();
          terminal.fail(new IncompleteResponseError(finishReason));
          return;
        }
        // 1) 先提取内容（包含最终 message.content），避免因 finish_reason 过早 return 丢失末帧内容
        const delta = json?.choices?.[0]?.delta ?? {};
        if (!assistantFrame(json, terminal)) return;
        if (json?.usage) {
          recordPromptCacheUsage(parsePromptCacheUsage(json.usage, 'openai-compatible', json?.model));
          cb.onUsage?.(json.usage);
        }

        
        // 处理工具调用增量
        if (delta?.tool_calls) {
          if (delta.tool_calls.length) cb.onNativeDelta?.();
          for (const tc of delta.tool_calls) {
            const index = tc.index ?? 0;
            
            if (!toolCallState.has(index)) {
              toolCallState.set(index, {
                id: tc.id || '',
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || '',
              });
            } else {
              const state = toolCallState.get(index)!;
              if (tc.id) state.id = tc.id;
              if (tc.function?.name) state.name += tc.function.name;
              if (tc.function?.arguments) state.arguments += tc.function.arguments;
            }
          }
          // 不返回，继续处理可能的内容
        }
        
        const reasoningPiece = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;
        if (reasoningPiece) reasoningContent += reasoningPiece;

        const token = this.toThinkingToken(delta, json, cb);
        if (token) {
          modelOutputReceived = true;
          const result = this.thinkingStrategy.processToken(token);
          this.handleTurnBoundary(result, model);
          parsedOkCount++;
          contentEmittedChars += (token.content || '').length + (token.reasoning_content || '').length;

          
          this.dispatchEvents(result.events || [], cb);
        }
        // 2) 再处理结束信号
        const isDone = json === '[DONE]' || json?.done === true || !!json?.choices?.[0]?.finish_reason;
        if (isDone) {
          // 完成前，发送所有累积的工具调用
          this.emitPendingToolCalls(toolCallState, cb, reasoningContent);

          
          const result = this.thinkingStrategy.processToken({ done: true });
          this.dispatchEvents(result.events || [], cb, true);
          terminal.complete();
          // —— 诊断输出：NDJSON 模式统计 —— 
          try {
            console.debug('[OpenAICompatibleProvider] NDJSON complete', {
              rawLineCount,
              parsedOkCount,
              contentEmittedChars,

              toolCallsEmitted: toolCallState.size,
            });
          } catch { /* noop */ }
          return;
        }
      };

      while (true) {
        if (this.aborted) {
          try { await reader.cancel(); } catch { /* noop */ }
          this.currentReader = null;
          return;
        }
        const { value, done } = await reader.read();
        if (done) {
          const last = buffer.trim();
          if (last) {
            const payload = last.startsWith('data:') ? last.slice(5).trim() : last;
            try { processDelta(JSON.parse(payload)); } catch (err) {
              if (err instanceof SyntaxError) { /* a malformed trailing line is not a stream failure */ }
              else throw err;
            }
          }
          // A transport close without a completion marker is a dropped
          // connection, not an answer: fail so the runner can retry the step
          // instead of committing a partial draft. Client-side stops
          // (cancel, turn-boundary cut) are deliberate and settle normally.
          if (!terminal.settled && !this.aborted && !this.turnBoundaryReported) {
            if (toolCallState.size > 0) throw new StreamTruncatedError('tool response');
            if (modelOutputReceived) throw new StreamTruncatedError('response content');
          }
          const result = this.thinkingStrategy.processToken({ done: true });
          this.dispatchEvents(result.events || [], cb, true);
          terminal.complete();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line || line === '[DONE]') {
            if (line === '[DONE]' && !terminal.settled) {
              this.emitPendingToolCalls(toolCallState, cb, reasoningContent);
              const result = this.thinkingStrategy.processToken({ done: true });
              if (!cb.onEvent) {
                throw new Error('Native-only Agent mode requires StreamCallbacks.onEvent');
              }
              if (result.events && result.events.length > 0) {
                result.events.forEach(event => cb.onEvent!(event));
              }
              terminal.complete();
            } 
            continue; 
          }
          rawLineCount++;
          const payload = line.startsWith('data:') ? line.slice(5).trim() : line;

          try { processDelta(JSON.parse(payload)); } catch (err) {
            // Only a malformed line is skipped. An error raised inside delta
            // processing is a real stream failure and must reach the caller,
            // not be swallowed into a silent completion.
            if (err instanceof SyntaxError) continue;
            throw err;
          }
        }
      }
    } catch (error: any) {
      console.error('[OpenAICompatibleProvider] stream error:', error);
      // A stream that already reported its answer must not be turned into an
      // error by a late transport hiccup.
      terminal.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Map one OpenAI-shaped delta onto the thinking strategy's input.
   *
   * A `reasoning_content` delta is reasoning on its own channel; it must stay
   * on that channel.  Wrapping each delta in `<think>...</think>` produced one
   * closed think block per token, so the same text came out once as thinking
   * and once as body, and the tags leaked into the visible answer.
   */
  /**
   * The model wrote past its own end-of-turn token. The strategy guard already
   * dropped the continuation; stop the upstream generation instead of letting
   * it burn tokens on turns nobody asked for, and record what happened.
   */
  private handleTurnBoundary(result: { turnEnded?: boolean; turnEndDroppedChars?: number } | undefined, model?: string): void {
    if (!result?.turnEnded || this.turnBoundaryReported) return;
    this.turnBoundaryReported = true;
    reportTurnBoundary({
      provider: this.name,
      model: model || '',
      droppedChars: result.turnEndDroppedChars || 0,
    });
    try {
      void this.currentReader?.cancel();
    } catch {
      /* the stream may already be closed */
    }
  }

  private toThinkingToken(delta: any, json: any, cb: StreamCallbacks) {
    const reasoningPiece = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : undefined;
    const contentPiece: string | undefined =
      (typeof delta?.content === 'string' ? delta.content : undefined) ||
      (typeof json?.choices?.[0]?.message?.content === 'string' ? json.choices[0].message.content : undefined);
    cb.onProviderContent?.(contentPiece?.length ?? 0);
    if (!reasoningPiece && !contentPiece) return null;
    return { reasoning_content: reasoningPiece, content: contentPiece };
  }

  /**
   * Dispatch structured provider events.  Text/JSON embedded in model output
   * is deliberately never interpreted as an executable tool call.
   */
  private dispatchEvents(rawEvents: StreamEvent[] | undefined, cb: StreamCallbacks, _isDone: boolean = false) {
    if (!rawEvents || rawEvents.length === 0) return;
    const events = rawEvents;

    if (!cb.onEvent) {
      throw new Error('Native-only Agent mode requires StreamCallbacks.onEvent');
    }

      for (const ev of events) cb.onEvent(ev);
  }

  /**
   * Read the provider's own explanation for an HTTP failure.
   *
   * Providers put the actionable reason in the body ("message 5 has role
   * 'system' after a non-system turn", "context length exceeded", ...).  That
   * text is what the user needs; the status line alone is not diagnosable.
   */
  private async readErrorBody(resp: Response): Promise<string> {
    const MAX = 2000;
    try {
      const text = await (typeof resp.clone === 'function' ? resp.clone() : resp).text();
      const compact = String(text || '').replace(/\s+/g, ' ').trim();
      return compact.length > MAX ? `${compact.slice(0, MAX)}…` : compact;
    } catch {
      return '';
    }
  }

  /**
   * 处理已有的 SSE 响应流（避免重新发起请求）
   * 直接读取 Response.body 作为 SSE 流
   */
  private async processSSEResponse(resp: Response, cb: StreamCallbacks, model?: string): Promise<void> {
    // 重置策略状态
    this.thinkingStrategy.reset();
    
    cb.onStart?.();

    // SSE 工具调用增量状态（LM Studio/OpenAI compat streaming：delta.tool_calls 分块发送，需要累积）
    const toolCallState: Map<number, { id: string; name: string; arguments: string }> = new Map();
    let reasoningContent = '';
    // True once any content/reasoning was delivered (see the NDJSON path).
    let modelOutputReceived = false;
    const terminal = createStreamTerminal(cb);
    
    const reader = resp.body?.getReader();
    if (!reader) {
      throw new Error('SSE response body reader not available');
    }
    
    this.currentReader = reader;
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    
    const processLine = (line: string) => {
      if (terminal.settled) return;
      const trimmedLine = line.trim();
      if (!trimmedLine) return;
      
      // 处理 SSE 的 data 行
      let payload = trimmedLine;
      if (trimmedLine.startsWith('data:')) {
        payload = trimmedLine.substring(5).trim();
      }
      
      if (!payload) return;
      
      if (payload === '[DONE]') {
        // 完成前，发送所有累积的工具调用
        this.emitPendingToolCalls(toolCallState, cb, reasoningContent);
        const result = this.thinkingStrategy.processToken({ done: true });
        this.dispatchEvents(result.events || [], cb, true);
        terminal.complete();
        return;
      }
      
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta ?? {};
        if (!assistantFrame(json, terminal)) return;
        if (json?.usage) {
          recordPromptCacheUsage(parsePromptCacheUsage(json.usage, 'openai-compatible', json?.model));
          cb.onUsage?.(json.usage);
        }
        const finishReason = json?.choices?.[0]?.finish_reason;
        if (finishReason && finishReason !== 'null') cb.onFinishReason?.(finishReason);
        if (finishReason === 'length' || finishReason === 'content_filter') {
          toolCallState.clear();
          terminal.fail(new IncompleteResponseError(finishReason));
          return;
        }

        
        // SSE：累积 tool_calls（LM Studio 文档 Streaming）
        if (delta?.tool_calls) {
          if (delta.tool_calls.length) cb.onNativeDelta?.();
          for (const tc of delta.tool_calls) {
            const index = tc.index ?? 0;
            if (!toolCallState.has(index)) {
              toolCallState.set(index, {
                id: tc.id || '',
                name: tc.function?.name || '',
                arguments: tc.function?.arguments || '',
              });
            } else {
              const state = toolCallState.get(index)!;
              if (tc.id) state.id = tc.id;
              if (tc.function?.name) state.name += tc.function.name;
              if (tc.function?.arguments) state.arguments += tc.function.arguments;
            }
          }
        }
        
        const reasoningPiece = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;
        if (reasoningPiece) reasoningContent += reasoningPiece;

        const token = this.toThinkingToken(delta, json, cb);
        if (token) {
          modelOutputReceived = true;
          const result = this.thinkingStrategy.processToken(token);
          this.handleTurnBoundary(result, model);
          this.dispatchEvents(result.events || [], cb);
        }
        // 检查 finish_reason：完成前同样冲刷工具调用
        if (finishReason && finishReason !== 'null') {
          this.emitPendingToolCalls(toolCallState, cb, reasoningContent);
          const result = this.thinkingStrategy.processToken({ done: true });
          this.dispatchEvents(result.events || [], cb, true);
          terminal.complete();
        }
      } catch (err) {
        // A malformed line is skipped, as before. Anything raised while
        // processing a parsed frame is a real failure and must reach the
        // caller instead of turning a broken stream into a silent success.
        if (err instanceof SyntaxError) return;
        throw err;
      }
    };
    
    try {
      while (!this.aborted) {
        const { done, value } = await reader.read();
        
        if (done) {
          // 处理缓冲区中剩余的内容
          if (buffer.trim()) {
            processLine(buffer);
          }
          // Same rule as the NDJSON path: a transport close without a
          // completion marker is a dropped connection, not an answer.
          if (!terminal.settled && !this.aborted && !this.turnBoundaryReported) {
            if (toolCallState.size > 0) throw new StreamTruncatedError('tool response');
            if (modelOutputReceived) throw new StreamTruncatedError('response content');
          }
          const result = this.thinkingStrategy.processToken({ done: true });
          this.dispatchEvents(result.events || [], cb, true);
          terminal.complete();
          break;
        }
        
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        
        for (const line of lines) {
          processLine(line);
        }
      }
    } catch (error: any) {
      if (this.aborted) {
        terminal.complete();
      } else {
        terminal.fail(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      this.currentReader = null;
    }
  }

  private async startSSEFallback(
    url: string,
    apiKey: string | null,
    body: unknown,
    cb: StreamCallbacks,
    model?: string
  ) {
    // 重置策略状态
    this.thinkingStrategy.reset();
    this.turnBoundaryReported = false;

    const terminal = createStreamTerminal(cb);
    try {
      // SSE fallback 工具调用增量状态（与 processSSEResponse 保持一致）
      const toolCallState: Map<number, { id: string; name: string; arguments: string }> = new Map();
      let reasoningContent = '';
      
      await this.sseClient.startConnection(
        {
          url,
          method: 'POST',
          headers: this.buildHeaders(apiKey, {
            'Accept-Encoding': 'identity',
            'Content-Type': 'application/json',
          }),
          body,
          debugTag: 'OpenAICompatibleProvider',
        },
        {
          onStart: cb.onStart,
          onError: (error: Error) => { terminal.fail(error); },
          onData: (rawData: string) => {
            // —— 诊断：统计 —— 
            // 注意：SSE 由后端拆“行”，这里统计的是每个 data 行
            if (terminal.settled) return;
            const payload = rawData.startsWith('data:') ? rawData.substring(5).trim() : rawData.trim();
            if (!payload) return;
            if (payload === '[DONE]') {
              this.emitPendingToolCalls(toolCallState, cb, reasoningContent);
              const result = this.thinkingStrategy.processToken({ done: true });
              this.dispatchEvents(result.events || [], cb, true);
              terminal.complete();
              this.sseClient.stopConnection();
              return;
            }
            try {
              const json = JSON.parse(payload);
              const delta = json?.choices?.[0]?.delta ?? {};
              if (!assistantFrame(json, terminal)) return;
              const finishReason = json?.choices?.[0]?.finish_reason;
              if (finishReason && finishReason !== 'null') cb.onFinishReason?.(finishReason);
              if (finishReason === 'length' || finishReason === 'content_filter') {
                toolCallState.clear();
                terminal.fail(new IncompleteResponseError(finishReason));
                this.sseClient.stopConnection();
                return;
              }

              // SSE fallback：累积 tool_calls
              if (delta?.tool_calls) {
                if (delta.tool_calls.length) cb.onNativeDelta?.();
                for (const tc of delta.tool_calls) {
                  const index = tc.index ?? 0;
                  if (!toolCallState.has(index)) {
                    toolCallState.set(index, {
                      id: tc.id || '',
                      name: tc.function?.name || '',
                      arguments: tc.function?.arguments || '',
                    });
                  } else {
                    const state = toolCallState.get(index)!;
                    if (tc.id) state.id = tc.id;
                    if (tc.function?.name) state.name += tc.function.name;
                    if (tc.function?.arguments) state.arguments += tc.function.arguments;
                  }
                }
              }
              
              const reasoningPiece = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;
              if (reasoningPiece) reasoningContent += reasoningPiece;

              const token = this.toThinkingToken(delta, json, cb);
              if (token) {
                const result = this.thinkingStrategy.processToken(token);
                this.handleTurnBoundary(result, model);
                this.dispatchEvents(result.events || [], cb);
              }
              
              if (finishReason && finishReason !== 'null') {
                this.emitPendingToolCalls(toolCallState, cb, reasoningContent);
                const result = this.thinkingStrategy.processToken({ done: true });
                this.dispatchEvents(result.events || [], cb, true);
                terminal.complete();
                this.sseClient.stopConnection();
              }
            } catch (err) {
              // A malformed line is skipped, as before; a real processing
              // failure must settle the stream, not be logged and forgotten.
              if (err instanceof SyntaxError) {
                console.warn('[OpenAICompatibleProvider] JSON parse error', err);
                return;
              }
              terminal.fail(err instanceof Error ? err : new Error(String(err)));
            }
          },
          onClose: () => {
            try { console.debug('[OpenAICompatibleProvider] SSE closed'); } catch { /* noop */ }
            // Only meaningful when nothing else settled this request: a server
            // error already delivered to the caller must not be replaced by
            // this vaguer transport message.
            terminal.fail(new StreamTruncatedError('SSE transport'));
          }
        }
      );
    } catch (error) {
      console.error('[OpenAICompatibleProvider] SSE fallback failed:', error);
      terminal.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * 发送累积的工具调用事件
   */
  private emitPendingToolCalls(
    toolCallState: Map<number, { id: string; name: string; arguments: string }>,
    cb: StreamCallbacks,
    reasoningContent?: string
  ): void {
    if (toolCallState.size === 0) return;
    
    for (const [index, tc] of toolCallState) {
      cb.onProbeCall?.(tc.id,tc.name,tc.arguments);
      if (!tc.name) continue;
      
      // 解析服务器和工具名称（格式: server__tool 或 server.tool 或直接工具名）
      // 关键：避免出现 server=default 导致 “服务器 default 配置未找到”
      const n = normalizeToolCallServerAndTool({ serverName: 'default', toolName: tc.name });
      const serverName = n.serverName;
      const toolName = n.toolName;
      
      // 发送工具调用事件
      if (cb.onEvent) {
        const toolEvent = createStreamEvent.toolCall(
          tc.id || `call_${index}`,
          {
            serverName,
            toolName,
            arguments: tc.arguments,
          },
          reasoningContent ? { reasoning_content: reasoningContent } : undefined
        );
        cb.onEvent(toolEvent);
      }
    }
  }

  async destroy(): Promise<void> {
    await this.sseClient.destroy();
  }

  cancelStream(): void {
    this.aborted = true;
    try { this.currentReader?.cancel(); } catch { /* noop */ }
    this.currentReader = null;
    this.sseClient.stopConnection();
  }
}
