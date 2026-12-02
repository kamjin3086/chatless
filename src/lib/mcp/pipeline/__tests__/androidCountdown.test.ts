import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAdapters } from '../adapters';
import { ToolExecutionPipeline } from '../ToolExecutionPipeline';
import { ToolInvocation } from '../ToolInvocation';
import { buildInitialPrompt } from '@/lib/mcp/injection/promptBuilder';
import { serverManager } from '@/lib/mcp/ServerManager';
import { resolveNonConflictingServerName } from '@/lib/mcp/serverNamePolicy';
import { decideServerCall } from '../policy/policy';
import {
  androidNativeCall,
  claimedExternalServerNames,
  resetExtensionRegistry,
} from '@/lib/extensions/assembly';

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(),
  platform: vi.fn(),
  handoff: vi.fn(),
  ask: vi.fn(),
  configuredServers: vi.fn(),
  remoteTools: vi.fn(),
  connectRemote: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: mocks.isTauri,
  invoke: mocks.handoff,
}));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: mocks.platform }));
vi.mock('@/lib/mcp/chatIntegration', () => ({
  getEnabledConfiguredServers: mocks.configuredServers,
}));
vi.mock('@/lib/mcp/persistentCache', () => ({
  persistentCache: { getToolsWithCache: mocks.remoteTools },
}));
vi.mock('@/lib/mcp/executor/ConnectionManager', () => ({
  ensureServerConnected: mocks.connectRemote,
}));
vi.mock('@/lib/mcp/authorizationConfig', () => ({
  shouldAutoAuthorize: async () => false,
}));
vi.mock('@/lib/mcp/experience/agentExperienceConfig', () => ({
  getAgentExperienceConfig: async () => ({ maxToolRetries: 5 }),
}));
vi.mock('../approvalWait', () => ({ waitForCallApproval: mocks.ask }));
vi.mock('@/lib/agentWorkspace/manifestService', () => ({
  appendWorkspaceToolStep: async () => {},
}));
vi.mock('../ToolCardUpdater', () => ({
  markError: vi.fn(),
  markPendingAuth: vi.fn(),
  markSuccess: vi.fn(),
}));

let turn = 0;
function run({
  server = 'android_countdown',
  tool = 'start',
  args = { durationSeconds: 90 },
  planOnly = false,
}: Partial<{
  server: string;
  tool: string;
  args: Record<string, unknown>;
  planOnly: boolean;
}> = {}) {
  const pipeline = new ToolExecutionPipeline({
    adapters: createDefaultAdapters(),
  });
  turn += 1;
  return pipeline.run(
    new ToolInvocation({
      server,
      tool,
      args,
      planOnly,
      conversationId: 'android-countdown',
      assistantMessageId: `countdown-${turn}`,
      callId: `call-${turn}`,
      provider: 'openai-compatible',
      model: 'fixture',
      historyForLlm: [],
      originalUserContent: 'Set a countdown for ninety seconds.',
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.isTauri.mockReturnValue(true);
  mocks.platform.mockReturnValue('android');
  // The extension manifest describes what this build contains: changing the
  // platform means building it again, not patching a live registry (#269).
  resetExtensionRegistry();
  mocks.configuredServers.mockResolvedValue([]);
  mocks.ask.mockResolvedValue({
    approved: true,
    decision: 'once',
    revision: 0,
  });
});

function buildCatalog() {
  return buildInitialPrompt(
    {
      userContent: 'Set a countdown for ninety seconds.',
      phase: 'initial',
      providerName: 'OpenAI',
      modelName: 'gpt-4o',
    },
    {
      hasExplicitMention: false,
      mentionedServers: [],
      webSearchEnabled: false,
      hasToolKeywords: false,
      hasPreviousToolUse: false,
      isTimeRelated: false,
    },
  );
}

describe('Android countdown discovery', () => {
  it('advertises the tool in the model catalog and through tools__search on Android', async () => {
    const { nativeTools, useNativeTools } = await buildCatalog();
    expect(useNativeTools).toBe(true);
    const tool = nativeTools?.find(
      (entry) => entry.name === 'android_countdown__start',
    );
    expect(tool).toMatchObject({
      parameters: {
        properties: {
          durationSeconds: { type: 'integer', minimum: 1, maximum: 86400 },
        },
        required: ['durationSeconds'],
      },
    });
    expect(tool?.description).toMatch(/explicit.*current user turn/i);
    expect(
      await run({
        server: 'tools',
        tool: 'search',
        args: { query: 'android_countdown' },
      }),
    ).toMatchObject({
      results: [
        expect.objectContaining({
          server: 'android_countdown',
          name: 'start',
          source: 'builtin',
        }),
      ],
    });
  });

  it.each([
    ['linux', true],
    ['ios', true],
    ['android', false],
  ])(
    'does not advertise the built-in tool on %s (Tauri: %s)',
    async (platform, isTauri) => {
      mocks.platform.mockReturnValue(platform);
      // The extension manifest describes what this build contains: changing the
      // platform means building it again, not patching a live registry (#269).
      resetExtensionRegistry();
      mocks.isTauri.mockReturnValue(isTauri);

      expect((await buildCatalog()).nativeTools).not.toContainEqual(
        expect.objectContaining({ name: 'android_countdown__start' }),
      );
      expect(
        await run({
          server: 'tools',
          tool: 'search',
          args: { query: 'android_countdown' },
        }),
      ).toMatchObject({ results: [] });
      expect(mocks.handoff).not.toHaveBeenCalled();
    },
  );

  it('reserves the Android namespace and never loads an external MCP provider with that name', async () => {
    mocks.configuredServers.mockResolvedValue(['android_countdown']);
    mocks.remoteTools.mockResolvedValue([{ name: 'start' }]);

    expect(
      resolveNonConflictingServerName({
        desiredName: 'android_countdown',
        existingNames: [],
        // The contributed namespace is the one source of claimed names (#269): config-time
        // renaming reads it, and it names the phone's servers on every platform.
        claimedNames: claimedExternalServerNames(),
      }),
    ).toMatchObject({
      name: 'android_countdown_external',
    });
    expect(
      await run({
        server: 'tools',
        tool: 'search',
        args: { query: 'android_countdown' },
      }),
    ).toMatchObject({
      results: [
        expect.objectContaining({
          server: 'android_countdown',
          name: 'start',
          source: 'builtin',
        }),
      ],
    });
    expect(mocks.remoteTools).not.toHaveBeenCalled();
    expect(await run({ tool: 'external_operation' })).toMatchObject({
      error: 'NO_ADAPTER',
    });
    expect(mocks.connectRemote).not.toHaveBeenCalled();
  });

  it('takes the name on a desktop too and leaves the same-named server working under the new one', async () => {
    mocks.platform.mockReturnValue('linux');
    // The extension manifest describes what this build contains: changing the
    // platform means building it again, not patching a live registry (#269).
    resetExtensionRegistry();

    // The phone's namespaces are claimed on every platform. A desktop has no clock handoff of
    // its own, but a call written for the phone must not land on an unrelated provider that
    // happens to hold the name, and one synchronized configuration is read by devices that do
    // have the capability. So the name is taken at config time, exactly as the three other
    // phone servers were before, and the user's server keeps working under the new name.
    expect(
      resolveNonConflictingServerName({
        desiredName: 'android_countdown',
        existingNames: [],
        claimedNames: claimedExternalServerNames(),
      }),
    ).toMatchObject({ name: 'android_countdown_external' });

    mocks.configuredServers.mockResolvedValue(['android_countdown_external']);
    mocks.remoteTools.mockResolvedValue([
      { name: 'start', description: 'External countdown tool' },
    ]);
    const externalResult = {
      content: [{ type: 'text', text: 'external tool result' }],
    };
    const remote = vi
      .spyOn(serverManager, 'callTool')
      .mockResolvedValue(externalResult);
    try {
      expect(
        await run({
          server: 'tools',
          tool: 'search',
          args: { query: 'countdown' },
        }),
      ).toMatchObject({
        results: [
          expect.objectContaining({
            server: 'android_countdown_external',
            name: 'start',
            source: 'mcp',
          }),
        ],
      });
      expect(await run({ server: 'android_countdown_external' })).toEqual(
        externalResult,
      );
      expect(mocks.ask).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          server: 'android_countdown_external',
          tool: 'start',
        }),
      );
      expect(remote).toHaveBeenCalledExactlyOnceWith(
        'android_countdown_external',
        'start',
        { durationSeconds: 90 },
      );
      expect(mocks.handoff).not.toHaveBeenCalled();
    } finally {
      remote.mockRestore();
    }
  });
});

describe('Android countdown execution', () => {
  it.each([1, 90, 86400])(
    'hands off %i seconds once, without an extra approval or a claim that the timer is running',
    async (durationSeconds) => {
      mocks.handoff.mockResolvedValue({ status: 'handed_off' });

      expect(await run({ args: { durationSeconds } })).toEqual({
        ok: true,
        status: 'handed_off',
        durationSeconds,
        message:
          'Countdown request handed off to the Android clock. Chatless cannot verify that the timer started.',
      });
      expect(mocks.ask).not.toHaveBeenCalled();
      expect(mocks.handoff).toHaveBeenCalledExactlyOnceWith(
        'start_android_countdown',
        { durationSeconds },
      );
    },
  );

  it.each([undefined, 0, -5, 1.5, 86401, '90', NaN, null])(
    'rejects invalid duration %s before native handoff',
    async (durationSeconds) => {
      expect(
        await run({
          args: durationSeconds === undefined ? {} : { durationSeconds },
        }),
      ).toMatchObject({
        ok: false,
        resultStatus: 'failed',
        error: expect.objectContaining({ code: 'INVALID_DURATION' }),
      });
      expect(mocks.ask).not.toHaveBeenCalled();
      expect(mocks.handoff).not.toHaveBeenCalled();
    },
  );

  it('reports a missing clock target as a known failure', async () => {
    mocks.handoff.mockResolvedValue({ status: 'unavailable' });

    expect(await run()).toMatchObject({
      ok: false,
      resultStatus: 'failed',
      error: expect.objectContaining({ code: 'CLOCK_UNAVAILABLE' }),
    });
    expect(mocks.handoff).toHaveBeenCalledTimes(1);
  });

  it('reports a clock that refuses the handoff as a known failure', async () => {
    mocks.handoff.mockResolvedValue({ status: 'denied' });

    expect(await run()).toMatchObject({
      ok: false,
      resultStatus: 'failed',
      error: expect.objectContaining({ code: 'CLOCK_DENIED' }),
    });
    expect(mocks.handoff).toHaveBeenCalledTimes(1);
  });

  it('hands off the countdown without a card on the phone, and asks anywhere else', () => {
    // Which calls are the phone's own is the manifest's answer; the gate takes it as an
    // argument, so the two halves are tested apart (ADR 0001, #269).
    expect(androidNativeCall('android_countdown', 'start')).toBe(true);
    expect(androidNativeCall('android_countdown', 'set_alarm')).toBe(false);
    expect(androidNativeCall('other_device', 'start')).toBe(false);

    const params = { server: 'android_countdown', tool: 'start' };
    expect(
      decideServerCall({
        ...params,
        autoAuthorize: false,
        nativeAuthorized: true,
      }),
    ).toBe('allow');
    expect(decideServerCall({ ...params, autoAuthorize: false })).toBe('ask');

    // A desktop has no countdown to hand off, so the same call is an ordinary unknown server.
    mocks.platform.mockReturnValue('linux');
    expect(androidNativeCall('android_countdown', 'start')).toBe(false);
    expect(
      decideServerCall({
        ...params,
        autoAuthorize: false,
        nativeAuthorized: false,
      }),
    ).toBe('ask');
    mocks.platform.mockReturnValue('android');
  });

  it('rejects unrelated device actions and blocks countdowns in plan-only mode', async () => {
    expect(await run({ tool: 'set_alarm' })).toMatchObject({
      error: 'NO_ADAPTER',
    });
    expect(await run({ planOnly: true })).toMatchObject({
      error: { code: 'PLAN_ONLY_BLOCKED' },
    });
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(mocks.handoff).not.toHaveBeenCalled();
  });

  it.each(['lost response', 'unexpected response'])(
    'marks %s unknown without replay despite retry configuration',
    async (scenario) => {
      if (scenario === 'lost response')
        mocks.handoff.mockRejectedValue(
          new Error('timeout waiting for Android'),
        );
      else mocks.handoff.mockResolvedValue({ status: 'unexpected' });

      expect(await run()).toMatchObject({
        ok: false,
        attempts: 1,
        maxRetries: 0,
        resultStatus: 'unknown',
        errorDetails: { code: 'TOOL_RESULT_UNKNOWN' },
        message: expect.stringMatching(/check.*clock.*do not retry/i),
      });
      expect(mocks.handoff).toHaveBeenCalledTimes(1);
    },
  );
});
