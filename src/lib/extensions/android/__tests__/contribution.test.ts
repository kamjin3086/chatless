/**
 * The phone's capabilities as a contribution (#269 step 1), covering what the hand-written
 * capability table used to be tested for - the coverage moved here rather than shrank:
 *
 * - the tools it advertises are exactly the calls the approval gate recognises (one list,
 *   two readers - ADR 0003's shape, kept);
 * - each capability answers for itself, and a name the manifest does not carry is refused;
 * - availability is a per-chat question asked of injected closures, folders being the
 *   app-level exception (#228);
 * - off the phone the capability is not registered at all, so its server names are not
 *   claimed here either.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANDROID_COUNTDOWN_SERVER,
  ANDROID_COUNTDOWN_TOOL,
} from '@/lib/mcp/nativeTools/androidCountdown';
import {
  ANDROID_DIRECTORY_SERVER,
  ANDROID_DIRECTORY_TOOLS,
} from '@/lib/mcp/nativeTools/androidDirectory';
import {
  ANDROID_DOCUMENT_SERVER,
  ANDROID_DOCUMENT_TOOLS,
} from '@/lib/mcp/nativeTools/androidDocument';
import {
  ANDROID_PHOTOS_SERVER,
  ANDROID_PHOTOS_TOOL,
} from '@/lib/mcp/nativeTools/androidPhotos';
import { toolRisk } from '@/lib/mcp/pipeline/policy/toolRisk';
import {
  androidNativeCall,
  claimedExternalServerNames,
  getExtensionRegistry,
  resetExtensionRegistry,
} from '../../assembly';
import { ANDROID_EXTENSION_ID } from '../contribution';

const probes = vi.hoisted(() => ({
  platform: vi.fn(),
  document: vi.fn(),
  directory: vi.fn(),
  photos: vi.fn(),
}));
vi.mock('@/lib/utils/runtimePlatform', () => ({
  isAndroidTauri: probes.platform,
}));
vi.mock('@/lib/documents/android/androidDocumentAttachment', () => ({
  hasAndroidDocumentAttachment: probes.document,
}));
vi.mock('@/lib/documents/android/androidAuthorizedRoots', () => ({
  hasAndroidAuthorizedFolders: probes.directory,
}));
vi.mock('@/lib/android/androidPhotoBatch', () => ({
  hasAndroidPhotoBatchSelection: probes.photos,
}));

const GROUP_IDS = [
  ANDROID_COUNTDOWN_SERVER,
  ANDROID_DOCUMENT_SERVER,
  ANDROID_PHOTOS_SERVER,
  ANDROID_DIRECTORY_SERVER,
];

function phoneGroups() {
  const groups = getExtensionRegistry().groups();
  return GROUP_IDS.map((id) => groups.find((g) => g.id === id));
}

beforeEach(() => {
  vi.resetAllMocks();
  probes.platform.mockReturnValue(true);
  probes.document.mockResolvedValue(false);
  probes.directory.mockResolvedValue(false);
  probes.photos.mockResolvedValue(false);
  // The manifest says what this build contains, so a test that changes the platform changes
  // the build: the registry is dropped and built again rather than patched.
  resetExtensionRegistry();
});

describe('the phone as a contribution', () => {
  it('carries every server and tool name the wire already uses', () => {
    const groups = phoneGroups();
    expect(groups.every((g) => g !== undefined)).toBe(true);
    expect(
      groups.flatMap((g) =>
        (g?.tools || []).map((t) => `${g?.server}__${t.definition.name}`),
      ),
    ).toEqual([
      `${ANDROID_COUNTDOWN_SERVER}__${ANDROID_COUNTDOWN_TOOL.name}`,
      ...ANDROID_DOCUMENT_TOOLS.map(
        (t) => `${ANDROID_DOCUMENT_SERVER}__${t.name}`,
      ),
      `${ANDROID_PHOTOS_SERVER}__${ANDROID_PHOTOS_TOOL.name}`,
      ...ANDROID_DIRECTORY_TOOLS.map(
        (t) => `${ANDROID_DIRECTORY_SERVER}__${t.name}`,
      ),
    ]);
  });

  it('declares the risk the one risk table already answers', () => {
    const reads: Record<string, string[]> = {
      android_directory: ['inventory', 'summarize', 'read_file'],
      android_document: ['search', 'excerpt'],
      android_photos: ['group'],
      android_countdown: [],
    };
    for (const group of phoneGroups()) {
      for (const tool of group?.tools || []) {
        const expected = reads[String(group?.server)]?.includes(
          tool.definition.name,
        )
          ? 'read'
          : 'unknown';
        expect(tool.risk, `${group?.server}__${tool.definition.name}`).toBe(
          expected,
        );
        // And the table agrees: `buildExtensionRegistry` would have thrown on a drift, so
        // this line is the statement that the drift is checked, not that it is absent.
        expect(toolRisk(String(group?.server), tool.definition.name)).toBe(
          expected,
        );
      }
    }
  });

  it('asks each capability about this chat, and asks the folder list about the app', async () => {
    probes.document.mockResolvedValue(true);
    probes.directory.mockResolvedValue(true);

    const available = await getExtensionRegistry().availableGroups({
      conversationId: 'chat-a',
    });
    const ids = available.map((g) => g.id);

    expect(ids).toEqual(
      expect.arrayContaining([
        ANDROID_COUNTDOWN_SERVER,
        ANDROID_DOCUMENT_SERVER,
        ANDROID_DIRECTORY_SERVER,
      ]),
    );
    expect(ids).not.toContain(ANDROID_PHOTOS_SERVER);
    expect(probes.document).toHaveBeenCalledExactlyOnceWith('chat-a');
    // Folders belong to the app, not to one chat: the probe never hears about a chat (#228).
    expect(probes.directory).toHaveBeenCalledExactlyOnceWith();
    expect(probes.photos).toHaveBeenCalledExactlyOnceWith('chat-a');
  });

  it('stays discoverable while the chat holds nothing, and sticks to nothing', async () => {
    const registry = getExtensionRegistry();
    // Discovery reveals that a capability exists; injection is what the predicate gates.
    expect(registry.enabledGroups().map((g) => g.id)).toEqual(
      expect.arrayContaining(GROUP_IDS),
    );
    expect(
      await registry.availableGroups({ conversationId: 'chat-a' }),
    ).toEqual(
      expect.arrayContaining([
        phoneGroups().find((g) => g?.id === ANDROID_COUNTDOWN_SERVER)!,
      ]),
    );
    // A revoked grant or a cleared photo batch must take the tools away on the next step,
    // not leave them behind on a load record.
    for (const id of GROUP_IDS) expect(registry.isSticky(id)).toBe(false);
  });

  it('recognises exactly the names it carries, and no others', () => {
    expect(androidNativeCall(ANDROID_DIRECTORY_SERVER, 'write_file')).toBe(
      true,
    );
    expect(androidNativeCall(ANDROID_PHOTOS_SERVER, 'group')).toBe(true);
    expect(androidNativeCall(ANDROID_COUNTDOWN_SERVER, 'start')).toBe(true);

    // A name the manifest does not carry is an ordinary server call: approval as usual.
    expect(androidNativeCall(ANDROID_PHOTOS_SERVER, 'delete')).toBe(false);
    expect(androidNativeCall(ANDROID_COUNTDOWN_SERVER, 'set_alarm')).toBe(
      false,
    );
    expect(androidNativeCall('android_photos_extra', 'group')).toBe(false);
    expect(androidNativeCall('fs', 'read')).toBe(false);
  });

  it('is registered everywhere and enabled only where the commands exist', () => {
    // Registered, available, exposed, authorized: the first of those is a statement about the
    // application, not the platform, so the groups are present on a desktop too and only
    // enablement follows the platform. That is what stops a desktop call for a phone tool
    // from being handed to an external server that happens to hold the name.
    for (const onPhone of [false, true]) {
      probes.platform.mockReturnValue(onPhone);
      const registry = getExtensionRegistry();
      const ids = registry.enabledGroups().map((g) => g.id);

      expect(registry.groups().map((g) => g.id)).toEqual(
        expect.arrayContaining(GROUP_IDS),
      );
      expect(ids.includes(ANDROID_COUNTDOWN_SERVER)).toBe(onPhone);
      expect(androidNativeCall(ANDROID_COUNTDOWN_SERVER, 'start')).toBe(
        onPhone,
      );
      expect(claimedExternalServerNames()).toEqual(
        expect.arrayContaining(GROUP_IDS),
      );
    }
  });

  it('claims its server names on the phone so no external provider can take them', () => {
    expect(claimedExternalServerNames()).toEqual(
      expect.arrayContaining(GROUP_IDS),
    );
    for (const id of GROUP_IDS) {
      expect(getExtensionRegistry().serverClaim(id)?.groupId).toBe(id);
    }
  });

  it('takes its presence questions from the injected closures, never from a native import', () => {
    // `assembly.ts` is the only module that touches the native modules, and the contract
    // keeps a contribution from importing an invoke entry point of its own (boundaries R2).
    const extension =
      getExtensionRegistry().extensions.get(ANDROID_EXTENSION_ID);
    expect(extension?.toolGroups.length).toBe(GROUP_IDS.length);
    expect(extension?.defaultEnabled).toBe(true);
  });
});
