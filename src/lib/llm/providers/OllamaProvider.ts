import { BaseProvider, CheckResult, LlmMessage, StreamCallbacks } from './BaseProvider';
import { SSEClient } from '@/lib/sse-client';
import { ThinkingStrategyFactory, type ThinkingModeStrategy } from './thinking';
import { StreamEventAdapter } from '@/lib/llm/adapters/StreamEventAdapter';
import { classifyNetworkError, judgeApiReachable } from './healthcheck';
import { isAppOnlyOption } from '../wireOptions';
import {
  PROVIDER_CONFIGS,
  mapProviderFields,
} from '../provider-field-support';

export class OllamaProvider extends BaseProvider {
  readonly toolAdapter = 'ollama' as const;
  private sseClient: SSEClient;
  private aborted: boolean = false;
  private currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private thinkingStrategy: ThinkingModeStrategy | null = null;

  constructor(baseUrl: string, instanceName = 'Ollama') {
    super(instanceName, baseUrl);
    this.sseClient = new SSEClient();
  }

  async checkConnection(): Promise<CheckResult> {
    const url = `${this.baseUrl.replace(/\/$/, '')}/api/tags`;
    let resp: Response;
    
    console.log(`[OllamaProvider] 开始检查连接: ${url}`);
    
    try {
      // 添加超时控制
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000); // 8秒超时
      
      try {
        console.log(`[OllamaProvider] 尝试使用 tauriFetch 连接...`);
        const { tauriFetch } = await import('@/lib/request');
        resp = (await tauriFetch(url, { 
          method: 'GET', 
          rawResponse: true,
          browserHeaders: true,
          danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true },
          timeout: 8000, // 同时设置tauriFetch的超时
          fallbackToBrowserOnError: true,
          verboseDebug: true,
          debugTag: 'ModelList'
        }));
        console.log(`[OllamaProvider] tauriFetch 成功，状态码: ${resp.status}`);
        
        // 添加头部调试
        try {
          const { extractHeadersFromResponse, debugHeaders } = await import('@/lib/utils/debug-headers');
          const headerInfo = extractHeadersFromResponse(resp, url, 'GET');
          debugHeaders(headerInfo);
        } catch (debugError) {
          console.warn('头部调试工具加载失败:', debugError);
        }
        
      } catch (fetchError) {
        console.warn(`[OllamaProvider] tauriFetch 失败，尝试原生 fetch:`, fetchError);
        // 如果tauriFetch失败，尝试使用原生fetch
        try {
          console.log(`[OllamaProvider] 尝试使用原生 fetch 连接...`);
          resp = await fetch(url, { 
            method: 'GET',
            signal: controller.signal
          });
          console.log(`[OllamaProvider] 原生 fetch 成功，状态码: ${resp.status}`);
          
          // 添加头部调试
          try {
            const { extractHeadersFromResponse, debugHeaders } = await import('@/lib/utils/debug-headers');
            const headerInfo = extractHeadersFromResponse(resp, url, 'GET');
            debugHeaders(headerInfo);
          } catch (debugError) {
            console.warn('头部调试工具加载失败:', debugError);
          }
          
        } catch (nativeFetchError) {
          clearTimeout(timeoutId);
          console.error(`[OllamaProvider] 原生 fetch 也失败:`, nativeFetchError);
          if (nativeFetchError instanceof Error && nativeFetchError.name === 'AbortError') {
            return { ok: false, reason: 'TIMEOUT', message: '连接超时' };
          }
          throw nativeFetchError;
        }
      }
      
      clearTimeout(timeoutId);
      
      if (resp.ok) {
        console.log(`[OllamaProvider] 连接检查成功`);
        return { ok: true };
      }
      
      const contentType = resp.headers?.get?.('content-type') || '';
      const judged = judgeApiReachable(resp.status, '', contentType);
      console.warn(`[OllamaProvider] 连接检查未通过，状态码: ${resp.status}`);
      return {
        ok: false,
        reason: judged.reason || 'UNKNOWN',
        message: judged.message || '请确认服务已启动',
      };
    } catch (error) {
      console.error('[OllamaProvider] checkConnection error:', error);
      return classifyNetworkError(error);
    }
  }

  async chatStream(
    model: string,
    messages: LlmMessage[],
    cb: StreamCallbacks,
    opts: Record<string, any> = {}
  ): Promise<void> {
    const url = `${this.baseUrl.replace(/\/$/, '')}/api/chat`;
    
    // 处理消息，支持图片
    const processedMessages = messages.map(m => {
      const message: any = { role: m.role, content: m.content };
      
      // 如果有图片，添加到消息中
      if (m.images && m.images.length > 0) {
        // #288: Ollama's `images` field is bare base64 - the data URL prefix a
        // fresh composer stores is not part of it.
        message.images = m.images.map((image) =>
          image.replace(/^data:[^,]*;base64,/i, ''),
        );
      }
      
      return message;
    });
    
    // 构建Ollama选项，先处理自定义参数，再处理标准参数
    const ollamaOptions: Record<string, any> = {};
    
    // 1. 先添加所有自定义参数（避免被标准参数覆盖）
    if (opts.options && typeof opts.options === 'object') {
      Object.assign(ollamaOptions, opts.options);
    }
    
    // 2. 添加opts顶层的所有自定义参数（但过滤掉扩展字段，如 mcpServers/extensions）
    const o: any = opts || {};
    const { extensions, mcpServers: _mcpServers, ...restOpts } = o;
    // The table names every generic field; `numPredict`/`numCtx`/`repeatLastN`/
    // `repeatPenalty` are app-side advanced names and are skipped by isAppOnlyOption.
    // `seed` is a native option, and `thinking`'s carrier is the top-level `think` body
    // field written below, so neither belongs in `options`.
    const tableNames = new Set(Object.keys(PROVIDER_CONFIGS.ollama.fieldMapping));
    for (const [key, value] of Object.entries(restOpts)) {
      // #151: the bag also carries the scheduler lease, the request id and `streaming`;
      // those describe the request to this app and must not land in the options object.
      if (isAppOnlyOption(key)) continue;
      if (tableNames.has(key) || key === 'seed' || key === 'thinking') continue;
      ollamaOptions[key] = value;
    }

    // 3.1 若有 MCP 配置（extensions.mcpServers 或顶层 mcpServers），允许以 Ollama 自定义选项透传（留口子，不强制字段定义）
    const mcpList: any = (extensions && extensions.mcpServers) || _mcpServers;
    if (Array.isArray(mcpList) && mcpList.length > 0) {
      // 放入 options.mcpServers，供上游自定义中间件/代理读取（Ollama自身忽略无妨）
      ollamaOptions.mcpServers = mcpList;
    }
    
    // 3. The row owns the parameter names. `options` is the shape a row cannot express;
    // everything the row maps goes there, except `stream` and `format`, which Ollama reads
    // from the body. `thinking` is null in the row and has its own top-level carrier below.
    const mapped = mapProviderFields(PROVIDER_CONFIGS.ollama, opts);
    const { format, ...tableOptions } = mapped;
    Object.assign(ollamaOptions, tableOptions);

    // Advanced native Ollama fields outside ModelParameters. `numPredict` is an input
    // alias of the row's num_predict and, like a native wire field, wins over the row;
    // the other three are raw API options with no table row.
    if (typeof (opts as any).numPredict === 'number') ollamaOptions.num_predict = (opts as any).numPredict;
    if (typeof (opts as any).numCtx === 'number') ollamaOptions.num_ctx = (opts as any).numCtx;
    if (typeof (opts as any).repeatLastN === 'number') ollamaOptions.repeat_last_n = (opts as any).repeatLastN;
    if (typeof (opts as any).repeatPenalty === 'number') ollamaOptions.repeat_penalty = (opts as any).repeatPenalty;
    if (typeof (opts as any).seed === 'number') ollamaOptions.seed = (opts as any).seed;

    // 处理think参数（根据Ollama文档，这应在body顶层）
    // 只有在opts中明确提供了thinking参数时才使用，否则不传递（让模型使用默认值）
    const hasThinkingParam = typeof (opts as any).thinking === 'boolean';
    const thinkParam = hasThinkingParam ? (opts as any).thinking : undefined;
    
    // 处理stream参数 - 只有在opts中明确提供了streaming参数时才使用，否则默认true（大多数情况下需要流式）
    const streamParam =
      typeof (opts as any).streaming === 'boolean'
        ? (opts as any).streaming
        : true;
    
    const body: Record<string, any> = {
      model,
      stream: streamParam,
      messages: processedMessages,
      options: ollamaOptions,
    };
    
    // 只有在明确提供了think参数时才添加到body（避免不支持的模型报错）
    if (hasThinkingParam && typeof thinkParam === 'boolean') {
      body.think = thinkParam;
    }
    // Ollama's output format is a top-level body field, not an entry in `options`.
    if (typeof format === 'string' && format !== 'none') {
      body.format = format;
    }

    try {
      // 首选：使用 Tauri HTTP（支持跨域/自签证书）进行 NDJSON 流解析
      let resp: any = null;
      try {
        const { tauriFetch } = await import('@/lib/request');
        resp = await tauriFetch(url, {
          method: 'POST',
          rawResponse: true,
          browserHeaders: true,
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/x-ndjson, application/json, text/event-stream'
          },
          body,
          debugTag: 'OllamaStream'
        });
      } catch {
        resp = null;
      }
      
      // 次选：浏览器 fetch
      if (!resp) {
        try {
          resp = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/x-ndjson, application/json, text/event-stream'
            },
            body: JSON.stringify(body),
          });
        } catch {
          resp = null;
        }
      }

      // 若 fetch 不可用或失败，退回到 SSEClient（某些代理会把 NDJSON 包装成 SSE）
      if (!resp || !resp.ok) {
        await this.startSSEFallback(url, body, cb, model);
        return;
      }

      const contentType = (resp.headers.get?.('Content-Type') || '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        // 服务端实际返回 SSE，切到 SSE 解析
        await this.startSSEFallback(url, body, cb, model);
        return;
      }

      // NDJSON / JSON 流解析
      cb.onStart?.();
      const reader = resp.body?.getReader();
      if (!reader) {
        throw new Error('ReadableStream reader not available');
      }
      this.currentReader = reader;
      // The NDJSON path needs its own strategy: `thinkingStrategy` is only
      // created by the SSE fallback, and without it every token is skipped.
      // (Issue #322)
      this.thinkingStrategy = ThinkingStrategyFactory.createOllamaStrategy();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      const processJson = (json: any) => {
        if (!json) return;
        const thinking = json?.message?.thinking || '';
        const content = json?.message?.content || '';
        if (json.done === true) {
          if (!cb.onEvent) {
            throw new Error('Native-only Agent mode requires StreamCallbacks.onEvent');
          }
          // The final line carries the whole answer when streaming is off.
          const doneResult = this.thinkingStrategy?.processToken({ thinking, content, done: true });
          if (doneResult?.events && doneResult.events.length > 0) {
            doneResult.events.forEach((ev) => cb.onEvent!(ev));
          }
          cb.onComplete?.();
          return;
        }
        if (thinking || content) {
          if (!cb.onEvent) {
            throw new Error('Native-only Agent mode requires StreamCallbacks.onEvent');
          }
          const result = this.thinkingStrategy?.processToken({ thinking, content, done: false });
          if (result?.events && result.events.length > 0) {
            result.events.forEach((ev) => cb.onEvent!(ev));
          }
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
          // flush 缓冲区
          const last = buffer.trim();
          if (last) {
            try { processJson(JSON.parse(last)); } catch { /* ignore */ }
          }
          
          cb.onComplete?.();
          break;
        }
        const decoded = decoder.decode(value, { stream: true });
        buffer += decoded;
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line || line === '[DONE]') continue;
          // 兼容偶发的 'data: {...}' 片段
          const payload = line.startsWith('data:') ? line.slice(5).trim() : line;
          try {
            const json = JSON.parse(payload);
            processJson(json);
          } catch {
            // 非JSON行忽略
          }
        }
      }
    } catch (error: any) {
      console.error('[OllamaProvider] stream error:', error);
      cb.onError?.(error);
    }
  }

  private async startSSEFallback(url: string, body: unknown, cb: StreamCallbacks, _modelName?: string) {
    const DEBUG_OLLAMA = false;
    try {
      // 创建Ollama专用thinking策略（新架构）
      this.thinkingStrategy = ThinkingStrategyFactory.createOllamaStrategy();
      
      await this.sseClient.startConnection(
        {
          url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          debugTag: 'OllamaProvider'
        },
        {
          onStart: cb.onStart,
          onError: cb.onError,
          onData: (rawData: string) => {
            if (DEBUG_OLLAMA) {
              try { console.log('[DEBUG:Ollama:onData]', { rawDataLength: rawData?.length, fullData: rawData }); } catch { /* noop */ }
            }
            
            const processJson = (json: any) => {
              if (!json) return;
              
              const thinking = json?.message?.thinking || '';
              const content = json?.message?.content || '';
              
              if (DEBUG_OLLAMA) {
                try {
                  console.log('[DEBUG:Ollama:processJson]', { 
                    done: json.done, 
                    hasThinking: !!thinking,
                    thinkingLength: thinking?.length,
                    hasContent: !!content, 
                    contentLength: content?.length,
                    thinking: thinking.substring(0, 50),
                    content: content.substring(0, 50)
                  });
                } catch { /* noop */ }
              }
              
              // 使用策略处理token，得到结构化事件
              const result = this.thinkingStrategy!.processToken({
                thinking,
                content,
                done: json.done
              });
              
              // 🔍 诊断：检测"只thinking不输出content"的情况
              if (json.done && this.thinkingStrategy) {
                const strategy = this.thinkingStrategy as any;
                const accumulatedThinking = strategy.thinkingBuffer || '';
                const accumulatedContent = strategy.contentBuffer || '';
                
                // 检测工具调用关键词
                const toolCallKeywords = /call|use|invoke|filesystem|list_directory|read_file|mcp_tool/i;
                const mentionsToolCall = toolCallKeywords.test(accumulatedThinking);
                const hasActualOutput = accumulatedContent.includes('<use_mcp_tool>');
                
                if (mentionsToolCall && !hasActualOutput && DEBUG_OLLAMA) {
                  try {
                    console.warn('⚠️ [TOOL-CALL-MISSING] 模型在thinking中提到工具调用，但未在content中输出标签!', {
                      thinkingPreview: accumulatedThinking.substring(0, 200),
                      contentPreview: accumulatedContent.substring(0, 200),
                      thinkingChars: accumulatedThinking.length,
                      contentChars: accumulatedContent.length
                    });
                  } catch { /* noop */ }
                }
              }
              
              // 检查是否为内部调用（如生成标题），避免输出冗余日志
              const isInternal = (cb as any).__internal === true;
              
              // Native-only Agent：必须使用结构化事件（onEvent），不允许降级回文本
              if (!cb.onEvent) {
                throw new Error('Native-only Agent mode requires StreamCallbacks.onEvent');
              }
              if (result.events && result.events.length > 0) {
                if (!isInternal && DEBUG_OLLAMA) {
                  try {
                    console.log('[DEBUG:Ollama] 输出事件:', result.events.map(e => ({
                      type: e.type,
                      contentLength: 'content' in e ? e.content?.length : undefined
                    })));
                  } catch { /* noop */ }
                }
                
                result.events.forEach(event => cb.onEvent!(event));
              }
              
              // 处理完成
              if (result.isComplete) {
                cb.onComplete?.();
                this.sseClient.stopConnection();
                // 重置策略
                this.thinkingStrategy?.reset();
                return;
              }
            };
            
            try {
              const text = String(rawData || '').trim();
              if (!text) return;
              if (text[0] === '{' || text[0] === '[') {
                try { processJson(JSON.parse(text)); return; } catch { /* ignore */ }
              }
              const lines = text.split(/\r?\n/);
              for (const line of lines) {
                const l = line.trim(); if (!l) continue;
                if (l.startsWith('data:')) {
                  const payload = l.slice(5).trim(); if (!payload || payload === '[DONE]') continue;
                  try { processJson(JSON.parse(payload)); } catch { /* ignore non-JSON line */ }
                }
              }
            } catch (e) { console.error('[OllamaProvider] Failed to handle fallback SSE data:', e); }
          }
        }
      );
    } catch (err) {
      console.error('[OllamaProvider] SSE fallback failed:', err);
      cb.onError?.(err as any);
    }
  }

  async fetchModels(): Promise<Array<{name: string, label?: string, aliases?: string[]}> | null> {
    try {
      const url = `${this.baseUrl.replace(/\/$/, '')}/api/tags`;
      let resp: Response;
      
      // 添加超时控制
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000); // 8秒超时
      
      try {
        const { tauriFetch } = await import('@/lib/request');
        resp = (await tauriFetch(url, { 
          method: 'GET', 
          rawResponse: true, 
          browserHeaders: true,
          danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true },
          timeout: 8000, // 同时设置tauriFetch的超时
          fallbackToBrowserOnError: true,
          verboseDebug: true,
          debugTag: 'ModelList'
        }));
      } catch {
        // 如果tauriFetch失败，尝试使用原生fetch
        try {
          resp = await fetch(url, { 
            method: 'GET',
            signal: controller.signal
          });
        } catch (nativeFetchError) {
          clearTimeout(timeoutId);
          if (nativeFetchError instanceof Error && nativeFetchError.name === 'AbortError') {
            console.warn('[Ollama] fetchModels timeout');
            return null;
          }
          throw nativeFetchError;
        }
      }
      
      clearTimeout(timeoutId);
      
      if (!resp.ok) return null;
      const data = await resp.json();
      if (Array.isArray(data.models)) {
        return data.models.map((m: any) => ({
          name: m.name,
          label: m.name, // Ollama模型名通常就是显示名
          aliases: [m.name]
        }));
      }
    } catch (e) {
      console.warn('[Ollama] fetchModels error', e);
    }
    return null;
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
    this.aborted = true;
    try { this.currentReader?.cancel(); } catch { /* noop */ }
    this.currentReader = null;
    this.sseClient.stopConnection();
  }
}
