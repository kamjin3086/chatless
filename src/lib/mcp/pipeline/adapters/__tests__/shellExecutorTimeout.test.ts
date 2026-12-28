import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ShellExecutorAdapter } from '../ShellExecutorAdapter';
import { ToolInvocation } from '../../ToolInvocation';
import { TOOL_TIMEOUT_FALLBACK_MS } from '../../toolDeadline';

/**
 * The shell tool's own timeout: an explicit positive `timeout` argument always
 * wins; otherwise the run-settings tool timeout applies, with the 30 minute
 * design fallback when settings cannot provide a finite positive value.
 * Background processes (`start`) stay unbounded by design.
 */
const mocks = vi.hoisted(() => ({
  executed: [] as Array<Record<string, unknown>>,
  started: [] as Array<Record<string, unknown>>,
  settings: {
    maxToolRounds: 50,
    retryEnabled: true,
    maxRetries: 4,
    retryDelayMs: 5000,
    toolTimeoutMs: 60_000,
    autoCompact: true,
    compactThreshold: 80,
  } as Record<string, unknown>,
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

vi.mock('@/lib/skills/sandbox', () => ({
  getProcessSandbox: () => ({
    isAvailable: async () => true,
    checkEnvironment: async () => ({ available: true }),
    execute: async (options: Record<string, unknown>) => {
      mocks.executed.push(options);
      return {
        success: true,
        exitCode: 0,
        stdout: 'ok',
        stderr: '',
        duration: 1,
        status: 'done',
      };
    },
    startManagedProcess: async (options: Record<string, unknown>) => {
      mocks.started.push(options);
      return { executionId: String(options.executionId), pid: 4242 };
    },
    setAllowedWorkingDirs: () => {},
  }),
}));

vi.mock('@/lib/shell/hostPlatform', () => ({
  hostPlatform: async () => 'linux',
}));
vi.mock('@/lib/mcp/experience/agentExperienceConfig', () => ({
  buildWindowsNodeInstallHint: () => '',
  getAgentExperienceConfig: async () => ({}),
}));
vi.mock('@/store/filesystemAllowlistStore', () => ({
  useFilesystemAllowlistStore: {
    getState: () => ({ directories: [], load: async () => {} }),
  },
}));
vi.mock('@/store/conversationAttachmentStore', () => ({
  useConversationAttachmentStore: {
    getState: () => ({ getWorkingDir: () => undefined }),
  },
}));

const invocationFor = (tool: string, args: Record<string, unknown> = {}) =>
  new ToolInvocation({
    provider: 'openai-compatible',
    model: 'gpt-fixture',
    historyForLlm: [],
    originalUserContent: 'question',
    server: 'shell',
    tool,
    args,
    conversationId: 'conv-1',
    assistantMessageId: 'msg-1',
    callId: `call-shell-${tool}-${JSON.stringify(args)}`,
  });

describe('ShellExecutorAdapter timeout resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executed.length = 0;
    mocks.started.length = 0;
    mocks.settings.toolTimeoutMs = 60_000;
  });

  it('passes an explicit positive timeout through to the sandbox', async () => {
    const adapter = new ShellExecutorAdapter();
    const result = await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: 5000 }),
    );
    expect(mocks.executed).toHaveLength(1);
    expect(mocks.executed[0].timeoutMs).toBe(5000);
    expect(result).toMatchObject({ success: true });
  });

  it('falls back to the run-settings tool timeout when no explicit timeout is given', async () => {
    const adapter = new ShellExecutorAdapter();
    await adapter.execute(invocationFor('run', { command: 'echo hi' }));
    expect(mocks.executed[0].timeoutMs).toBe(60_000);
  });

  it('clamps explicit timeouts to safe integers and falls back for non-numbers', async () => {
    const adapter = new ShellExecutorAdapter();
    // 0 and negatives clamp to the 1ms floor; a huge value clamps to 24h.
    await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: 0 }),
    );
    await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: -3 }),
    );
    await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: 1e12 }),
    );
    // Values that are not finite numbers fall through to the run settings.
    await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: Number.NaN }),
    );
    await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: 'fast' }),
    );
    await adapter.execute(
      invocationFor('run', { command: 'echo hi', timeout: null }),
    );
    expect(mocks.executed.map((call) => call.timeoutMs)).toEqual([
      60_000,
      60_000,
      24 * 60 * 60 * 1000,
      60_000,
      60_000,
      60_000,
    ]);
  });

  it('uses the 30 minute design fallback when run settings carry no finite positive timeout', async () => {
    mocks.settings.toolTimeoutMs = 0;
    const adapter = new ShellExecutorAdapter();
    await adapter.execute(invocationFor('run', { command: 'echo hi' }));
    expect(mocks.executed[0].timeoutMs).toBe(TOOL_TIMEOUT_FALLBACK_MS);
    expect(TOOL_TIMEOUT_FALLBACK_MS).toBe(30 * 60 * 1000);
  });

  it('reports the resolved deadline for run but no native deadline for other shell tools', async () => {
    const adapter = new ShellExecutorAdapter();
    await expect(
      adapter.executionDeadlineMs!(
        invocationFor('run', { command: 'echo hi', timeout: 5000 }),
      ),
    ).resolves.toBe(5000);
    await expect(
      adapter.executionDeadlineMs!(
        invocationFor('run', { command: 'echo hi' }),
      ),
    ).resolves.toBe(60_000);
    await expect(
      adapter.executionDeadlineMs!(invocationFor('logs', { executionId: 'x' })),
    ).resolves.toBeUndefined();
  });

  it('keeps background start outliveable: start never waits on the execution deadline', async () => {
    const adapter = new ShellExecutorAdapter();
    const result = (await adapter.execute(
      invocationFor('start', { command: 'pnpm dev' }),
    )) as any;
    expect(mocks.started).toHaveLength(1);
    expect(mocks.executed).toHaveLength(0);
    expect(result).toMatchObject({ ok: true, executionId: expect.any(String) });
    expect(result.message).toMatch(/background/i);
  });
});
