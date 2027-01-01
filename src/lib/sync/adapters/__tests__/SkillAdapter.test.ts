/**
 * SkillAdapter lifecycle (#250): one inventory enumeration that includes
 * absent tombstones, no clock fallback while enumerating, remote records that
 * persist their version and origin without ever touching installedAt, and a
 * local device id as the origin for records that carry none.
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
import { readSkillSyncMeta, useSkillStore } from '@/store/skillStore';
import { createSkillAdapter, type SkillSyncItem } from '../SkillAdapter';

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

describe('getLocalItems', () => {
  it('enumerates live skills and absent tombstones, each exactly once', async () => {
    useSkillStore
      .getState()
      .setSkills([
        skill('alpha', { installedAt: 1_000 }),
        skill('beta', { installedAt: 2_000 }),
      ]);
    const store = useSkillStore.getState();
    store.recordSkillDeletion('alpha', 5_000);
    // The refresh drops alpha from the inventory; the tombstone stays behind.
    store.removeSkill('alpha');

    const items = await createSkillAdapter().getLocalItems();
    expect(items.map((i) => i.id).sort()).toEqual(['alpha', 'beta']);

    const alpha = items.find((i) => i.id === 'alpha')!;
    expect(alpha.enabled).toBe(false);
    expect(alpha.deleted_at).toBe(5_000);
    expect(alpha.updated_at).toBe(5_000);

    const beta = items.find((i) => i.id === 'beta')!;
    expect(beta.enabled).toBe(true);
    expect(beta.deleted_at).toBeNull();
    expect(beta.updated_at).toBe(2_000);
  });

  it('emits enabled:false for a tombstoned record even while the inventory still says enabled', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.setState({
      syncMeta: { alpha: { updatedAt: 5_000, deletedAt: 5_000 } },
    });

    const items = await createSkillAdapter().getLocalItems();
    expect(items.filter((i) => i.id === 'alpha')).toHaveLength(1);
    expect(items[0]).toMatchObject({
      enabled: false,
      deleted_at: 5_000,
      updated_at: 5_000,
    });
  });

  it('hides bundled skills and shadowed tombstones even after rehydration', async () => {
    const store = useSkillStore.getState();
    store.setSkills([skill('folder-work'), skill('alpha')]);
    store.recordSkillDeletion('folder-work', 5_000);
    store.recordSkillDeletion('alpha', 6_000);
    store.setSkills([
      skill('folder-work', { source: 'builtin' }),
      skill('beta'),
    ]);
    const adapter = createSkillAdapter();
    const check = async () => {
      expect(useSkillStore.getState().syncMeta['folder-work'].deletedAt).toBe(
        5_000,
      );
      expect((await adapter.getLocalItems()).map((item) => item.id)).toEqual([
        'beta',
        'alpha',
      ]);
      expect(await adapter.getLocalItem('folder-work')).toBeNull();
      expect(await adapter.localItemExists('folder-work')).toBe(false);
      expect(await adapter.localItemExists('beta')).toBe(true);
      expect(await adapter.getLocalItem('alpha')).toMatchObject({
        deleted_at: 6_000,
      });
    };
    await check();
    const saved = localStorage.getItem('skill-store')!;
    store.reset();
    localStorage.setItem('skill-store', saved);
    await useSkillStore.persist.rehydrate();
    await check();
  });

  it('never reads the clock while enumerating', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(999_999_999_999);
    try {
      useSkillStore
        .getState()
        .setSkills([skill('alpha', { installedAt: undefined })]);
      const items = await createSkillAdapter().getLocalItems();
      // No sync meta and no install time: the version is 0, never the clock.
      expect(items[0].updated_at).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('getLocalItem', () => {
  it('mirrors the inventory, including absent tombstones', async () => {
    useSkillStore
      .getState()
      .setSkills([
        skill('alpha', { installedAt: 1_000 }),
        skill('beta', { installedAt: 2_000 }),
      ]);
    const store = useSkillStore.getState();
    store.recordSkillDeletion('alpha', 5_000);
    store.removeSkill('alpha');

    const adapter = createSkillAdapter();
    const items = await adapter.getLocalItems();
    expect(await adapter.getLocalItem('alpha')).toEqual(
      items.find((i) => i.id === 'alpha'),
    );
    expect(await adapter.getLocalItem('beta')).toEqual(
      items.find((i) => i.id === 'beta'),
    );
    expect(await adapter.getLocalItem('gamma')).toBeNull();
  });

  it('localItemExists means installed in the inventory, not tombstoned', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    const store = useSkillStore.getState();
    store.recordSkillDeletion('alpha', 5_000);
    store.removeSkill('alpha');

    const adapter = createSkillAdapter();
    expect(await adapter.localItemExists('alpha')).toBe(false);
    expect(await adapter.localItemExists('gamma')).toBe(false);
  });
});

describe('applying remote records', () => {
  it('persists the remote version and origin without touching installedAt', async () => {
    useSkillStore
      .getState()
      .setSkills([skill('alpha', { installedAt: 1_000 })]);
    const adapter = createSkillAdapter('dev-local');
    const item: SkillSyncItem = {
      id: 'alpha',
      enabled: false,
      installedAt: 777,
      updated_at: 8_000,
      deleted_at: null,
      updated_by_device_id: 'dev-peer',
    };

    await adapter.updateLocalItem('alpha', item, 'dev-local');
    const state = useSkillStore.getState();
    expect(state.skills[0].enabled).toBe(false);
    // The peer's installedAt is ignored: the install time is a local fact.
    expect(state.skills[0].installedAt).toBe(1_000);
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toEqual({
      updatedAt: 8_000,
      deletedAt: null,
      updatedByDeviceId: 'dev-peer',
    });
  });

  it('lets a live remote record supersede a retained tombstone', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);

    await createSkillAdapter().updateLocalItem(
      'alpha',
      {
        id: 'alpha',
        enabled: true,
        updated_at: 9_000,
        updated_by_device_id: 'dev-peer',
      },
      'dev-local',
    );
    const state = useSkillStore.getState();
    expect(state.skills[0].enabled).toBe(true);
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toMatchObject({
      updatedAt: 9_000,
      deletedAt: null,
      updatedByDeviceId: 'dev-peer',
    });
  });

  it('does not apply a remote record for a skill this device does not have', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    await createSkillAdapter().createLocalItem(
      { id: 'gamma', enabled: true, updated_at: 9_000 },
      'dev-local',
    );
    const state = useSkillStore.getState();
    // No file installed, no inventory entry, no sync meta for the stranger.
    expect(state.skills.map((s) => s.id)).toEqual(['alpha']);
    expect(readSkillSyncMeta(state.syncMeta, 'gamma')).toBeUndefined();
  });
});

describe('applying remote deletions', () => {
  it('records the deletion timestamp as the version and keeps the peer as origin', async () => {
    useSkillStore
      .getState()
      .setSkills([skill('alpha', { installedAt: 1_000 })]);
    await createSkillAdapter('dev-local').deleteLocalItem(
      'alpha',
      6_000,
      'dev-peer',
    );

    const state = useSkillStore.getState();
    // Disabled, but the files are untouched and the record stays in the inventory.
    expect(state.skills[0].enabled).toBe(false);
    expect(state.skills[0].path).toBe('/skills/alpha');
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toEqual({
      updatedAt: 6_000,
      deletedAt: 6_000,
      updatedByDeviceId: 'dev-peer',
    });
  });

  it('re-applies a remote deletion to an absent tombstone without inventing inventory', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);
    useSkillStore.getState().removeSkill('alpha');

    await createSkillAdapter().deleteLocalItem('alpha', 6_000, 'dev-peer');
    const state = useSkillStore.getState();
    expect(state.skills).toEqual([]);
    expect(readSkillSyncMeta(state.syncMeta, 'alpha')).toMatchObject({
      updatedAt: 6_000,
      deletedAt: 6_000,
      updatedByDeviceId: 'dev-peer',
    });
  });

  it('ignores a remote deletion for a skill this device never knew', async () => {
    await createSkillAdapter().deleteLocalItem('never-seen', 6_000, 'dev-peer');
    expect(useSkillStore.getState().syncMeta).toEqual({});
  });

  it('never tombstones a platform-owned built-in', async () => {
    useSkillStore
      .getState()
      .setSkills([skill('folder-work', { source: 'builtin' })]);
    await createSkillAdapter().deleteLocalItem(
      'folder-work',
      6_000,
      'dev-peer',
    );

    const state = useSkillStore.getState();
    expect(state.skills[0].enabled).toBe(true);
    expect(readSkillSyncMeta(state.syncMeta, 'folder-work')).toBeUndefined();
  });
});

describe('origin device', () => {
  it('stamps the local device for records without an origin and keeps a recorded remote origin', async () => {
    useSkillStore
      .getState()
      .setSkills([
        skill('alpha', { installedAt: 1_000 }),
        skill('beta', { installedAt: 2_000 }),
      ]);
    const adapter = createSkillAdapter('dev-local');

    let items = await adapter.getLocalItems();
    expect(items.find((i) => i.id === 'alpha')!.updated_by_device_id).toBe(
      'dev-local',
    );

    await adapter.updateLocalItem(
      'beta',
      {
        id: 'beta',
        enabled: true,
        updated_at: 8_000,
        updated_by_device_id: 'dev-peer',
      },
      'dev-local',
    );
    items = await adapter.getLocalItems();
    expect(items.find((i) => i.id === 'beta')!.updated_by_device_id).toBe(
      'dev-peer',
    );

    // A local change re-attributes the record to this device.
    useSkillStore.getState().disableSkill('beta');
    items = await adapter.getLocalItems();
    expect(items.find((i) => i.id === 'beta')!.updated_by_device_id).toBe(
      'dev-local',
    );

    // Without a device id the origin stays null.
    const anon = createSkillAdapter();
    items = await anon.getLocalItems();
    expect(
      items.find((i) => i.id === 'alpha')!.updated_by_device_id,
    ).toBeNull();
  });

  it('advances past installation and keeps one deletion version even within a clock tick', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const store = useSkillStore.getState();
      const adapter = createSkillAdapter('local');
      store.setSkills([skill('alpha')]);
      store.disableSkill('alpha');
      expect((await adapter.getLocalItem('alpha'))?.updated_at).toBe(1_001);
      store.recordSkillDeletion('alpha', 1_000);
      expect(await adapter.getLocalItem('alpha')).toMatchObject({
        updated_at: 1_002,
        deleted_at: 1_002,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('does not mint a new version when an equal-time peer wins the tie', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);
    const adapter = createSkillAdapter('a');
    await adapter.deleteLocalItem('alpha', 5_000, 'z');
    expect(await adapter.getLocalItem('alpha')).toMatchObject({
      updated_at: 5_000,
      deleted_at: 5_000,
      updated_by_device_id: 'z',
    });
  });

  it('ignores stale remote results after a local change during sync', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    const adapter = createSkillAdapter('local');
    useSkillStore.getState().recordSkillDeletion('alpha', 5_000);
    await adapter.updateLocalItem(
      'alpha',
      { id: 'alpha', updated_at: 4_000, enabled: true },
      'local',
    );
    expect((await adapter.getLocalItem('alpha'))?.deleted_at).toBe(5_000);
    useSkillStore.getState().enableSkill('alpha');
    await adapter.deleteLocalItem('alpha', 5_000, 'peer');
    expect((await adapter.getLocalItem('alpha'))?.enabled).toBe(true);
  });

  it('re-reads the store on every call instead of a stale snapshot', async () => {
    useSkillStore.getState().setSkills([skill('alpha')]);
    const adapter = createSkillAdapter();

    await adapter.deleteLocalItem('alpha', 6_000, 'dev-peer');
    // The user re-enables right away: the next enumeration must see the latest state.
    useSkillStore.getState().enableSkill('alpha');
    const items = await adapter.getLocalItems();
    expect(items[0].enabled).toBe(true);
    expect(items[0].deleted_at).toBeNull();
  });
});
