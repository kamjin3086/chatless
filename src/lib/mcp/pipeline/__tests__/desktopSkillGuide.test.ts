/**
 * The desktop built-in skills as the model meets them: `skill__list` narrows by query and
 * `skill__guide` returns the procedure. The manager here is real, on the manifest that ships
 * and an empty disk, so a guide that is empty, swapped or platform-leaking fails here rather
 * than in a chat. The guide strings themselves are never mocked or copied into the test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillUnifiedAdapter } from '../adapters/SkillUnifiedAdapter';
import {
  getSkillManager,
  resetSkillManager,
  type SkillManager,
} from '@/lib/skills/SkillManager';
import { BUILTIN_SKILL_SOURCES } from '@/lib/skills/builtin';
import { useSkillStore } from '@/store/skillStore';

const runtime = vi.hoisted(() => ({
  platform: 'linux' as 'linux' | 'android',
}));

vi.mock('@tauri-apps/plugin-fs', () => ({ remove: vi.fn() }));

vi.mock('@/lib/utils/runtimePlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/utils/runtimePlatform')>()),
  getRuntimePlatform: async () => runtime.platform,
}));

/** The disk holds nothing: any skill the adapter answers with came from the bundle. */
function withEmptyDisk(manager: SkillManager): SkillManager {
  (manager as unknown as { localLoader: unknown }).localLoader = {
    loadAll: async () => [],
    load: async () => null,
    refresh: async () => [],
    clearCache: () => {},
  };
  return manager;
}

const adapter = new SkillUnifiedAdapter();
const call = (tool: string, args: Record<string, unknown>) =>
  adapter.execute({ server: 'skill', tool, args } as never);

function shippingMarkdown(id: string): string {
  const source = BUILTIN_SKILL_SOURCES.find((s) => s.id === id);
  expect(source, `${id} is not in the shipping manifest`).toBeDefined();
  return source!.markdown;
}

beforeEach(() => {
  runtime.platform = 'linux';
  useSkillStore.getState().reset();
  resetSkillManager();
});

describe('desktop built-in skills through list and guide', () => {
  it('on Linux, a query finds each desktop skill and its guide is its own procedure', async () => {
    withEmptyDisk(getSkillManager());

    const gitList = (await call('list', { query: 'git' })) as {
      total: number;
      skills: { id: string; name: string; description: string }[];
    };
    expect(gitList.skills.map((s) => s.id)).toEqual(['chatless-desktop-git']);
    expect(gitList.skills[0].name).toBeTruthy();
    expect(gitList.skills[0].description).toBeTruthy();

    const shellList = (await call('list', { query: 'shell' })) as {
      total: number;
      skills: { id: string; name: string; description: string }[];
    };
    expect(shellList.skills.map((s) => s.id)).toEqual([
      'chatless-desktop-shell',
    ]);

    const git = (await call('guide', {
      id: gitList.skills[0].id,
    })) as { source?: string; enabled?: boolean; content?: string };
    const shell = (await call('guide', {
      id: shellList.skills[0].id,
    })) as { source?: string; enabled?: boolean; content?: string };

    expect(git.source).toBe('builtin');
    expect(git.enabled).toBe(true);
    expect(git.content).toBe(shippingMarkdown('chatless-desktop-git'));
    expect(git.content).toMatch(/git status --short/);
    expect(git.content).toMatch(/git commit/);

    expect(shell.source).toBe('builtin');
    expect(shell.enabled).toBe(true);
    expect(shell.content).toBe(shippingMarkdown('chatless-desktop-shell'));
    expect(shell.content).toMatch(/shell__run/);
    expect(shell.content).toMatch(/shell__start/);
    expect(shell.content).toMatch(/bash on macOS or Linux/);

    expect(git.content).not.toBe(shell.content);
    expect(git.content!.length).toBeGreaterThan(0);
    expect(shell.content!.length).toBeGreaterThan(0);
  });

  it('on a clean Android, the desktop skills are not listed and their guides are not found', async () => {
    runtime.platform = 'android';
    withEmptyDisk(getSkillManager());

    const list = (await call('list', {})) as {
      skills: { id: string }[];
    };
    expect(list.skills.map((s) => s.id)).not.toContain('chatless-desktop-git');
    expect(list.skills.map((s) => s.id)).not.toContain(
      'chatless-desktop-shell',
    );

    for (const id of ['chatless-desktop-git', 'chatless-desktop-shell']) {
      const guide = (await call('guide', { id })) as {
        error?: string;
        id?: string;
      };
      expect(guide.error).toBe('Skill not found');
      expect(guide.id).toBe(id);
    }
  });
});
