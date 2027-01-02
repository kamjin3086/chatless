import {
  BaseProvider,
  CheckResult,
  StreamCallbacks,
  LlmMessage,
} from './BaseProvider';
import { getStaticModels } from '../../provider/staticModels';
import { SSEClient } from '@/lib/sse-client';
import { ThinkingStrategyFactory, type ThinkingModeStrategy } from './thinking';
import {
  parsePromptCacheUsage,
  recordPromptCacheUsage,
} from '@/lib/llm/promptCacheMetrics';
import { DEFAULT_MAX_OUTPUT_TOKENS } from '@/lib/llm/outputBudget';
import { createStreamEvent } from '../types/stream-events';
import {
  type ToolDefinition,
  toAnthropicTools,
  toAnthropicToolChoice,
} from '../types/tool-schema';
import { toWireOptions } from '../wireOptions';
import { PROVIDER_CONFIGS, mapProviderFields } from '../provider-field-support';

/**
 * Anthropic Claude Provider (v1 REST API)
 * Docs: https://docs.anthropic.com/claude/reference/messages_post
 * - ✅ 支持Claude模型
 * - ✅ 支持结构化事件输出（onEvent优先）
 */
/**
 * The request-body seam for Anthropic: flat options in, the fields this API expects out.
 * Extracted from `streamChat` so the thinking-level wiring can be asserted where the body
 * is built - a level that lands in a field this API never reads would pass every test that
 * only looks at options.
 */
export function buildAnthropicRequestOptions(
  options: Record<string, any> = {},
): Record<string, any> {
  // 过滤扩展字段，避免把 mcpServers/extensions 传入
  const o: any = options || {};
  const {
    extensions: _extensions,
    mcpServers: _mcpServers,
    tools: _tools,
    toolChoice: _toolChoice,
    ...restOpts
  } = o;
  // The row owns the names; native fields keep precedence. toWireOptions has already
  // removed app-side names and kept a thinking object, which this API reads.
  const mapped: any = mapProviderFields(
    PROVIDER_CONFIGS.anthropic,
    o,
    toWireOptions(restOpts),
  );
  // Anthropic 的 max_tokens 是必填字段：自动模式下我们没有下发值，这里必须补一个。
  // This literal is the protocol's field name; the row must keep maxTokens -> max_tokens.
  // The drift test's exact key set fails if a row rename leaves this fallback behind.
  // 窗口已知时取窗口的 1/8（夹在 1024 与 8192 之间），否则用手动滑块的默认值。
  if (mapped.max_tokens === undefined) {
    const window = Number((o as any).contextWindowTokens);
    mapped.max_tokens =
      Number.isFinite(window) && window > 0
        ? Math.max(
            1024,
            Math.min(DEFAULT_MAX_OUTPUT_TOKENS, Math.floor(window / 8)),
          )
        : DEFAULT_MAX_OUTPUT_TOKENS;
  }
  // The older "does it think" switch is a boolean on Ollama-shaped providers. This API
  // has never accepted `thinking: true` - a thinking configuration is an object with a
  // `type` - so a bare boolean here would have been a 400 on every request that carried
  // one. Dropping it is the honest reading of a value that meant nothing here; #100
  // retires the boolean outright.
  if (typeof mapped.thinking !== 'object' || mapped.thinking === null) {
    delete mapped.thinking;
  }
  return mapped;
}

export class AnthropicProvider extends BaseProvider {
  readonly toolAdapter = 'anthropic' as const;
  private sseClient: SSEClient;
  private thinkingStrategy: ThinkingModeStrategy;

  constructor(baseUrl: string, apiKey?: string, instanceName = 'Anthropic') {
    super(instanceName, baseUrl, apiKey);
    this.sseClient = new SSEClient('AnthropicProvider');
    // Claude使用标准thinking策略（新架构）
    this.thinkingStrategy = ThinkingStrategyFactory.createStandardStrategy();
  }

  async fetchModels(): Promise<Array<{
    name: string;
    label?: string;
    aliases?: string[];
  }> | null> {
    const list = getStaticModels('Anthropic');
    return (
      list?.map((m) => ({ name: m.id, label: m.label, aliases: [m.id] })) ??
      null
    );
  }

  async checkConnection(): Promise<CheckResult> {
    const base = this.baseUrl.replace(/\/$/, '');
    const url = `${base}/messages`;
    const apiKey = await this.getApiKey();
    const body = {
      model: 'claude-3-opus-20240229',
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      stream: false,
    } as any;
    try {
      const { tauriFetch } = await import('@/lib/request');
      const { judgeApiReachable } = await import('./healthcheck');
      const resp: any = await tauriFetch(url, {
        method: 'POST',
        rawResponse: true,
        headers: {
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
          'x-api-key': apiKey || 'invalid_test_key_for_healthcheck',
        },
        body,
        timeout: 8000,
        fallbackToBrowserOnError: false,
        debugTag: 'Anthropic-HealthCheck',
      });
      const status = (resp?.status ?? 0) as number;
      const text = (await resp.text?.()) || '';
      const contentType = resp?.headers?.get?.('content-type') || '';
      const judged = judgeApiReachable(status, text, contentType);
      if (judged.ok)
        return { ok: true, message: judged.message, meta: { status } };
      return {
        ok: false,
        reason: judged.reason || 'UNKNOWN',
        message: judged.message || `HTTP ${status}`,
        meta: { status },
      };
    } catch (e: any) {
      const { classifyNetworkError } = await import('./healthcheck');
      return classifyNetworkError(e);
    }
  }

  /**
   * Streaming chat. NOTE: current implementation is basic and may need refinement for delta events.
   */
  async chatStream(
    model: string,
    messages: LlmMessage[],
    callbacks: StreamCallbacks,
    options: any = {},
  ): Promise<void> {
    const apiKey = await this.getApiKey(model);
    if (!apiKey) {
      const err = new Error('NO_KEY');
      (err as any).code = 'NO_KEY';
      (err as any).userMessage =
        '未配置 API 密钥（Anthropic）。请在设置中配置密钥后重试';
      callbacks.onError?.(err);
      return;
    }

    // Claude expects messages as array of {role, content}
    const endpoint = `${this.baseUrl.replace(/\/$/, '')}/messages`;
    const o: any = options || {};
    const { tools: toolDefs, toolChoice } = o;
    const mapped = buildAnthropicRequestOptions(options);

    const systemMessages = messages.filter(
      (m) => m.role === 'system' || m.role === 'developer',
    );
    const anthropicMessages = messages
      .filter((m) => m.role !== 'system' && m.role !== 'developer')
      .map((m: any) => {
        if (
          m.role === 'assistant' &&
          Array.isArray(m.tool_calls) &&
          m.tool_calls.length
        ) {
          const content: any[] = [];
          if (m.content) content.push({ type: 'text', text: m.content });
          for (const call of m.tool_calls) {
            let input: unknown = {};
            try {
              input = JSON.parse(call.function?.arguments || '{}');
            } catch {
              /* keep empty object */
            }
            content.push({
              type: 'tool_use',
              id: call.id,
              name: call.function?.name,
              input,
            });
          }
          return { role: 'assistant', content };
        }
        if (m.role === 'tool') {
          return {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: m.tool_call_id,
                content: m.content || '',
              },
            ],
          };
        }
        return {
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content || '',
        };
      });
    const body: Record<string, unknown> = {
      model,
      messages: anthropicMessages,
      stream: true,
      ...mapped,
    };
    if (systemMessages.length)
      body.system = systemMessages.map((m) => m.content).join('\n\n');

    // 添加原生工具调用支持（如果提供了工具定义）
    if (toolDefs && Array.isArray(toolDefs) && toolDefs.length > 0) {
      body.tools = toAnthropicTools(toolDefs as ToolDefinition[]);

      if (toolChoice) {
        body.tool_choice = toAnthropicToolChoice(toolChoice);
      }
    }

    callbacks.onToolWire?.(
      Array.isArray(body.tools) ? body.tools.length : 0,
      (body.tool_choice as { type?: string } | undefined)?.type,
    );
    // 重置策略状态
    this.thinkingStrategy.reset();

    // 工具调用状态追踪
    const toolCallState: Map<
      number,
      {
        id: string;
        name: string;
        input: string;
      }
    > = new Map();
    // Native tool calling：工具调用由 tool_use 块显式提供，不需要额外的“当前工具索引”状态

    try {
      await this.sseClient.startConnection(
        {
          url: endpoint,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(body),
          debugTag: 'AnthropicProvider',
        },
        {
          onStart: callbacks.onStart,
          onError: callbacks.onError,
          onData: (rawData: string) => {
            // Anthropic 特定的数据解析逻辑
            try {
              // Anthropic streams JSON lines separated by newlines.
              if (!rawData) return;
              const parts = rawData.trim().split('\n');
              for (const part of parts) {
                if (part.startsWith('{')) {
                  const json = JSON.parse(part);
                  // Anthropic reports cache usage on message_start / message_delta.
                  if (json?.message?.usage) {
                    recordPromptCacheUsage(
                      parsePromptCacheUsage(
                        json.message.usage,
                        'anthropic',
                        json.message.model,
                      ),
                    );
                    callbacks.onUsage?.(json.message.usage);
                  } else if (json?.usage) {
                    recordPromptCacheUsage(
                      parsePromptCacheUsage(
                        json.usage,
                        'anthropic',
                        json?.message?.model,
                      ),
                    );
                    callbacks.onUsage?.(json.usage);
                  }

                  // 处理内容块开始（可能是工具调用）
                  if (json.type === 'content_block_start') {
                    const contentBlock = json.content_block;
                    if (contentBlock?.type === 'tool_use') {
                      toolCallState.set(json.index, {
                        id: contentBlock.id || `tool_${json.index}`,
                        name: contentBlock.name || '',
                        input: '',
                      });
                    }
                  }

                  // 处理内容块增量
                  if (json.type === 'content_block_delta') {
                    const delta = json.delta;

                    // 处理工具输入增量
                    if (
                      delta?.type === 'input_json_delta' &&
                      toolCallState.has(json.index)
                    ) {
                      const state = toolCallState.get(json.index)!;
                      state.input += delta.partial_json || '';
                    }

                    // 处理文本内容
                    const token = delta?.text;
                    if (token) {
                      const result = this.thinkingStrategy.processToken({
                        content: token,
                        done: false,
                      });

                      // Native-only Agent：必须使用结构化事件（onEvent），不允许降级回文本
                      if (!callbacks.onEvent) {
                        throw new Error(
                          'Native-only Agent mode requires StreamCallbacks.onEvent',
                        );
                      }
                      if (result.events && result.events.length > 0) {
                        result.events.forEach((event) =>
                          callbacks.onEvent!(event),
                        );
                      }
                    }
                  }

                  // 处理内容块结束
                  if (json.type === 'content_block_stop') {
                    // 发送累积的工具调用
                    const tc = toolCallState.get(json.index);
                    if (tc && tc.name) {
                      this.emitToolCall(tc, callbacks);
                      toolCallState.delete(json.index);
                    }
                  }

                  // 处理消息结束
                  if (json.type === 'message_stop') {
                    // 发送所有剩余的工具调用
                    for (const [, tc] of toolCallState) {
                      if (tc.name) {
                        this.emitToolCall(tc, callbacks);
                      }
                    }
                    toolCallState.clear();

                    const result = this.thinkingStrategy.processToken({
                      done: true,
                    });
                    if (!callbacks.onEvent) {
                      throw new Error(
                        'Native-only Agent mode requires StreamCallbacks.onEvent',
                      );
                    }
                    if (result.events && result.events.length > 0) {
                      result.events.forEach((event) =>
                        callbacks.onEvent!(event),
                      );
                    }

                    callbacks.onComplete?.();
                    this.sseClient.stopConnection();
                  }
                }
              }
            } catch (err) {
              console.error('[Anthropic SSE] parse error', err);
            }
          },
        },
      );
    } catch (error: any) {
      console.error('[AnthropicProvider] SSE connection failed:', error);
      callbacks.onError?.(error);
    }
  }

  /**
   * 发送工具调用事件
   */
  private emitToolCall(
    tc: { id: string; name: string; input: string },
    callbacks: StreamCallbacks,
  ): void {
    // 解析服务器和工具名称
    // 关键：避免出现 server=default 导致 “服务器 default 配置未找到”
    const {
      normalizeToolCallServerAndTool,
    } = require('@/lib/mcp/normalizeToolCallName');
    const n = normalizeToolCallServerAndTool({
      serverName: 'default',
      toolName: tc.name,
    });
    const serverName = n.serverName;
    const toolName = n.toolName;

    // 发送工具调用事件
    if (callbacks.onEvent) {
      const toolEvent = createStreamEvent.toolCall(tc.id, {
        serverName,
        toolName,
        arguments: tc.input,
      });
      callbacks.onEvent(toolEvent);
    }
  }

  /**
   * 清理资源
   */
  async destroy(): Promise<void> {
    await this.sseClient.destroy();
  }

  /**
   * 取消流式连接
   */
  cancelStream(): void {
    this.sseClient.stopConnection();
  }
}
