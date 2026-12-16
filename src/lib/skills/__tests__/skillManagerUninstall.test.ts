/**
 * Uninstall lifecycle (#250): a successful local removal persists the
 * deletion before the refresh runs, a failed removal persists nothing, and a
 * built-in id is never uninstalled. The disk is a stub: these tests are about
 * the manager/store contract, and a Tauri file system is not available here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// zustand's persist middleware attaches `store.persist` only when a storage
// exists; without this stub the whole API is missing in the node test env.
vi.hoisted(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
});

const runtime = vi.hoisted(() => ({
  platform: 'android' as 'android' | 'windows',
}));

vi.mock('@/lib/utils/runtimePlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/utils/runtimePlatform')>()),
  getRuntimePlatform: async () => runtime.platform,
}));

const fs = vi.hoisted(() => ({
  remove: vi.fn(async (_path: string, _options?: unknown) => {}),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  remove: (path: string, options?: unknown) => fs.remove(path, options),
}));

import { SkillManager } from '../SkillManager';
import type { BuiltinSkillSource, Skill } from '../types';
import { readSkillSyncMeta, useSkillStore } from '@/store/skillStore';

const SKILL_MD = `---
name: Work through a folder
description: How to read a folder the user attached, end to end.
---

List first, then read the files you need.
`;

const sources: BuiltinSkillSource[] = [
  { id: 'folder-work', markdown: SKILL_MD },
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
    installedAt: 1_000,
  };
}

interface LoaderStub {
  loadAll: () => Promise<Skill[]>;
  load: (id: string) => Promise<Skill | null>;
  refresh: () => Promise<Skill[]>;
  clearCache: () => void;
}

function withLoader(manager: SkillManager, loader: LoaderStub): SkillManager {
  (manager as unknown as { localLoader: unknown }).localLoader = loader;
  return manager;
}

beforeEach(() => {
  runtime.platform = 'android';
  fs.remove.mockReset();
  fs.remove.mockResolvedValue(undefined);
  useSkillStore.getState().reset();
});

describe('uninstallSkill', () => {
  it('records the deletion before the refresh drops the skill from the list', async () => {
    const disk: Skill[] = [diskSkill('alpha')];
    const seenAtLoad: Array<ReturnType<typeof readSkillSyncMeta>> = [];
    const manager = withLoader(new SkillManager({ builtinSources: sources }), {
      loadAll: async () => {
        seenAtLoad.push(
          readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha'),
        );
        return disk;
      },
      load: async (id) => disk.find((s) => s.id === id) ?? null,
      refresh: async () => disk,
      clearCache: () => {},
    });

    await manager.loadAllSkills();
    expect(useSkillStore.getState().skills.map((s) => s.id)).toContain('alpha');

    // The removal succeeds and the folder is gone from the stub disk.
    fs.remove.mockImplementation(async () => {
      disk.length = 0;
    });

    const ok = await manager.uninstallSkill('alpha');
    expect(ok).toBe(true);
    expect(fs.remove).toHaveBeenCalledWith('/skills/alpha', {
      recursive: true,
    });

    // The refresh's load already saw the tombstone: the deletion is persisted
    // before the refresh runs, not after it.
    expect(seenAtLoad).toHaveLength(2);
    expect(seenAtLoad[0]).toBeUndefined();
    expect(seenAtLoad[1]).toMatchObject({ deletedAt: expect.any(Number) });

    const state = useSkillStore.getState();
    expect(state.skills.map((s) => s.id)).not.toContain('alpha');
    const meta = readSkillSyncMeta(state.syncMeta, 'alpha')!;
    expect(meta.deletedAt).toBeGreaterThan(0);
    expect(meta.updatedAt).toBe(meta.deletedAt);
  });

  it('persists nothing when the removal fails', async () => {
    const disk: Skill[] = [diskSkill('alpha')];
    let loads = 0;
    const manager = withLoader(new SkillManager({ builtinSources: sources }), {
      loadAll: async () => {
        loads += 1;
        return disk;
      },
      load: async (id) => disk.find((s) => s.id === id) ?? null,
      refresh: async () => disk,
      clearCache: () => {},
    });
    await manager.loadAllSkills();
    expect(loads).toBe(1);

    fs.remove.mockRejectedValue(new Error('device busy'));
    const ok = await manager.uninstallSkill('alpha');
    expect(ok).toBe(false);
    // No refresh ran and no tombstone exists: the skill is still there, untouched.
    expect(loads).toBe(1);
    const state = useSkillStore.getState();
    expect(state.skills.map((s) => s.id)).toContain('alpha');
    expect(state.skills.find((s) => s.id === 'alpha')!.enabled).toBe(true);
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toBeUndefined();
  });

  it('refuses a built-in id and its shadowed disk lookalike', async () => {
    const manager = withLoader(new SkillManager({ builtinSources: sources }), {
      loadAll: async () => [diskSkill('folder-work')],
      load: async () => null,
      refresh: async () => [],
      clearCache: () => {},
    });
    await manager.loadAllSkills();
    // The disk copy is shadowed: the id resolves to the application's record.
    expect(
      useSkillStore.getState().skills.find((s) => s.id === 'folder-work')!
        .source,
    ).toBe('builtin');

    const ok = await manager.uninstallSkill('folder-work');
    expect(ok).toBe(false);
    expect(fs.remove).not.toHaveBeenCalled();
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'folder-work'),
    ).toBeUndefined();
  });

  it('keeps the tombstone across a restart and holds a reappeared skill disabled until an explicit enable', async () => {
    const disk: Skill[] = [diskSkill('alpha')];
    const manager = withLoader(new SkillManager({ builtinSources: sources }), {
      loadAll: async () => disk,
      load: async (id) => disk.find((s) => s.id === id) ?? null,
      refresh: async () => disk,
      clearCache: () => {},
    });
    await manager.loadAllSkills();
    fs.remove.mockImplementation(async () => {
      disk.length = 0;
    });
    expect(await manager.uninstallSkill('alpha')).toBe(true);

    const saved = localStorage.getItem('skill-store');
    expect(saved).toBeTruthy();

    // Restart: the process is gone and the store comes back from persisted state.
    useSkillStore.getState().reset();
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha'),
    ).toBeUndefined();
    localStorage.setItem('skill-store', saved ?? '');
    await useSkillStore.persist.rehydrate();
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha'),
    ).toMatchObject({
      deletedAt: expect.any(Number),
    });

    // The user copies the folder back: the refresh sees the skill again, but
    // the retained tombstone keeps it disabled.
    disk.push(diskSkill('alpha'));
    await manager.refresh();
    const reappeared = useSkillStore
      .getState()
      .skills.find((s) => s.id === 'alpha');
    expect(reappeared).toBeDefined();
    expect(reappeared!.enabled).toBe(false);

    // An explicit enable is what clears the tombstone.
    useSkillStore.getState().enableSkill('alpha');
    const enabled = useSkillStore
      .getState()
      .skills.find((s) => s.id === 'alpha')!;
    expect(enabled.enabled).toBe(true);
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')!.deletedAt,
    ).toBeNull();
  });
});
