/**
 * Per-id sync metadata in the skill store (#250): versions that move only
 * on real changes, tombstones that survive a refresh and a restart, built-ins
 * that stay owned by the platform, and ids that are arbitrary strings.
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

import type { Skill } from '@/lib/skills/types';
import { readSkillSyncMeta, useSkillStore } from '../skillStore';

function skill(id: string, over: Partial<Skill> = {}): Skill {
  return {
    id,
    name: id,
    description: `skill ${id}`,
    version: '1.0.0',
    source: 'local',
    status: 'installed',
    path: `/skills/${id}`,
    enabled: true,
    installedAt: 1_000,
    ...over,
  };
}

beforeEach(() => {
  useSkillStore.getState().reset();
});

describe('sync meta version advancement', () => {
  it('records no sync meta for a skill that was never toggled', () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha'),
    ).toBeUndefined();
  });

  it('advances the version only on a real change, strictly monotonically', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      useSkillStore.getState().setSkills([skill('alpha')]);

      // First real change: disable. With no previous version the version is the clock.
      useSkillStore.getState().disableSkill('alpha');
      expect(
        readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')
          ?.updatedAt,
      ).toBe(1_700_000_000_000);

      // Disabling an already-disabled skill is not a change: the version must not move.
      useSkillStore.getState().disableSkill('alpha');
      expect(
        readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')
          ?.updatedAt,
      ).toBe(1_700_000_000_000);

      // Re-enabling inside the same millisecond must still move the version.
      useSkillStore.getState().enableSkill('alpha');
      expect(
        readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')
          ?.updatedAt,
      ).toBe(1_700_000_000_001);

      // Enabling an already-enabled, untombstoned skill is not a change.
      useSkillStore.getState().enableSkill('alpha');
      expect(
        readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')
          ?.updatedAt,
      ).toBe(1_700_000_000_001);

      // Every real flip of a toggle moves the version.
      useSkillStore.getState().toggleSkill('alpha');
      expect(
        readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')
          ?.updatedAt,
      ).toBe(1_700_000_000_002);
      useSkillStore.getState().toggleSkill('alpha');
      expect(
        readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')
          ?.updatedAt,
      ).toBe(1_700_000_000_003);
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps installedAt unchanged across enable, disable and toggle', () => {
    useSkillStore.getState().setSkills([skill('alpha', { installedAt: 42 })]);
    const store = useSkillStore.getState();
    store.disableSkill('alpha');
    store.enableSkill('alpha');
    store.toggleSkill('alpha');
    expect(useSkillStore.getState().skills[0].installedAt).toBe(42);
  });

  it('ignores state changes for an id that is not in the inventory', () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().enableSkill('nope');
    useSkillStore.getState().disableSkill('nope');
    useSkillStore.getState().toggleSkill('nope');
    expect(useSkillStore.getState().syncMeta).toEqual({});
  });
});

describe('tombstones', () => {
  it('records a deletion as a tombstone whose version is the deletion timestamp', () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);
    const state = useSkillStore.getState();
    expect(state.skills[0].enabled).toBe(false);
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toMatchObject({
      updatedAt: 5_000,
      deletedAt: 5_000,
    });
  });

  it('keeps a reappeared skill disabled until an explicit enable clears the tombstone', () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);

    // A refresh puts the folder back (e.g. re-import): the tombstone must win.
    useSkillStore.getState().setSkills([skill('alpha', { enabled: true })]);
    expect(useSkillStore.getState().skills[0].enabled).toBe(false);
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha')?.deletedAt,
    ).toBe(5_000);

    // An explicit enable is what clears it, and it moves the version.
    useSkillStore.getState().enableSkill('alpha');
    const state = useSkillStore.getState();
    expect(state.skills[0].enabled).toBe(true);
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')?.deletedAt).toBeNull();
    expect(
      readSkillSyncMeta(state.syncMeta, 'alpha')?.updatedAt,
    ).toBeGreaterThan(5_000);
  });

  it('never infers a deletion from a skill missing on disk', () => {
    useSkillStore.getState().setSkills([skill('alpha'), skill('beta')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);

    // A refresh without alpha (its folder is gone) must not tombstone beta,
    // and must not prune alpha's retained tombstone either.
    useSkillStore.getState().setSkills([skill('beta')]);
    const syncMeta = useSkillStore.getState().syncMeta;
    expect(readSkillSyncMeta(syncMeta, 'beta')).toBeUndefined();
    expect(readSkillSyncMeta(syncMeta, 'alpha')).toMatchObject({
      deletedAt: 5_000,
    });
  });

  it('strictly distinguishes disabling from deleting', () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().disableSkill('alpha');
    const meta = readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha');
    expect(meta).toBeDefined();
    // Disabled is not deleted: no tombstone appears, and the entry stays in the inventory.
    expect(meta!.deletedAt ?? null).toBeNull();
    expect(useSkillStore.getState().skills.map((s) => s.id)).toEqual(['alpha']);
  });

  it('does not tombstone platform-owned built-ins', () => {
    useSkillStore
      .getState()
      .setSkills([skill('folder-work', { source: 'builtin' })]);
    useSkillStore.getState().recordSkillDeletion('folder-work', 5_000);
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'folder-work'),
    ).toBeUndefined();

    // Even a tombstone that predates the guard cannot switch a built-in off on refresh.
    useSkillStore.setState({
      syncMeta: { 'folder-work': { updatedAt: 1, deletedAt: 5_000 } },
    });
    useSkillStore
      .getState()
      .setSkills([skill('folder-work', { source: 'builtin' })]);
    expect(useSkillStore.getState().skills[0].enabled).toBe(true);
  });
});

describe('arbitrary skill ids', () => {
  it('stores a tombstone under an id like __proto__ without touching the prototype', () => {
    useSkillStore.getState().setSkills([skill('__proto__')]);
    useSkillStore.getState().recordSkillDeletion('__proto__', 5_000);
    const state = useSkillStore.getState();
    expect(state.skills[0].enabled).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(state.syncMeta, '__proto__'),
    ).toBe(true);
    expect(readSkillSyncMeta(state.syncMeta, '__proto__')).toMatchObject({
      deletedAt: 5_000,
    });
    // An unguarded read of an absent id must be undefined, never an inherited property.
    expect(readSkillSyncMeta(state.syncMeta, 'constructor')).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('restart with persisted state', () => {
  it('restores a legacy payload without sync meta', async () => {
    localStorage.setItem(
      'skill-store',
      JSON.stringify({
        state: {
          skills: [{ id: 'legacy', enabled: false, installedAt: 42 }],
          filterOptions: {
            search: '',
            source: 'all',
            status: 'all',
            enabledOnly: false,
          },
        },
        version: 0,
      }),
    );
    await useSkillStore.persist.rehydrate();
    const state = useSkillStore.getState();
    expect(state.skills[0]).toMatchObject({
      id: 'legacy',
      enabled: false,
      installedAt: 42,
    });
    expect(state.syncMeta).toEqual({});
  });

  it('keeps a tombstone and its version across a restart', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);
    const saved = localStorage.getItem('skill-store');
    expect(saved).toBeTruthy();

    useSkillStore.getState().reset();
    expect(
      readSkillSyncMeta(useSkillStore.getState().syncMeta, 'alpha'),
    ).toBeUndefined();
    localStorage.setItem('skill-store', saved ?? '');
    await useSkillStore.persist.rehydrate();

    const state = useSkillStore.getState();
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toMatchObject({
      updatedAt: 5_000,
      deletedAt: 5_000,
    });
  });
});
