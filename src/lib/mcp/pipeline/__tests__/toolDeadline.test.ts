import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutionPipeline } from '../ToolExecutionPipeline';
import { ToolInvocation } from '../ToolInvocation';
import { WebSearchError } from '@/lib/websearch/searchError';

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});

/**
 * The pipeline must require a finite positive execution deadline before every
 * dispatch (design B: 30 minute fallback), count the retry budget from the run
 * settings, and report an unknown effect - never a replay - when a call with
 * an uncertain side effect exceeds its deadline.
 */
const mocks = vi.hoisted(() => ({
  approvals: [] as Array<{
    id: string;
    onApprove: (decision?: 'once' | 'always' | 'unrestricted') => void;
  }>,
  autoApprove: true,
  appendWorkspaceToolStep: vi.fn(async () => {}),
  maxToolRetries: 2,
  settings: {
    maxToolRounds: 50,
    retryEnabled: true,
    maxRetries: 4,
    retryDelayMs: 5000,
    toolTimeoutMs: 100,
    autoCompact: true,
    compactThreshold: 80,
  },
}));

vi.mock('@/lib/mcp/experience/agentExperienceConfig', () => ({
  getAgentExperienceConfig: async () => ({
    maxToolRetries: mocks.maxToolRetries,
  }),
}));

vi.mock('@/lib/mcp/agentLoop/runSettings', () => ({
  DEFAULT_RUN_SETTINGS: {
    maxToolRounds: 50,
    retryEnabled: true,
    maxRetries: 4,
    retryDelayMs: 5000,
    toolTimeoutMs: 1_800_000,
    autoCompact: true,
    compactThreshold: 80,
  },
  getRunSettings: async () => mocks.settings,
}));

vi.mock('@/store/authorizationStore', () => ({
  useAuthorizationStore: {
    getState: () => ({
      addPendingAuthorization: (auth: {
        id: string;
        onApprove: (decision?: 'once' | 'always' | 'unrestricted') => void;
      }) => {
        mocks.approvals.push(auth);
        if (mocks.autoApprove) auth.onApprove('once');
      },
    }),
  },
}));

vi.mock('@/store/filesystemAllowlistStore', () => ({
  useFilesystemAllowlistStore: {
    getState: () => ({
      directories: [],
      load: async () => {},
      getByPath: () => undefined,
      addDirectory: async () => {},
      updateDirectory: async () => {},
    }),
  },
}));

vi.mock('@/store/conversationAttachmentStore', () => ({
  useConversationAttachmentStore: {
    getState: () => ({
      getWorkingDir: () => undefined,
      getMountedDir: () => undefined,
    }),
  },
}));

vi.mock('@/lib/mcp/authorizationConfig', () => ({
  shouldAutoAuthorize: async () => false,
}));
vi.mock('@/lib/agentWorkspace/manifestService', () => ({
  appendWorkspaceToolStep: mocks.appendWorkspaceToolStep,
}));
vi.mock('../ToolCardUpdater', () => ({
  markError: () => {},
  markPendingAuth: () => {},
  markSuccess: () => {},
}));
vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({
        getConnectionUrl: () => 'sqlite::memory:',
        executeTransaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({ execute: async () => {} }),
      }),
    }),
  },
}));

/** The coordinator is a singleton keyed on message/call ids: every run in
 * this file needs its own, or the second one is a DUPLICATE_CALL skip. */
let seq = 0;
const invocationFor = (
  server: string,
  tool: string,
  args: Record<string, unknown> = {},
) =>
  new ToolInvocation({
    provider: 'openai-compatible',
    model: 'gpt-fixture',
    historyForLlm: [],
    originalUserContent: 'question',
    server,
    tool,
    args,
    conversationId: 'conv-1',
    assistantMessageId: `msg-${++seq}`,
    callId: `call-${++seq}-${server}-${tool}`,
  });

/** An adapter whose execute never settles, so only the deadline can end it. */
const neverSettling = () => vi.fn(() => new Promise<unknown>(() => {}));

describe('tool execution deadline (design B)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.approvals.length = 0;
    mocks.autoApprove = true;
    mocks.maxToolRetries = 2;
    mocks.settings = {
      maxToolRounds: 50,
      retryEnabled: true,
      maxRetries: 4,
      retryDelayMs: 5000,
      toolTimeoutMs: 100,
      autoCompact: true,
      compactThreshold: 80,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops waiting for an unresponsive remote tool without declaring its effects safe', async () => {
    const execute = neverSettling();
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        { server: 'mcp_ext', canHandle: () => true, execute } as never,
      ],
    });
    const ctrl = new AbortController();
    const running = pipeline.run(
      invocationFor('mcp_ext', 'do_write'),
      ctrl.signal,
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(execute).toHaveBeenCalledOnce();
    ctrl.abort();
    await expect(running).resolves.toMatchObject({ resultStatus: 'unknown' });
    expect(vi.getTimerCount()).toBe(0);
  }, 1000);

  it('reports an unknown effect and never replays a write-like call past its deadline', async () => {
    const execute = neverSettling();
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        { server: 'mcp_ext', canHandle: () => true, execute } as never,
      ],
    });
    let settled: unknown;
    const running = pipeline
      .run(invocationFor('mcp_ext', 'do_write'))
      .then((result) => {
        settled = result;
      });

    await vi.advanceTimersByTimeAsync(100);
    await running;

    // One dispatch only: an uncertain write is never replayed after a timeout.
    expect(execute).toHaveBeenCalledTimes(1);
    const result = settled as any;
    expect(result.ok).toBe(false);
    expect(result.resultStatus).toBe('unknown');
    expect(String(result.message ?? result.errorDetails?.message)).toMatch(
      /timed out/i,
    );
    const hints = JSON.stringify(
      result.hints ?? result.errorDetails?.hints ?? [],
    );
    expect(hints).toMatch(/do not replay/i);
  });

  it('never replays a timed-out read: one dispatch, one failure receipt', async () => {
    mocks.maxToolRetries = 2;
    const execute = neverSettling();
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        { server: 'knowledge', canHandle: () => true, execute } as never,
      ],
    });
    const running = pipeline.run(invocationFor('knowledge', 'search'));

    await vi.advanceTimersByTimeAsync(10_000);
    const result = (await running) as any;

    // The framework no longer retries tool calls itself. A read that times
    // out is dispatched once, reported once to the model as a known failure,
    // and the model - not the runtime - decides whether to try again.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.resultStatus).toBe('failed');
    expect(result.attempts).toBe(1);
    expect(result.maxRetries).toBe(0);
  });

  it('ignores the retired maxToolRetries setting and still dispatches exactly once', async () => {
    mocks.maxToolRetries = 0;
    const execute = neverSettling();
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        { server: 'knowledge', canHandle: () => true, execute } as never,
      ],
    });
    const running = pipeline.run(invocationFor('knowledge', 'search'));

    await vi.advanceTimersByTimeAsync(10_000);
    const result = (await running) as any;

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.resultStatus).toBe('failed');
    expect(result.attempts).toBe(1);
  });

  it('starts the deadline after the approval decision, not before it', async () => {
    mocks.autoApprove = false;
    const execute = neverSettling();
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        { server: 'mcp_ext', canHandle: () => true, execute } as never,
      ],
    });
    let settled = false;
    const running = pipeline
      .run(invocationFor('mcp_ext', 'do_write'))
      .then((result) => {
        settled = true;
        return result;
      });

    // Far past the 100ms deadline while the approval card is still pending.
    await vi.advanceTimersByTimeAsync(500);
    expect(execute).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    expect(mocks.approvals).toHaveLength(1);

    mocks.approvals[0].onApprove('once');
    // The deadline restarts from the approval: 99ms in, still running.
    await vi.advanceTimersByTimeAsync(99);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const result = (await running) as any;
    expect(result.resultStatus).toBe('unknown');
  });

  it('logs a WebSearchError failure with only category, provider and elapsed ms', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const execute = vi.fn(async () => {
      throw new WebSearchError('upstream_unavailable', 'brave', 42);
    });
    const pipeline = new ToolExecutionPipeline({
      adapters: [{ server: 'web', canHandle: () => true, execute } as never],
    });
    const result = (await pipeline.run(
      invocationFor('web', 'search', {
        query: 'private-query-123',
        apiKey: 'secret-token-456',
      }),
    )) as any;

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: false,
      error: 'TOOL_EXEC_FAILED',
      resultStatus: 'failed',
      attempts: 1,
      maxRetries: 0,
    });
    expect(result.errorDetails).toMatchObject({
      code: 'TOOL_EXEC_FAILED',
      server: 'web',
      tool: 'search',
    });
    const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(line).toContain('web__search FAILED');
    expect(line).toContain('TOOL_EXEC_FAILED');
    expect(line).toContain('category=upstream_unavailable');
    expect(line).toContain('provider=brave');
    expect(line).toMatch(/\d+ms/);
    expect(line).not.toContain('private-query-123');
    expect(line).not.toContain('secret-token-456');
    expect(line).not.toContain('args=');
    expect(info).not.toHaveBeenCalledWith(
      expect.stringContaining('private-query-123'),
    );
  });

  it('logs a deadline hit for web__search as a scoped timeout without raw args', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const execute = neverSettling();
    const pipeline = new ToolExecutionPipeline({
      adapters: [{ server: 'web', canHandle: () => true, execute } as never],
    });
    const running = pipeline.run(
      invocationFor('web', 'search', {
        query: 'private-query-789',
        url: 'https://private.example/?q=private-query-789',
      }),
    );

    await vi.advanceTimersByTimeAsync(100);
    const result = (await running) as any;

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, resultStatus: 'failed' });
    const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(line).toContain('category=timeout');
    expect(line).not.toContain('private-query-789');
    expect(line).not.toContain('private.example');
    expect(line).not.toContain('args=');
  });

  it('never logs an arbitrary exception message or success args', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const execute = vi.fn(async () => {
      throw new Error(
        'boom https://secret.example/?q=private-query-abc&key=secret-token-abc',
      );
    });
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        { server: 'knowledge', canHandle: () => true, execute } as never,
      ],
    });
    const result = (await pipeline.run(
      invocationFor('knowledge', 'search', { query: 'private-query-abc' }),
    )) as any;

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: false,
      error: 'TOOL_EXEC_FAILED',
      resultStatus: 'failed',
      attempts: 1,
      maxRetries: 0,
    });
    expect(result.errorDetails.code).toBe('TOOL_EXEC_FAILED');
    const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(line).toContain('knowledge__search FAILED');
    expect(line).toContain('TOOL_EXEC_FAILED');
    expect(line).not.toContain('secret.example');
    expect(line).not.toContain('private-query-abc');
    expect(line).not.toContain('secret-token-abc');
    expect(line).not.toContain('args=');

    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const okExecute = vi.fn(async () => ({ ok: true }));
    const okPipeline = new ToolExecutionPipeline({
      adapters: [
        {
          server: 'knowledge',
          canHandle: () => true,
          execute: okExecute,
        } as never,
      ],
    });
    const okResult = (await okPipeline.run(
      invocationFor('knowledge', 'search', {
        query: 'private-query-ok',
        token: 'secret-token-ok',
      }),
    )) as any;
    expect(okResult).toEqual({ ok: true });
    const okLine = info.mock.calls.map((c) => String(c[0])).join('\n');
    expect(okLine).toContain('knowledge__search ok');
    expect(okLine).toMatch(/\d+ms/);
    expect(okLine).not.toContain('private-query-ok');
    expect(okLine).not.toContain('secret-token-ok');
    expect(okLine).not.toContain('args=');
  });

  it('waits for the adapter native deadline plus grace instead of the run timeout', async () => {
    mocks.settings.toolTimeoutMs = 100;
    // The adapter enforces its deadline natively (like the shell sandbox does)
    // and reports the known timeout at that point; the outer guard must not
    // fire first and downgrade the outcome to an unknown effect.
    const nativeDeadlineMs = 500;
    const execute = vi.fn(async () => {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, nativeDeadlineMs),
      );
      return { success: false, error: 'command timed out', timedOut: true };
    });
    const pipeline = new ToolExecutionPipeline({
      adapters: [
        {
          server: 'shell',
          canHandle: () => true,
          execute,
          executionDeadlineMs: () => nativeDeadlineMs,
        } as never,
      ],
    });
    const running = pipeline.run(
      invocationFor('shell', 'run', { command: 'sleep 30' }),
    );

    await vi.advanceTimersByTimeAsync(nativeDeadlineMs + 10);
    const result = (await running) as any;

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.resultStatus).toBe('failed');
  });
});
