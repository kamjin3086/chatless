/** Real platform composition, fixed input and isolated skill inventory. */
import { SkillManager } from '@/lib/skills/SkillManager';
import { useSkillStore } from '@/store/skillStore';
import { useToolLoadRequestStore } from '@/store/toolLoadRequestStore';
import type { Skill } from '@/lib/skills/types';
import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { buildInitialPrompt } from '@/lib/mcp/injection/promptBuilder';

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  manager: vi.fn(),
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
vi.mock('@/lib/mcp/chatIntegration', () => ({
  getEnabledConfiguredServers: mocks.configuredServers,
}));
vi.mock('@/lib/mcp/persistentCache', () => ({
  persistentCache: { getToolsWithCache: mocks.remoteTools },
}));
vi.mock('@/lib/mcp/executor/ConnectionManager', () => ({
  ensureServerConnected: mocks.connectRemote,
}));

vi.mock('@/lib/skills', () => ({
  getSkillManager: mocks.manager,
}));
vi.mock('@/lib/llm/types/tool-capability', async (original) => ({
  ...(await original<typeof import('@/lib/llm/types/tool-capability')>()),
  resolveToolTrack: mocks.track,
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  mocks.isTauri.mockReturnValue(true);
  mocks.configuredServers.mockResolvedValue([]);
  mocks.remoteTools.mockResolvedValue([]);
  mocks.connectRemote.mockResolvedValue(true);

  vi.stubGlobal('navigator', { userAgent: 'fixture' });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-31T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const desktops: RuntimePlatform[] = ['linux', 'macos', 'windows'];

async function compose(
  platform: RuntimePlatform,
  track: string,
  installed: number,
  unavailable = false,
) {
  useToolLoadRequestStore.getState().reset();
  useSkillStore.getState().reset();
  mocks.platform.mockReturnValue(platform);
  mocks.track.mockReturnValue(track);
  const manager = new SkillManager({ autoCheckUpdates: false });
  const disk = Array.from(
    { length: installed },
    (_, i): Skill => ({
      id: 'user-' + i,
      name: 'User workflow ' + i,
      description: 'Test workflow for the user library. '.repeat(4),
      source: 'local',
      version: '1.0',
      status: 'installed',
      enabled: true,
    }),
  );
  Object.assign(manager, { localLoader: { loadAll: async () => disk } });
  mocks.manager.mockReturnValue(manager);
  if (unavailable)
    vi.spyOn(manager, 'getEnabledSkills').mockImplementation(() => {
      throw new Error('index unavailable');
    });
  const observed = vi.spyOn(manager, 'buildSkillIndexView');
  const { systemMessages, nativeTools, useNativeTools } =
    await buildInitialPrompt(
      {
        userContent: 'Look in my Downloads folder.',
        phase: 'initial',
        providerName: 'OpenAI',
        modelName: 'gpt-4o',
        explicitSkillIds: installed ? ['user-0'] : [],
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

  expect(observed).toHaveBeenCalledTimes(1);
  const view = await observed.mock.results[0].value;
  expect(view.entries.length).toBe(
    unavailable
      ? 0
      : installed +
          (platform === 'android' ? 3 : platform === 'unknown' ? 0 : 2),
  );
  expect(useNativeTools).toBe(track === 'native');
  const blocks = systemMessages as Array<{ id: string; content: string }>;
  const tools = useNativeTools ? (nativeTools ?? []) : [];
  const indexed = track !== 'disabled' && !!view.availabilityLine;
  expect(blocks.some((block) => block.id === 'skill-availability')).toBe(
    indexed,
  );
  expect(blocks.some((block) => block.id === 'skills-index')).toBe(
    indexed && !!view.indexText,
  );
  expect(
    tools
      .filter((tool) => tool.name.startsWith('skill__'))
      .map((tool) => tool.name)
      .sort(),
  ).toEqual(
    track === 'native' && indexed
      ? [
          'skill__get_template',
          'skill__guide',
          'skill__list',
          'skill__list_resources',
        ]
      : [],
  );
  if (track === 'prompt' && indexed) {
    for (const id of ['capabilities', 'tool-channel']) {
      const matches = blocks.filter((block) => block.id === id);
      expect(matches).toHaveLength(1);
      // The summary caps the list at three; the protocol must name every server.
      if (id === 'tool-channel' || desktops.includes(platform)) {
        expect(matches[0].content).toMatch(/\bskill\b/);
      }
    }
  }

  const content = (id: string) =>
    blocks.find((b) => b.id === id)?.content ?? '';
  expect(content('skills-requested').includes('user-0')).toBe(
    indexed && installed > 0,
  );
  if (installed >= 10) {
    expect(view.rung).toBe(installed === 10 ? 'names' : 'none');
    if (!view.indexText)
      expect(content('skill-availability')).toContain('skill__list');
    expect(content('runtime-environment')).toContain('chatless-desktop-git');
    expect(content('runtime-environment')).toContain('chatless-desktop-shell');
  }
  const runtime = content('runtime-environment');
  const contract = content('agent-contract');
  expect(blocks.some((b) => b.id === 'git-guidance')).toBe(false);
  expect(runtime).not.toContain('Common commands:');
  expect(runtime.includes('skill__guide')).toBe(
    indexed && platform !== 'unknown',
  );
  if (desktops.includes(platform)) {
    expect(runtime).toContain('stdin is closed');
    expect(runtime).toContain(platform === 'windows' ? 'powershell' : 'bash');
    expect(contract).toContain('background');
    expect(content('skills-index')).not.toContain('android-file-work');
    if (indexed) expect(runtime).toContain('Git');
  } else if (platform === 'android') {
    expect(runtime).toContain('no shell');
    expect(contract).toContain('Android phone');
    expect(content('skills-index')).not.toContain('chatless-desktop-');
    expect(tools.some((t) => /^(fs|shell)__/.test(t.name))).toBe(false);
  } else {
    expect(contract).not.toContain("user's desktop");
    expect(runtime).toContain('platform is unknown');
  }
  if (process.env.DESKTOP_SKILL_AUDIT === '1' && !unavailable) {
    const messages = blocks.map((b) => b.content);
    console.log(
      [
        platform,
        track,
        installed,
        JSON.stringify(messages).length,
        JSON.stringify(tools).length,
        JSON.stringify({ messages, tools }).length,
        view.rung,
      ].join('|'),
    );
  }
}

it('keeps matching guides reachable when descriptions and then names overflow', async () => {
  await compose('linux', 'native', 10);
  await compose('linux', 'prompt', 80);
});

it('keeps first-action constraints without promising an unavailable guide', async () => {
  await compose('windows', 'native', 0, true);
  await compose('android', 'prompt', 0, true);
});

it.each([...desktops, 'android', 'unknown'] as const)(
  'assembles usable platform guidance for %s',
  async (platform) => {
    for (const track of ['native', 'prompt', 'disabled']) {
      for (const count of [0, 1]) await compose(platform, track, count);
    }
  },
);
