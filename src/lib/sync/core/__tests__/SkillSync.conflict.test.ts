/** #250: two real sync managers share an in-memory WebDAV transport.
 * Only the filesystem, disk scan and transport are simulated. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SkillManager } from '@/lib/skills/SkillManager';
import type { Skill } from '@/lib/skills/types';
import { createSkillAdapter } from '@/lib/sync/adapters/SkillAdapter';
import { useSkillStore } from '@/store/skillStore';
import { createSyncManager, type SyncManager } from '../SyncManager';
import type { SyncDoc } from '../SyncAdapter';
import type { SyncTransport } from '../SyncTransport';
import type { SyncMetadataFile, SyncResult } from '../types';

/** A device's installed folders (skill id -> folder path) and what remove() took. */
interface FakeDisk {
  installed: Map<string, string>;
  removed: string[];
}

/**
 * The Tauri filesystem, replaced by a per-device Map. `uninstallSkill` is the
 * only code under test that reaches for it, and its `remove()` only deletes
 * from the Map the fixture has installed as the active device's disk.
 */
const fakeTauriFs = vi.hoisted(() => {
  // Each device's persisted state is simulated by activate/capture, not a shared browser store.
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
  const holder: { disk: null | FakeDisk } = { disk: null };
  return {
    holder,
    remove: async (path: string) => {
      const disk = holder.disk;
      if (!disk) {
        throw new Error('SkillSync fixture: no fake filesystem installed');
      }
      for (const [id, folder] of disk.installed) {
        if (folder === path) {
          disk.installed.delete(id);
          break;
        }
      }
      disk.removed.push(path);
    },
  };
});

vi.mock('@tauri-apps/plugin-fs', () => fakeTauriFs);

const SKILLS_PATH = 'skills/data';

interface Device {
  id: string;
  /** The store snapshot this device holds while it is the active device. */
  skills: Skill[];
  syncMeta: ReturnType<typeof useSkillStore.getState>['syncMeta'];
  disk: FakeDisk;
  manager: SkillManager;
  sync: SyncManager;
}

interface FakeRemote {
  transport: SyncTransport;
  metadataFile(): SyncMetadataFile | null;
  body(skillId: string): SyncDoc | null;
  /** Body writes so far - an absent device must never add one. */
  bodyWriteCount(): number;
}

function installedSkill(id: string, installedAt: number): Skill {
  return {
    id,
    name: id,
    description: `installed ${id}`,
    version: '1.0.0',
    source: 'local',
    status: 'installed',
    path: `/appdata/skills/${id}`,
    enabled: true,
    installedAt,
  };
}

/**
 * The shared remote: one in-memory WebDAV both devices talk to, with the same
 * compare-and-swap ETag discipline the real transport enforces, so a stale
 * write fails the same way it would against the server.
 */
function createFakeRemote(): FakeRemote {
  let version = 0;
  let bodyWrites = 0;
  const metadataFiles = new Map<
    string,
    { data: SyncMetadataFile; etag: string }
  >();
  const bodies = new Map<string, { data: SyncDoc; etag: string }>();

  const transport = {
    type: 'fake-webdav',
    displayName: 'In-memory WebDAV',
    checkConnection: async () => true,
    ensureDirectory: async () => {},
    getMetadata: async (path: string) => {
      const entry = metadataFiles.get(path);
      return {
        data: entry ? structuredClone(entry.data) : null,
        etag: entry?.etag,
      };
    },
    putMetadata: async (
      path: string,
      data: SyncMetadataFile,
      etag: string | null,
    ) => {
      const current = metadataFiles.get(path);
      if (etag === null ? current !== undefined : etag !== current?.etag) {
        throw new Error('412 Precondition Failed');
      }
      metadataFiles.set(path, {
        data: structuredClone(data),
        etag: `m${++version}`,
      });
    },
    getItem: async (path: string) => {
      const entry = bodies.get(path);
      return {
        data: entry ? structuredClone(entry.data) : null,
        etag: entry?.etag,
      };
    },
    putItem: async (path: string, data: SyncDoc, etag: string | null) => {
      const current = bodies.get(path);
      if (etag === null ? current !== undefined : etag !== current?.etag) {
        throw new Error('412 Precondition Failed');
      }
      bodyWrites += 1;
      bodies.set(path, { data: structuredClone(data), etag: `b${++version}` });
    },
  };

  return {
    transport: transport as unknown as SyncTransport,
    metadataFile: () => {
      const entry = metadataFiles.get(`${SKILLS_PATH}/metadata.json`);
      return entry ? structuredClone(entry.data) : null;
    },
    body: (skillId: string) => {
      const entry = bodies.get(`${SKILLS_PATH}/${skillId}.json`);
      return entry ? structuredClone(entry.data) : null;
    },
    bodyWriteCount: () => bodyWrites,
  };
}

function skillsOnDisk(catalog: Map<string, Skill>, disk: FakeDisk): Skill[] {
  return [...disk.installed.keys()].map((skillId) => ({
    ...catalog.get(skillId)!,
  }));
}

function createDevice(id: string, remote: FakeRemote, seeds: Skill[]): Device {
  const catalog = new Map(seeds.map((seed) => [seed.id, seed]));
  const disk: FakeDisk = {
    installed: new Map(
      seeds.filter((s) => s.path).map((s) => [s.id, s.path as string]),
    ),
    removed: [],
  };

  const manager = new SkillManager({ builtinSources: [] });
  // The disk is a stub: these tests are about sync conflicts, and the real
  // loader would reach for a Tauri filesystem that does not exist here. The
  // stub is what makes the `refresh()` inside uninstallSkill a simulated
  // rescan of the device's fake folders.
  (manager as unknown as { localLoader: unknown }).localLoader = {
    loadAll: async () => skillsOnDisk(catalog, disk),
    load: async (skillId: string) =>
      skillsOnDisk(catalog, disk).find((s) => s.id === skillId) ?? null,
    refresh: async () => skillsOnDisk(catalog, disk),
    clearCache: () => {},
  };

  const adapter = createSkillAdapter(id);
  const sync = createSyncManager(id, remote.transport);
  sync.registerAdapter(adapter);

  return {
    id,
    skills: structuredClone(seeds),
    syncMeta: {},
    disk,
    manager,
    sync,
  };
}

/**
 * The store is a module singleton: a device becomes "the" store state while
 * its operations run, and its snapshot is written back afterwards. That is how
 * two devices coexist in one process without either adapter knowing.
 */
function activate(device: Device): void {
  fakeTauriFs.holder.disk = device.disk;
  useSkillStore.setState(
    structuredClone({ skills: device.skills, syncMeta: device.syncMeta }),
  );
}

function capture(device: Device): void {
  const { skills, syncMeta } = useSkillStore.getState();
  device.skills = structuredClone(skills);
  device.syncMeta = structuredClone(syncMeta);
}

function syncSkills(device: Device): Promise<SyncResult> {
  return device.sync.syncDataType('skills', 'both');
}

function skillOn(device: Device, id: string): Skill | undefined {
  return device.skills.find((skill) => skill.id === id);
}

function expectClean(...results: SyncResult[]): void {
  for (const result of results) {
    expect(result.errors).toEqual([]);
  }
}

beforeEach(() => {
  useSkillStore.getState().reset();
  fakeTauriFs.holder.disk = null;
});

describe('skill conflict repair across simulated devices', () => {
  it('control: an installed skill seeds the remote and an untouched peer converges on it', async () => {
    const remote = createFakeRemote();
    const a = createDevice('device-a', remote, [
      installedSkill('note-taker', 2000),
    ]);
    const b = createDevice('device-b', remote, [
      installedSkill('note-taker', 2000),
    ]);

    activate(a);
    const firstResult = await syncSkills(a);
    capture(a);
    activate(b);
    const secondResult = await syncSkills(b);
    capture(b);

    expectClean(firstResult, secondResult);
    expect(skillOn(a, 'note-taker')?.enabled).toBe(true);
    expect(skillOn(b, 'note-taker')?.enabled).toBe(true);
    expect(remote.body('note-taker')?.enabled).toBe(true);
  });

  it('control: uninstallSkill removes the folder through the mocked filesystem and drops the skill from the store', async () => {
    const remote = createFakeRemote();
    const a = createDevice('device-a', remote, [
      installedSkill('note-taker', 2000),
    ]);

    activate(a);
    const removed = await a.manager.uninstallSkill('note-taker');
    capture(a);

    expect(removed).toBe(true);
    expect(a.disk.removed).toEqual(['/appdata/skills/note-taker']);
    expect(a.disk.installed.has('note-taker')).toBe(false);
    expect(skillOn(a, 'note-taker')).toBeUndefined();
    // Local uninstall does not itself trigger a sync.
    expect(remote.metadataFile()).toBeNull();
  });

  it("an explicit disable disables the untouched peer and survives the disabling device's own sync", async () => {
    const remote = createFakeRemote();
    const a = createDevice('device-a', remote, [
      installedSkill('note-taker', 2000),
    ]);
    const b = createDevice('device-b', remote, [
      installedSkill('note-taker', 2000),
    ]);

    activate(a);
    await syncSkills(a);
    capture(a);
    activate(b);
    await syncSkills(b);
    capture(b);

    activate(a);
    a.manager.disableSkill('note-taker');
    const aResult = await syncSkills(a);
    capture(a);

    // The pull half of this sync must not undo the local switch.
    expect(skillOn(a, 'note-taker')?.enabled).toBe(false);

    activate(b);
    const bResult = await syncSkills(b);
    capture(b);

    // The untouched peer converges on the disable; its files stay put.
    expect(skillOn(b, 'note-taker')?.enabled).toBe(false);
    expect(b.disk.installed.has('note-taker')).toBe(true);
    expect(remote.body('note-taker')?.enabled).toBe(false);

    expectClean(aResult, bResult);
  });

  it('an uninstall on one device disables the skill on the untouched peer - never uninstalls or installs files there', async () => {
    const remote = createFakeRemote();
    const a = createDevice('device-a', remote, [
      installedSkill('note-taker', 2000),
    ]);
    const b = createDevice('device-b', remote, [
      installedSkill('note-taker', 2000),
    ]);

    activate(a);
    await syncSkills(a);
    capture(a);
    activate(b);
    await syncSkills(b);
    capture(b);

    activate(a);
    expect(await a.manager.uninstallSkill('note-taker')).toBe(true);
    expect(a.disk.removed).toEqual(['/appdata/skills/note-taker']);
    const aResult = await syncSkills(a);
    capture(a);

    // The uninstalling device stays uninstalled.
    expect(skillOn(a, 'note-taker')).toBeUndefined();

    activate(b);
    const bResult = await syncSkills(b);
    capture(b);

    // The untouched peer still has the skill - a remote uninstall is a
    // disable there, not a deletion - and the skill is off.
    const peerCopy = skillOn(b, 'note-taker');
    expect(peerCopy).toBeDefined();
    expect(peerCopy?.enabled).toBe(false);
    // No peer file deletion, and the remote no longer claims the skill is live.
    expect(b.disk.installed.has('note-taker')).toBe(true);
    expect(remote.body('note-taker')?.enabled).toBe(false);

    expectClean(aResult, bResult);
  });

  it('the uninstall state converges under repeated bidirectional sync, and an explicit re-enable wins', async () => {
    const remote = createFakeRemote();
    const a = createDevice('device-a', remote, [
      installedSkill('note-taker', 2000),
    ]);
    const b = createDevice('device-b', remote, [
      installedSkill('note-taker', 2000),
    ]);

    activate(a);
    await syncSkills(a);
    capture(a);
    activate(b);
    await syncSkills(b);
    capture(b);

    activate(a);
    expect(await a.manager.uninstallSkill('note-taker')).toBe(true);
    // Capture the uninstall before the loop re-activates the device: an
    // un-captured store change would be overwritten by the stale snapshot.
    capture(a);

    const results: SyncResult[] = [];
    // Two full rounds in both directions: the state must not flip back and
    // forth between the tombstone and the peer's stale copy.
    for (let round = 0; round < 2; round++) {
      activate(a);
      results.push(await syncSkills(a));
      capture(a);
      activate(b);
      results.push(await syncSkills(b));
      capture(b);
      expect(skillOn(a, 'note-taker')).toBeUndefined();
      expect(skillOn(b, 'note-taker')?.enabled).toBe(false);
      expect(b.disk.installed.has('note-taker')).toBe(true);
    }
    expect(remote.body('note-taker')?.enabled).toBe(false);

    // An explicit re-enable on the peer beats the uninstall record.
    activate(b);
    b.manager.enableSkill('note-taker');
    results.push(await syncSkills(b));
    capture(b);
    activate(a);
    results.push(await syncSkills(a));
    capture(a);

    expect(skillOn(b, 'note-taker')?.enabled).toBe(true);
    expect(remote.body('note-taker')?.enabled).toBe(true);
    // The device that uninstalled stays uninstalled: a remote update never
    // installs files on a device where the skill is absent.
    expect(skillOn(a, 'note-taker')).toBeUndefined();
    expect(a.disk.installed.size).toBe(0);

    expectClean(...results);
  });

  it('control: a device that never had the skill installs nothing from the remote', async () => {
    const remote = createFakeRemote();
    const a = createDevice('device-a', remote, [
      installedSkill('note-taker', 2000),
    ]);
    const b = createDevice('device-b', remote, [
      installedSkill('note-taker', 2000),
    ]);

    activate(a);
    expect(await a.manager.uninstallSkill('note-taker')).toBe(true);
    await syncSkills(a);
    capture(a);
    activate(b);
    await syncSkills(b);
    capture(b);

    const c = createDevice('device-c', remote, []);
    activate(c);
    const writesBefore = remote.bodyWriteCount();
    const cResult = await syncSkills(c);
    capture(c);

    expectClean(cResult);
    expect(skillOn(c, 'note-taker')).toBeUndefined();
    expect(c.disk.installed.size).toBe(0);
    // The remote carries the skill (or its uninstall record) either way; an
    // absent device must neither create the skill nor write anything back.
    expect(remote.bodyWriteCount()).toBe(writesBefore);
  });
});
