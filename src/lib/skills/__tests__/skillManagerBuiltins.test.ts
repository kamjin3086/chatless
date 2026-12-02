/**
 * What the manager guarantees about built-in skills (#269 step 3): they arrive whether or
 * not the disk works, they win a name collision, and nothing switches them off. The rules
 * live here rather than in each caller because the callers are five - the prompt index,
 * `skill__list`, `skill__guide`, the settings drawer and the `/` panel - and a rule repeated
 * five times is four chances to drift.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillManager } from '../SkillManager';
import type { BuiltinSkillSource, Skill } from '../types';
import { useSkillStore } from '@/store/skillStore';

const runtime = vi.hoisted(() => ({
  platform: 'android' as 'android' | 'windows',
}));

vi.mock('@/lib/utils/runtimePlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/utils/runtimePlatform')>()),
  getRuntimePlatform: async () => runtime.platform,
}));

const SKILL_MD = `---
name: Work through a folder
description: How to read a folder the user attached, end to end.
---

List first, then read the files you need.
`;

const sources: BuiltinSkillSource[] = [
  { id: 'folder-work', markdown: SKILL_MD },
  { id: 'photo-work', platforms: ['android'], markdown: SKILL_MD },
];

function diskSkill(id: string): Skill {
  return {
    id,
    name: id,
    description: `installed ${id}`,
    version: '1.0.0',
    source: 'local',
    status: 'installed',
    path: `/skills/${id}`,
    enabled: true,
  };
}

/** The disk is a stub: these tests are about the merge, and a Tauri file system is not available here. */
function withDisk(manager: SkillManager, disk: Skill[]): SkillManager {
  (manager as unknown as { localLoader: unknown }).localLoader = {
    loadAll: async () => disk,
    load: async (id: string) => disk.find((s) => s.id === id) ?? null,
    refresh: async () => disk,
    clearCache: () => {},
  };
  return manager;
}

function manager(disk: Skill[] = []): SkillManager {
  return withDisk(new SkillManager({ builtinSources: sources }), disk);
}

beforeEach(() => {
  runtime.platform = 'android';
  useSkillStore.getState().reset();
});

describe('built-in skills in the manager', () => {
  it('are there even when the disk has nothing', async () => {
    const skills = await manager().loadAllSkills();
    expect(skills.map((s) => s.id)).toEqual(['folder-work', 'photo-work']);
    expect(skills.every((s) => s.source === 'builtin' && s.enabled)).toBe(true);
  });

  it('win a name collision with an installed skill', async () => {
    const skills = await manager([
      diskSkill('folder-work'),
      diskSkill('docx'),
    ]).loadAllSkills();
    const folderWork = skills.find((s) => s.id === 'folder-work')!;
    expect(folderWork.source).toBe('builtin');
    // The shadowed one is off the list - the id resolves to the application's record
    // everywhere else, so keeping two answers would only move the confusion.
    expect(skills.map((s) => s.id)).toEqual([
      'folder-work',
      'photo-work',
      'docx',
    ]);
  });

  it('are not switched off by a stale persisted state', async () => {
    useSkillStore.setState({
      skills: [
        {
          id: 'folder-work',
          enabled: false,
          installedAt: 1,
        } as unknown as Skill,
      ],
    });
    const skills = await manager().loadAllSkills();
    expect(skills.find((s) => s.id === 'folder-work')!.enabled).toBe(true);
  });

  it('follow the platform the runtime reports', async () => {
    runtime.platform = 'windows';
    expect((await manager().loadAllSkills()).map((s) => s.id)).toEqual([
      'folder-work',
    ]);
  });

  it('are readable before anything is loaded', async () => {
    // `skill__guide` may be the first thing to ask, and a built-in skill does not depend on a
    // directory being there.
    const skill = await manager().getSkill('photo-work');
    expect(skill?.source).toBe('builtin');
    expect(skill?.skillMdContent).toContain('List first');
  });

  it('take no enable, disable or toggle, while installed skills still do', async () => {
    const m = manager([diskSkill('docx')]);
    await m.loadAllSkills();
    const enabled = () =>
      useSkillStore.getState().skills.find((s) => s.id === 'folder-work')!
        .enabled;

    m.disableSkill('folder-work');
    expect(enabled()).toBe(true);
    m.toggleSkill('folder-work');
    expect(enabled()).toBe(true);

    m.disableSkill('docx');
    expect(
      useSkillStore.getState().skills.find((s) => s.id === 'docx')!.enabled,
    ).toBe(false);
  });

  it('cannot be installed over', async () => {
    // Remote catalog is off, which is the same answer for the wrong reason; the guard is what
    // is being pinned: the name belongs to the application.
    expect(await manager().installSkill('folder-work')).toBe(false);
  });
});
