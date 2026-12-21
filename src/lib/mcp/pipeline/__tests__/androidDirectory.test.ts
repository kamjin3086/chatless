import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildInitialPrompt } from '@/lib/mcp/injection/promptBuilder';
import { createDefaultAdapters } from '../adapters';
import { ToolExecutionPipeline } from '../ToolExecutionPipeline';
import { ToolInvocation } from '../ToolInvocation';
import { resetExtensionRegistry } from '@/lib/extensions/assembly';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  platform: vi.fn(),
  ask: vi.fn(),
  connectRemote: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', async (original) => ({
  ...(await original<typeof import('@tauri-apps/api/core')>()),
  invoke: mocks.invoke,
  isTauri: () => true,
}));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: mocks.platform }));
vi.mock('@/lib/mcp/chatIntegration', () => ({
  getEnabledConfiguredServers: async () => [],
}));
vi.mock('@/lib/mcp/executor/ConnectionManager', () => ({
  ensureServerConnected: mocks.connectRemote,
}));
vi.mock('@/lib/mcp/authorizationConfig', () => ({
  shouldAutoAuthorize: async () => false,
}));
vi.mock('../approvalWait', () => ({ waitForCallApproval: mocks.ask }));
vi.mock('@/lib/agentWorkspace/manifestService', () => ({
  appendWorkspaceToolStep: async () => {},
}));

const folder = { handle: 'opaque-root', name: 'Inbox' };
const image = {
  handle: 'opaque-image',
  parentHandle: folder.handle,
  name: 'holiday.png',
  kind: 'file',
  mimeType: 'image/png',
  sizeBytes: 800,
  modifiedAt: 1767230000000,
};
const unknownSize = {
  ...image,
  handle: 'opaque-unknown',
  name: 'camera.png',
  sizeBytes: null,
};
const text = {
  ...image,
  handle: 'opaque-text',
  name: 'notes.txt',
  mimeType: 'text/plain',
};
const omission = {
  reason: 'unreadable',
  parentHandle: folder.handle,
  handle: 'opaque-locked',
  name: 'Locked',
};
const totals = {
  scanned: 3,
  matched: 3,
  files: 2,
  directories: 0,
  bytes: 1600,
  unknownMetadata: 1,
  stopped: '',
  elapsedMs: 12,
};
const snapshot = {
  status: 'ready',
  folder,
  entries: [image, unknownSize, text],
  omissions: [omission],
  totals,
  groups: [],
};
const selectedChat = 'with-directory';
let turn = 0;

function run({
  conversationId = selectedChat,
  server = 'android_directory',
  tool = 'inventory',
  args = {},
  planOnly = false,
}: {
  conversationId?: string;
  server?: string;
  tool?: string;
  args?: Record<string, unknown>;
  planOnly?: boolean;
} = {}) {
  const id = `directory-${++turn}`;
  return new ToolExecutionPipeline({ adapters: createDefaultAdapters() }).run(
    new ToolInvocation({
      server,
      tool,
      args,
      planOnly,
      conversationId,
      assistantMessageId: id,
      callId: id,
      provider: 'OpenAI',
      model: 'gpt-4o',
      historyForLlm: [],
      originalUserContent: 'Organize my folder.',
    }),
  );
}

function buildCatalog(conversationId: string) {
  return buildInitialPrompt(
    {
      userContent: 'Organize my folder.',
      phase: 'initial',
      providerName: 'OpenAI',
      modelName: 'gpt-4o',
      conversationId,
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
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.platform.mockReturnValue('android');
  // The extension manifest describes what this build contains: changing the
  // platform means building it again, not patching a live registry (#269).
  resetExtensionRegistry();
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === 'android_directory_selection') {
      return args?.conversationId === selectedChat
        ? { status: 'ready', folder }
        : { status: 'none' };
    }
    if (command === 'android_directory_roots') {
      // Authorized folders are the app's, so every chat sees the same list (#228).
      return {
        roots: [
          {
            uri: 'content://com.android.externalstorage.documents/tree/primary%3ADownload',
            name: '整理测试',
            agentEnabled: true,
          },
        ],
      };
    }
    if (command === 'inventory_android_directory') {
      return args?.conversationId === selectedChat
        ? snapshot
        : { status: 'none' };
    }
    throw new Error(`Unexpected native command: ${command}`);
  });
});

describe('Android directory tool scope', () => {
  it('discovers inventory in every Android chat, never on desktop', async () => {
    const search = (conversationId: string) =>
      run({
        conversationId,
        server: 'tools',
        tool: 'search',
        args: { query: 'android_directory' },
      });
    const { nativeTools } = await buildCatalog(selectedChat);
    expect(nativeTools).toContainEqual(
      expect.objectContaining({
        name: 'android_directory__inventory',
        // Coverage honesty is part of the contract the model reads, not a detail of the
        // prose around it: a page has to say that it is a page (#269 step 4 trimmed the
        // wording, not this property).
        description: expect.stringMatching(/totals\.stopped.*sample/i),
      }),
    );
    expect(
      ((await search(selectedChat)) as { results: unknown }).results,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          server: 'android_directory',
          name: 'inventory',
        }),
        expect.objectContaining({
          server: 'android_directory',
          name: 'summarize',
        }),
        expect.objectContaining({
          server: 'android_directory',
          name: 'export',
        }),
      ]),
    );
    // Authorized folders belong to the app: another conversation reads them without picking
    // again, which is the whole point of #227/#228.
    expect((await buildCatalog('other')).nativeTools).toContainEqual(
      expect.objectContaining({ name: 'android_directory__inventory' }),
    );
    expect(((await search('other')) as { results: unknown }).results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'inventory' }),
        expect.objectContaining({ name: 'summarize' }),
      ]),
    );
    mocks.platform.mockReturnValue('linux');
    // The extension manifest describes what this build contains: changing the
    // platform means building it again, not patching a live registry (#269).
    resetExtensionRegistry();
    mocks.invoke.mockClear();
    expect(await search(selectedChat)).toMatchObject({ results: [] });
    expect(await run()).toMatchObject({ error: 'NO_ADAPTER' });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('sends the filters down and answers with what the device read', async () => {
    // Filtering belongs to the walk: a folder of thousands filtered after a row cap answers
    // "none" for matches sitting past the cap. TypeScript no longer filters anything itself.
    mocks.invoke.mockResolvedValue({
      status: 'ready',
      folder,
      entries: [image],
      omissions: [omission],
      groups: [
        { label: 'image/png', count: 1, bytes: 800, samples: ['holiday.png'] },
      ],
      totals: { ...totals, scanned: 4000, matched: 1, files: 4000 },
    });
    expect(
      await run({
        args: { mimeType: 'image/', minBytes: 100, groupBy: 'type' },
        planOnly: true,
      }),
    ).toMatchObject({
      ok: true,
      folder,
      entries: [{ handle: image.handle }],
      groups: [{ label: 'image/png', count: 1 }],
      omissions: [omission],
      totals: { scanned: 4000, matched: 1 },
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'inventory_android_directory',
      expect.objectContaining({
        conversationId: selectedChat,
        root: null,
        under: null,
        mimeType: 'image/',
        minBytes: 100,
        groupBy: 'type',
        limit: 200,
        offset: 0,
      }),
    );
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it('pages with the arguments it was given and says when a page is not the folder', async () => {
    mocks.invoke.mockResolvedValue({
      ...snapshot,
      totals: { ...totals, stopped: 'limit', matched: 200 },
    });
    const result = await run({ args: { limit: 200, offset: 200 } });
    expect(result).toMatchObject({ totals: { stopped: 'limit' } });
    expect(String((result as { hint?: string }).hint)).toContain('offset');
    expect(mocks.invoke).toHaveBeenCalledWith(
      'inventory_android_directory',
      expect.objectContaining({ limit: 200, offset: 200 }),
    );
  });

  it('distinguishes a folder-only page from files counted before the offset', async () => {
    mocks.invoke.mockResolvedValue({
      ...snapshot,
      entries: [{ ...folder, kind: 'directory', name: 'East', path: 'East' }],
      totals: {
        ...totals,
        matched: 4,
        matchedFiles: 1,
        matchedBytes: 12582912,
        unknownMetadata: 0,
        stopped: 'limit',
      },
    });
    const result = await run({
      args: { minBytes: 1048576, offset: 3, limit: 1 },
    });
    expect(result).toMatchObject({
      entries: [],
      folders: [{ name: 'East' }],
      hint: expect.stringContaining('This page: files=0, folders=1.'),
    });
    expect((result as { hint: string }).hint).toContain('before the offset');
  });

  it('separates the walk totals from the kept-file totals when filters changed the set', async () => {
    // #219: `bytes` said the whole walk while the filters kept three files, and the answer
    // summed the walk as if it were the kept set. The receipt now carries both views.
    mocks.invoke.mockResolvedValue({
      status: 'ready',
      folder,
      entries: [image],
      omissions: [],
      groups: [],
      totals: {
        scanned: 13,
        matched: 6,
        files: 10,
        directories: 3,
        bytes: 19_973_120,
        matchedFiles: 3,
        matchedBytes: 18_874_368,
        matchedFilesWithoutSize: 0,
        unknownMetadata: 0,
        stopped: '',
        elapsedMs: 22,
      },
    });
    const result = (await run()) as {
      totals?: { matchedFiles?: number; matchedBytes?: number };
      hint?: string;
    };
    // The kept-file numbers travel with the walk numbers, unchanged.
    expect(result.totals).toMatchObject({
      matchedFiles: 3,
      matchedBytes: 18_874_368,
      matchedFilesWithoutSize: 0,
    });
    // The hint says which numbers are the walk and which are what the filters kept, and
    // that `matched` and `offset` count folder rows too.
    const hint = String(result.hint);
    expect(hint).toContain('whole walk');
    expect(hint).toContain('matchedFiles');
    expect(hint).toContain('folder rows');
    expect(hint).toContain('offset');
  });

  it('caveats kept rows whose metadata is unconfirmed, and says a missing size is not zero', async () => {
    mocks.invoke.mockResolvedValue({
      status: 'ready',
      folder,
      entries: [],
      omissions: [],
      groups: [],
      totals: {
        scanned: 5,
        matched: 3,
        files: 4,
        directories: 1,
        bytes: 6_292_480,
        matchedFiles: 2,
        matchedBytes: 4_194_304,
        matchedFilesWithoutSize: 1,
        unknownMetadata: 1,
        stopped: '',
        elapsedMs: 3,
      },
    });
    const result = (await run({ tool: 'summarize' })) as { hint?: string };
    const hint = String(result.hint);
    expect(hint).toContain('whole walk');
    expect(hint).toContain('unconfirmed');
    expect(hint).toContain('not zero');
    // A summary has no page, so the hint does not talk about `offset` there.
    expect(hint).not.toContain('offset');
  });

  it('flags matchedBytes as short of a complete total when kept files report no size, even though every file was kept', async () => {
    // #219: with no size filter the kept view equals the walk, and the early return went
    // silent - but one kept file reports no size, so matchedBytes is a sum of the known
    // sizes, not the folder's total. The caveat must be said on its own, without the
    // unconfirmed-candidates wording that belongs to unknownMetadata > 0.
    mocks.invoke.mockResolvedValue({
      status: 'ready',
      folder,
      entries: [image, unknownSize, text],
      omissions: [],
      groups: [],
      totals: {
        scanned: 3,
        matched: 3,
        files: 3,
        directories: 0,
        bytes: 1600,
        matchedFiles: 3,
        matchedBytes: 1600,
        matchedFilesWithoutSize: 1,
        unknownMetadata: 0,
        stopped: '',
        elapsedMs: 5,
      },
    });
    const result = (await run()) as { hint?: string };
    const hint = String(result.hint);
    expect(hint).toContain('matchedBytes');
    expect(hint).toContain('not a complete total');
    expect(hint).toContain('matchedFilesWithoutSize');
    expect(hint).toContain('not zero');
    // Nothing here is unconfirmed: the missing-size caveat is not the candidates one.
    expect(hint).not.toContain('unconfirmed');
  });

  it('stays quiet when the kept view equals the walk or the build is older', async () => {
    // No filter ran: every file was kept, and there is nothing to distinguish.
    mocks.invoke.mockResolvedValue({
      ...snapshot,
      totals: {
        ...totals,
        matchedFiles: 2,
        matchedBytes: 1600,
        matchedFilesWithoutSize: 0,
        unknownMetadata: 0,
      },
    });
    expect(((await run()) as { hint?: string }).hint).toBeUndefined();
    // An older build sends no kept-file fields at all: the hint must not invent them.
    mocks.invoke.mockResolvedValue(snapshot);
    expect(((await run()) as { hint?: string }).hint).toBeUndefined();
  });

  it('answers a folder as counts when the chat asks for its shape', async () => {
    mocks.invoke.mockResolvedValue({
      status: 'ready',
      folder,
      entries: [],
      omissions: [],
      groups: [
        {
          label: 'jpg file',
          count: 2312,
          bytes: 1_200_000_000,
          samples: ['IMG_1.jpg'],
        },
        {
          label: 'png file',
          count: 1804,
          bytes: 900_000_000,
          samples: ['截图.png'],
        },
      ],
      largest: [
        {
          handle: image.handle,
          path: '录像/旅行.mp4',
          sizeBytes: 800,
          modifiedAt: 1,
        },
      ],
      newest: [
        {
          handle: image.handle,
          path: '报告.docx',
          sizeBytes: 800,
          modifiedAt: 2,
        },
      ],
      oldest: [],
      totals: {
        scanned: 5100,
        matched: 5000,
        files: 5000,
        directories: 100,
        bytes: 2_100_000_000,
        unknownMetadata: 0,
        stopped: '',
        elapsedMs: 900,
      },
    });
    const summary = await run({ tool: 'summarize' });
    expect(summary).toMatchObject({
      ok: true,
      groups: [
        { label: 'jpg file', count: 2312, bytes: 1_200_000_000 },
        { label: 'png file', count: 1804 },
      ],
      totals: { files: 5000, directories: 100, stopped: '' },
      newest: [{ path: '报告.docx' }],
      folders: [{ name: 'Inbox' }],
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'summarize_android_directory',
      expect.objectContaining({ conversationId: selectedChat, groupBy: null }),
    );
  });

  it('writes a listing out instead of reciting it into the chat', async () => {
    // A new file in Downloads is a create, so it goes through approval like one.
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({
      status: 'saved',
      name: '文件清单-20261124-1310.md',
      uri: 'content://media/external/downloads/7',
      count: 5000,
      bytes: 2_100_000_000,
      format: 'md',
      columns: ['path', 'size', 'date'],
      stopped: '',
    });
    const result = await run({ tool: 'export', args: { title: '文件清单' } });
    expect(result).not.toHaveProperty('uri');
    expect(JSON.stringify(result)).not.toContain('content://');
    expect(result).toMatchObject({
      ok: true,
      written: true,
      file: '文件清单-20261124-1310.md',
      count: 5000,
      bytes: 2_100_000_000,
      format: 'md',
      columns: ['path', 'size', 'date'],
      hint: expect.stringContaining('文件清单-20261124-1310.md'),
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'export_android_directory',
      expect.objectContaining({
        title: '文件清单',
        format: 'md',
        columns: null,
      }),
    );
  });

  it('says nothing was written when nothing matched, instead of failing at the model', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({ status: 'empty' });
    expect(
      await run({ tool: 'export', args: { nameContains: 'xyz' } }),
    ).toMatchObject({
      ok: true,
      empty: true,
      written: false,
    });
  });

  it('renames and moves answer with where the file ended up', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({
      status: 'renamed',
      path: 'IMG_20240101_混乱文件1.txt',
      to: '发票-一月.txt',
    });
    expect(
      await run({
        tool: 'rename',
        args: { under: 'IMG_20240101_混乱文件1.txt', name: '发票-一月.txt' },
      }),
    ).toMatchObject({ ok: true, renamed: true, to: '发票-一月.txt' });

    mocks.invoke.mockResolvedValue({
      status: 'moved',
      path: '发票-一月.txt',
      to: '发票/一月.txt',
    });
    expect(
      await run({ tool: 'move', args: { under: '发票-一月.txt', to: '发票' } }),
    ).toMatchObject({
      ok: true,
      moved: true,
      to: '发票/一月.txt',
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'move_android_directory',
      expect.objectContaining({ under: '发票-一月.txt', to: '发票' }),
    );
  });

  it('does not let one name land on top of another', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({ status: 'exists', path: '发票/一月.txt' });
    expect(
      await run({ tool: 'move', args: { under: '一月.txt', to: '发票' } }),
    ).toMatchObject({ error: { code: 'EXISTS' } });

    // A path in the new name is the model reaching for the move tool by mistake.
    const bad = (await run({
      tool: 'rename',
      args: { under: '一月.txt', name: '发票/一月.txt' },
    })) as { error?: { code?: string } };
    expect(bad.error?.code).toBe('INVALID_NAME');
  });

  it('reads a file as text and hands back where the rest starts', async () => {
    mocks.invoke.mockResolvedValue({
      status: 'file',
      path: '笔记/三月.md',
      mimeType: 'text/markdown',
      sizeBytes: 20000,
      offset: 0,
      text: '# 三月\n\n开头',
      chars: 8000,
      truncated: true,
      nextOffset: 8000,
    });
    expect(
      await run({ tool: 'read_file', args: { under: '笔记/三月.md' } }),
    ).toMatchObject({
      ok: true,
      path: '笔记/三月.md',
      text: '# 三月\n\n开头',
      truncated: true,
      nextOffset: 8000,
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'read_android_directory_file',
      expect.objectContaining({
        conversationId: selectedChat,
        under: '笔记/三月.md',
        offset: 0,
      }),
    );
    // Reading is reading: a plan-mode pass allows it.
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it('says a photo is not text instead of returning noise', async () => {
    mocks.invoke.mockResolvedValue({
      status: 'binary',
      path: 'IMG_1.jpg',
      mimeType: 'image/jpeg',
    });
    expect(
      await run({ tool: 'read_file', args: { under: 'IMG_1.jpg' } }),
    ).toMatchObject({
      ok: false,
      error: { code: 'NOT_TEXT' },
    });
  });

  it('answers a path that matches nothing with how to find it', async () => {
    mocks.invoke.mockResolvedValue({
      status: 'no_such_file',
      path: '报告/四月.md',
    });
    const result = (await run({
      tool: 'read_file',
      args: { under: '报告/四月.md' },
    })) as {
      error?: { code?: string; message?: string };
    };
    expect(result.error?.code).toBe('NO_SUCH_FILE');
    expect(result.error?.message).toContain('under');
  });

  it('writes a note into the folder and says where it went', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({
      status: 'written',
      path: '笔记/2026-11 周记.md',
      bytes: 312,
      mode: 'create',
      created: true,
    });
    expect(
      await run({
        tool: 'write_file',
        args: { under: '笔记/2026-11 周记.md', content: '# 周记' },
      }),
    ).toMatchObject({
      ok: true,
      written: true,
      path: '笔记/2026-11 周记.md',
      created: true,
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'write_android_directory_file',
      expect.objectContaining({
        under: '笔记/2026-11 周记.md',
        mode: 'create',
      }),
    );
  });

  it('will not overwrite what the user made without being asked', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({ status: 'exists', path: '说明.txt' });
    const exists = (await run({
      tool: 'write_file',
      args: { under: '说明.txt', content: 'x' },
    })) as { error?: { code?: string } };
    expect(exists.error?.code).toBe('EXISTS');

    // A folder authorized for reading only is a fact the user can change, not a dead end.
    mocks.invoke.mockResolvedValue({ status: 'read_only' });
    expect(
      await run({
        tool: 'write_file',
        args: { under: '笔记.md', content: 'x' },
      }),
    ).toMatchObject({ error: { code: 'FOLDER_IS_READ_ONLY' } });
  });

  it.each([
    { path: '/sdcard/Downloads' },
    { uri: 'content://external/tree/elsewhere' },
    { handle: 'forged' },
    { conversationId: selectedChat },
  ])('rejects invented scope arguments: %o', async (args) => {
    expect(await run({ conversationId: 'other', args })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_FILTER' },
    });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('does not resolve another conversation, approve a stale grant, or route mutations', async () => {
    expect(await run({ conversationId: 'other' })).toMatchObject({
      ok: false,
      error: { code: 'DIRECTORY_NOT_SELECTED' },
    });
    mocks.invoke.mockResolvedValue({ status: 'revoked' });
    expect(await run()).toMatchObject({
      ok: false,
      error: { code: 'DIRECTORY_ACCESS_LOST' },
    });
    // Deleting is not on the menu yet: an unknown verb must not reach the device at all.
    expect(await run({ tool: 'delete' })).toMatchObject({
      error: 'NO_ADAPTER',
    });
    expect(await run({ tool: 'forget' })).toMatchObject({
      error: 'NO_ADAPTER',
    });
    expect(mocks.connectRemote).not.toHaveBeenCalled();
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it('keeps where each folder sits, so a nested one is told from a sibling and inspected by its path', async () => {
    // The scan basis is the folder `under` names: the device builds every entry path from
    // that folder, so the scanned folder's own name never appears in a path below it -
    // `QA82129/Alpha/2024` is listed as `Alpha/2024` under a scan of `QA82129`.
    const scanned = { handle: 'qa-handle', name: 'QA82129' };
    const dir = (
      handle: string,
      name: string,
      path: string,
      parentHandle: string,
    ) => ({
      handle,
      name,
      kind: 'directory',
      path,
      parentHandle,
      mimeType: null,
      sizeBytes: null,
      modifiedAt: null,
    });
    mocks.invoke.mockResolvedValue({
      status: 'ready',
      folder: scanned,
      entries: [
        dir('alpha-handle', 'Alpha', 'Alpha', scanned.handle),
        dir('y2024-handle', '2024', 'Alpha/2024', 'alpha-handle'),
        dir('beta-handle', 'Beta', 'Beta', scanned.handle),
        {
          handle: 'note-handle',
          name: 'notes.txt',
          kind: 'file',
          path: 'Alpha/2024/notes.txt',
          parentHandle: 'y2024-handle',
          mimeType: 'text/plain',
          sizeBytes: 12,
          modifiedAt: 3,
        },
      ],
      omissions: [],
      groups: [],
      totals: { ...totals, matched: 4, scanned: 4, files: 1, directories: 3 },
    });
    const result = (await run({
      tool: 'inventory',
      args: { under: 'QA82129' },
    })) as {
      ok?: boolean;
      under?: string;
      folders: {
        handle: string;
        name: string;
        folderName: string;
        path?: string;
        parentHandle: string;
      }[];
      entries: { name: string; path?: string; parentHandle?: string }[];
      hint?: string;
    };
    expect(result.ok).toBe(true);
    // The basis is stated in the answer, not implied: every path below is relative to it.
    expect(result.under).toBe('QA82129');
    // Folders keep the fields that say where they sit, next to the ones they always had.
    expect(result.folders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          handle: 'alpha-handle',
          name: 'Alpha',
          folderName: 'QA82129',
          path: 'Alpha',
          parentHandle: 'qa-handle',
        }),
        expect.objectContaining({
          name: '2024',
          path: 'Alpha/2024',
          parentHandle: 'alpha-handle',
        }),
        expect.objectContaining({
          name: 'Beta',
          path: 'Beta',
          parentHandle: 'qa-handle',
        }),
      ]),
    );
    // Direct children of the scanned folder hold its handle as parentHandle: Alpha and Beta
    // are its children, and 2024 belongs to Alpha, not to the top.
    expect(
      result.folders
        .filter((f) => f.parentHandle === 'qa-handle')
        .map((f) => f.name)
        .sort(),
    ).toEqual(['Alpha', 'Beta']);
    // Files keep their shape and the paths they were listed with.
    expect(result.entries).toEqual([
      expect.objectContaining({
        name: 'notes.txt',
        path: 'Alpha/2024/notes.txt',
        parentHandle: 'y2024-handle',
      }),
    ]);
    // The hint says what the relative basis means for the next call.
    expect(String(result.hint)).toContain('relative to the folder');
    // Inspecting a nested folder takes the full name path: the scanned folder plus the path.
    await run({ tool: 'inventory', args: { under: 'QA82129/Alpha/2024' } });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'inventory_android_directory',
      expect.objectContaining({ under: 'QA82129/Alpha/2024' }),
    );
  });

  it('refuses a move destination the device would silently read as the top', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    // The device reads "", "null", "undefined" and a bare "/" as the top of the folder, and
    // ".." steps out of it: none of these may reach the device as a silent move to the top.
    const cases: [unknown, string][] = [
      [5, 'a number'],
      [null, 'null'],
      ['null', 'the text the device reads as empty'],
      ['Undefined', 'in any casing'],
      ['/', 'a slash that normalizes to nothing'],
      ['.', 'the current folder, which is not a name'],
      ['./', 'a root marker with nothing after it'],
      ['./null', 'a root marker hiding the text the device reads as empty'],
      ['../Beta', 'a step out of the folder'],
      ['报告/../../x', 'a step out mid-path'],
      ['/etc/passwd', 'an absolute path'],
      ['a//b', 'an empty segment'],
    ];
    for (const [to, why] of cases) {
      const result = (await run({
        tool: 'move',
        args: { under: 'QA82129/notes.txt', to },
      })) as { error?: { code?: string } };
      expect(result.error?.code, `to=${why}`).toBe('INVALID_TO');
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('refuses a bare destination beside a nested file and names both ways to pass it', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    // `to` is a path from the top of the authorized folder, so a bare "Beta" beside
    // QA82129/notes.txt cannot say whether the sibling or the top one is meant, and the
    // device would silently read the top one. The refusal has to name both resolutions.
    const result = (await run({
      tool: 'move',
      args: { under: 'QA82129/notes.txt', to: 'Beta' },
    })) as { error?: { code?: string; message?: string } };
    expect(result.error?.code).toBe('AMBIGUOUS_TO');
    expect(result.error?.message).toContain('QA82129/Beta');
    expect(result.error?.message).toContain('./Beta');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('takes the top on purpose and a full destination path as written', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({
      status: 'moved',
      path: 'QA82129/notes.txt',
      to: 'Beta/notes.txt',
    });
    // "./Beta" says the top on purpose, so the marker comes off and the device gets "Beta".
    expect(
      await run({
        tool: 'move',
        args: { under: 'QA82129/notes.txt', to: './Beta' },
      }),
    ).toMatchObject({ ok: true, moved: true });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'move_android_directory',
      expect.objectContaining({ under: 'QA82129/notes.txt', to: 'Beta' }),
    );
    // A full path from the top is taken as written.
    await run({
      tool: 'move',
      args: { under: 'QA82129/notes.txt', to: 'QA82129/Beta' },
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'move_android_directory',
      expect.objectContaining({ to: 'QA82129/Beta' }),
    );
    // "" is the agreed way to say the top, and stays that way.
    await run({ tool: 'move', args: { under: 'QA82129/notes.txt', to: '' } });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'move_android_directory',
      expect.objectContaining({ to: '' }),
    );
    // No `to` at all is the other agreed way to say the top.
    mocks.invoke.mockClear();
    await run({ tool: 'move', args: { under: 'QA82129/notes.txt' } });
    expect(mocks.invoke).toHaveBeenCalledWith(
      'move_android_directory',
      expect.objectContaining({ to: '' }),
    );
  });

  it('quotes the device receipt for where the file ended up, and never invents one', async () => {
    mocks.ask.mockResolvedValue({
      approved: true,
      decision: 'once',
      revision: 0,
    });
    mocks.invoke.mockResolvedValue({
      status: 'moved',
      path: '发票-一月.txt',
      to: '发票/一月.txt',
    });
    const done = (await run({
      tool: 'move',
      args: { under: '发票-一月.txt', to: '发票' },
    })) as { path?: string; to?: string; hint?: string };
    // The receipt keeps the old path and the device's own destination.
    expect(done.path).toBe('发票-一月.txt');
    expect(done.to).toBe('发票/一月.txt');
    // The hint points at the receipt instead of letting the model rebuild a path.
    expect(String(done.hint)).toContain('发票/一月.txt');
    expect(String(done.hint)).toContain('receipt');
    // A receipt without the destination must not become a made-up "now at".
    mocks.invoke.mockResolvedValue({ status: 'moved', path: '发票-一月.txt' });
    const bare = (await run({
      tool: 'move',
      args: { under: '发票-一月.txt', to: '发票' },
    })) as { to?: string; hint?: string };
    expect(bare.to).toBeUndefined();
    expect(String(bare.hint)).not.toContain('undefined');
    expect(String(bare.hint)).toContain('did not report');
  });
});
