/**
 * What a revoked folder does to the next step (#269).
 *
 * The phone's groups declare `stickyWhenLoaded: false`, and `contribution.test.ts` asserts
 * the flag. A flag is not the behaviour: the thing the user can see is that taking a folder's
 * access away in settings stops the model being offered those tools at the next message, so
 * that a discovery hit from earlier in the chat cannot keep handing back tools whose data is
 * gone. That is an injection question, so it is answered here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useToolLoadRequestStore } from '@/store/toolLoadRequestStore';
import { resetExtensionRegistry } from '@/lib/extensions/assembly';

const mount = vi.hoisted(() => ({
  folders: true,
  document: false,
  photos: false,
}));

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'android' }));
vi.mock('@/lib/documents/android/androidAuthorizedRoots', () => ({
  hasAndroidAuthorizedFolders: async () => mount.folders,
}));
vi.mock('@/lib/documents/android/androidDocumentAttachment', () => ({
  hasAndroidDocumentAttachment: async () => mount.document,
}));
vi.mock('@/lib/android/androidPhotoBatch', () => ({
  hasAndroidPhotoBatchSelection: async () => mount.photos,
}));
vi.mock('@/store/conversationAttachmentStore', () => ({
  useConversationAttachmentStore: {
    getState: () => ({ getKnowledgeBase: () => undefined }),
  },
}));
vi.mock('@/store/webSearchStore', () => ({
  useWebSearchStore: { getState: () => ({ isWebSearchEnabled: false }) },
}));
vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      getDbManager: () => ({ select: async () => [{ n: '0' }] }),
    }),
  },
}));

import { buildNativeToolDefinitions } from '../promptBuilder';

const Conversation = 'c1';

async function toolNames(): Promise<string[]> {
  const tools = await buildNativeToolDefinitions({
    servers: [],
    includeWebSearch: false,
    conversationId: Conversation,
  } as never);
  return tools.map((t) => t.name);
}

const of = (names: string[], server: string) =>
  names.filter((n) => n.startsWith(`${server}__`));

describe('the phone tools follow what the chat holds (#269)', () => {
  beforeEach(() => {
    mount.folders = true;
    mount.document = false;
    mount.photos = false;
    useToolLoadRequestStore.getState().reset(Conversation);
    resetExtensionRegistry();
  });

  it('offers the folder tools while a folder is authorized', async () => {
    const names = await toolNames();
    expect(of(names, 'android_directory').length).toBeGreaterThan(0);
    // The other phone capabilities answer for their own data, not for folders.
    expect(of(names, 'android_photos')).toEqual([]);
    expect(of(names, 'android_document')).toEqual([]);
  });

  it('takes the folder tools back the step after the access is gone', async () => {
    expect(of(await toolNames(), 'android_directory').length).toBeGreaterThan(
      0,
    );
    // A discovery hit from earlier in the chat is history, and history does not
    // resurrect a capability whose data left: that is what `stickyWhenLoaded: false` buys.
    useToolLoadRequestStore
      .getState()
      .requestLoad('android_directory', Conversation);
    mount.folders = false;
    const names = await toolNames();
    expect(of(names, 'android_directory')).toEqual([]);
    expect(names).toContain('tools__search'); // discovery is never platform-gated
  });

  it('offers the photo and document tools only for the batch this chat holds', async () => {
    expect(of(await toolNames(), 'android_photos')).toEqual([]);
    mount.photos = true;
    expect(of(await toolNames(), 'android_photos')).toEqual([
      'android_photos__group',
    ]);
    mount.document = true;
    expect(of(await toolNames(), 'android_document').length).toBeGreaterThan(0);
    mount.photos = false;
    expect(of(await toolNames(), 'android_photos')).toEqual([]);
  });

  it('keeps the countdown available with nothing attached, because it needs nothing', async () => {
    mount.folders = false;
    const names = await toolNames();
    expect(of(names, 'android_countdown')).toEqual([
      'android_countdown__start',
    ]);
  });
});
