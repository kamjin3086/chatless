import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInitialPrompt } from '../promptBuilder';
import { SkillManager } from '@/lib/skills/SkillManager';
import { useSkillStore } from '@/store/skillStore';
import { useScriptGrantStore } from '@/store/scriptGrantStore';

const mocks = vi.hoisted(() => ({
  isTauri: vi.fn(),
  platform: vi.fn(),
  configuredServers: vi.fn(),
  remoteTools: vi.fn(),
  connectRemote: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  isTauri: mocks.isTauri,
}));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: mocks.platform }));
vi.mock('@/lib/skills', () => ({
  getSkillManager: () =>
    Object.assign(new SkillManager({ autoCheckUpdates: false }), {
      localLoader: { loadAll: async () => [] },
    }),
}));
vi.mock('@/lib/mcp/chatIntegration', () => ({
  getEnabledConfiguredServers: mocks.configuredServers,
}));
vi.mock('@/lib/mcp/persistentCache', () => ({
  persistentCache: { getToolsWithCache: mocks.remoteTools },
}));
vi.mock('@/lib/mcp/executor/ConnectionManager', () => ({
  ensureServerConnected: mocks.connectRemote,
}));

async function runtimeBlock(userAgent?: string) {
  if (userAgent) vi.stubGlobal('navigator', { userAgent });
  const { systemMessages } = await buildInitialPrompt(
    {
      userContent: 'Look in my Downloads folder.',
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
  const block = (systemMessages as Array<{ id: string; content: string }>).find(
    (b) => b.id === 'runtime-environment',
  );
  expect(
    block,
    'the runtime environment block is always injected',
  ).toBeTruthy();
  return block!.content;
}

beforeEach(() => {
  useSkillStore.getState().reset();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  mocks.isTauri.mockReturnValue(true);
  mocks.configuredServers.mockResolvedValue([]);
  mocks.remoteTools.mockResolvedValue([]);
  mocks.connectRemote.mockResolvedValue(true);
});

describe('contextual built-ins and web consent', () => {
  it.each(['native', 'prompt', 'disabled'] as const)(
    'matches the eligible %s catalog',
    async (strategy) => {
      mocks.platform.mockReturnValue('android');
      const protocol = (
        await import('../../agentLoop/resolveAgentToolCapability')
      ).decideProtocol('openai-compatible', 'Qwen', {
        strategy,
        scope: 'provider',
      });
      const { useWebSearchStore } = await import('@/store/webSearchStore');
      const before = useWebSearchStore.getState();
      const scripts = useScriptGrantStore.getState();
      try {
        useWebSearchStore.setState({
          initialized: true,
          modeChosen: true,
          mode: 'prefer',
          isWebSearchEnabled: true,
        });
        useScriptGrantStore.setState({
          initialized: true,
          globalEnabled: true,
        });
        const build = (
          userContent: string,
          webSearchEnabled = false,
          planOnly = false,
        ) =>
          buildInitialPrompt(
            {
              userContent,
              protocol,
              phase: 'initial',
              conversationId: 'test',
              planOnly,
            },
            {
              hasExplicitMention: false,
              mentionedServers: [],
              webSearchEnabled,
              webSearchMode: 'prefer',
              hasToolKeywords: false,
              hasPreviousToolUse: false,
              isTimeRelated: false,
            },
          );
        const plain = await build('hello');
        expect(plain.nativeTools?.some((t) => t.name.startsWith('web__'))).toBe(
          false,
        );
        expect(
          plain.systemMessages.some((b) => b.id === 'web-search-policy'),
        ).toBe(false);
        const full = await build(
          'Run a JavaScript script to calculate this.',
          true,
        );
        const body = (r: typeof full) =>
          r.systemMessages.find((b) => b.id === 'builtin:android-scripting')
            ?.content;
        if (strategy === 'disabled') {
          expect(body(full)).toBeUndefined();
          expect(
            full.systemMessages.some((b) => b.id === 'web-search-policy'),
          ).toBe(false);
          return;
        }
        expect(body(plain)).toContain('The last expression');
        expect(body(plain)).not.toContain('workspace.readText');
        expect(body(full)).toContain('workspace.readText');
        expect(
          body(
            await build(
              'Run a JavaScript script to calculate this.',
              false,
              true,
            ),
          ),
        ).toBeUndefined();
        expect(
          full.systemMessages.find((b) => b.id === 'web-search-policy')
            ?.content,
        ).toContain('Prefer public sources');
      } finally {
        useWebSearchStore.setState(before);
        useScriptGrantStore.setState(scripts);
      }
    },
  );
});

describe('the runtime environment block', () => {
  it('says Android on the phone, and says nothing about shells', async () => {
    mocks.platform.mockReturnValue('android');
    const content = await runtimeBlock();

    expect(content).toContain('[Runtime environment - Android (binding)]');
    expect(content).toContain('Android phone or tablet');
    expect(content).toContain('do not call shell__run');
    expect(content).toContain('Use the built-in Android skills proactively');
    expect(content).toContain('skill__guide');
    expect(content).not.toContain('Shell:');
    expect(content).not.toContain('Common commands:');
    expect(content).not.toContain('fs__mkdir');
  });

  it('keeps telling a desktop Linux which shell to pass', async () => {
    mocks.platform.mockReturnValue('linux');
    const content = await runtimeBlock();

    expect(content).toContain('[Runtime environment - Linux (binding)]');
    expect(content).toContain('Shell: shell__run uses shell: "bash"');
    expect(content).not.toContain('Common commands:');
    expect(content).toContain('stdin is closed');
    expect(content).toContain('Prefer fs__mkdir over a shell command');
  });
});

describe('platform-specific capabilities on the phone', () => {
  it.each(['prompt', 'disabled'] as const)(
    'uses the pinned %s track even when the static table disagrees',
    async (strategy) => {
      mocks.platform.mockReturnValue('android');
      const protocol = (
        await import('../../agentLoop/resolveAgentToolCapability')
      ).decideProtocol('openai-compatible', 'Qwen4-35B-A3B', {
        strategy,
        scope: 'provider',
      });
      const result = await buildInitialPrompt(
        {
          userContent: 'Fibonacci',
          phase: 'initial',
          providerName: 'OpenAI',
          modelName: 'gpt-4o',
          protocol,
        },
        {
          hasExplicitMention: false,
          mentionedServers: [],
          webSearchEnabled: true,
          hasToolKeywords: true,
          hasPreviousToolUse: false,
          isTimeRelated: false,
        },
      );
      const ids = result.systemMessages.map((block) => block.id);
      expect(result.useNativeTools).toBe(false);
      if (strategy === 'disabled') {
        expect(result.nativeTools).toEqual([]);
        for (const id of [
          'tool-channel',
          'web-search-policy',
          'capabilities',
          'skill-index',
        ])
          expect(ids).not.toContain(id);
      } else {
        expect(ids).toContain('tool-channel');
        const raw = [
          '<tool_call>',
          '<function=use_mcp_tool>',
          '<parameter=server_name>',
          'skill',
          '</parameter>',
          '<parameter=tool_name>',
          'guide',
          '</parameter>',
          '<parameter=arguments>',
          '{"id": "android-scripting"}',
          '</parameter>',
          '</function>',
          '</tool_call>',
        ].join('\n');
        expect(raw.length).toBe(207);
        const { decodeTextCall } = await import(
          '@/lib/llm/adapters/decodeTextCall'
        );
        expect(decodeTextCall(raw, result.nativeTools ?? [])).toEqual([
          { server: 'skill', tool: 'guide', args: { id: 'android-scripting' } },
        ]);
      }
    },
  );
  it.each([true, false])(
    'uses the current independent network grant (%s) with search off',
    async (network) => {
      mocks.platform.mockReturnValue('android');
      const before = useScriptGrantStore.getState();
      try {
        useScriptGrantStore.setState({
          initialized: true,
          globalEnabled: true,
          globalNetworkEnabled: network,
        });
        const { systemMessages, nativeTools } = await buildInitialPrompt(
          {
            conversationId: 'phone',
            userContent: 'Check live data.',
            phase: 'initial',
            protocol: (
              await import('../../agentLoop/resolveAgentToolCapability')
            ).decideProtocol('openai-compatible', 'Qwen4-35B-A3B', {
              strategy: 'auto',
              scope: 'auto',
            }),
            providerName: 'custom-local-service',
            modelName: 'Qwen4-35B-A3B',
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
        const text = systemMessages.map((block) => block.content).join('\n');
        expect(text).toContain('Web search is not available');
        expect(text).not.toContain('<use_mcp_tool>');
        expect(nativeTools?.map((tool) => tool.name)).toContain('skill__guide');
        expect(text).toContain('Script execution is enabled');
        expect(
          nativeTools?.filter((tool) => tool.name === 'script__run'),
        ).toMatchObject([
          { parameters: { properties: { source: { type: 'string' } } } },
        ]);
        expect(text).toContain(
          network
            ? 'Script network access is enabled'
            : 'Script network access is not enabled',
        );
      } finally {
        useScriptGrantStore.setState(before);
      }
    },
  );

  it('never advertises desktop fs or shell in the Android capabilities line', async () => {
    mocks.platform.mockReturnValue('android');
    const { systemMessages } = await buildInitialPrompt(
      {
        userContent: 'Look in my Downloads folder.',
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
    const capabilities = (
      systemMessages as Array<{ id: string; content: string }>
    ).find((block) => block.id === 'capabilities');
    expect(capabilities?.content || '').not.toMatch(/\bfs\b/);
    expect(capabilities?.content || '').not.toMatch(/\bshell\b/);
    expect(capabilities?.content || '').toContain('script');
  });
});

describe('Android prompt keeps desktop-only guidance out', () => {
  it('selects distinct Android and Linux contracts without a standalone Git tutorial', async () => {
    const build = async (platformName: 'android' | 'linux') => {
      mocks.platform.mockReturnValue(platformName);
      return buildInitialPrompt(
        {
          userContent: '帮我整理下载目录',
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
    };
    const android = await build('android');
    const androidBlocks = android.systemMessages as Array<{
      id: string;
      content: string;
    }>;
    expect(androidBlocks.find((b) => b.id === 'git-guidance')).toBeUndefined();
    expect(
      androidBlocks.find((b) => b.id === 'capabilities')?.content || '',
    ).not.toMatch(/\bfs\b|\bshell\b/);
    expect(
      androidBlocks.find((b) => b.id === 'agent-contract')?.content || '',
    ).toContain("user's Android phone");
    expect(
      androidBlocks.find((b) => b.id === 'agent-contract')?.content || '',
    ).not.toContain("user's desktop");

    const desktop = await build('linux');
    const desktopBlocks = desktop.systemMessages as Array<{
      id: string;
      content: string;
    }>;
    expect(desktopBlocks.find((b) => b.id === 'git-guidance')).toBeUndefined();
    expect(
      desktopBlocks.find((b) => b.id === 'capabilities')?.content || '',
    ).toContain('fs');
    expect(
      desktopBlocks.find((b) => b.id === 'agent-contract')?.content || '',
    ).toContain("user's desktop");
  });
});
