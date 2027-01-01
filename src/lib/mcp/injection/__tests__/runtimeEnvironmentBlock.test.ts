import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInitialPrompt } from '../promptBuilder';
import { SkillManager } from '@/lib/skills/SkillManager';
import { useSkillStore } from '@/store/skillStore';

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
