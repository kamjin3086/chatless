import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  writeTextFile: vi.fn(),
  mkdir: vi.fn(),
  readTextFile: vi.fn(),
  execute: vi.fn(),
  select: vi.fn(),
  drain: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: async () => '/data/user/0/com.chatless.app',
  join: async (...parts: string[]) => parts.join('/'),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: mocks.mkdir,
  writeTextFile: mocks.writeTextFile,
  readTextFile: mocks.readTextFile,
}));
vi.mock('@/lib/mcp/toolResultCleanup', () => ({
  drainPendingToolResultCleanup: mocks.drain,
}));
vi.mock('@/lib/database/services/DatabaseService', () => ({
  DatabaseService: {
    getInstance: () => ({
      isInitialized: () => true,
      initialize: vi.fn(),
      getDbManager: () => ({
        getConnectionUrl: () => 'sqlite:mychat.db',
        execute: mocks.execute,
        select: mocks.select,
      }),
    }),
  },
}));

import { externalizeLargeToolResult } from '../toolResultAttachments';

const CONVERSATION_ID = 'conv_1700000000000_abc123';
const RUN_ID = '4f2a9c1e-7b3d-4a6f-8e2b-1c9d0e3f4a5b';

/**
 * The exact layout the native cleanup consumes
 * (`drain_pending_tool_result_cleanup` in
 * src-tauri/src/tool_result_cleanup.rs): `tool-results/<conversation_id>/
 * <run_id>/result_<uuid-v4 lowercase>.txt`. If the writer moves, the Rust
 * pattern and this pin must move with it.
 */
const GENERATED_RESULT_PATH = new RegExp(
  '^/data/user/0/com\\.chatless\\.app/tool-results/' +
    '[A-Za-z0-9_-]+/[A-Za-z0-9_-]+/' +
    'result_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.txt$',
);

describe('externalizeLargeToolResult file layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mkdir.mockResolvedValue(undefined);
    mocks.writeTextFile.mockResolvedValue(undefined);
    mocks.execute.mockResolvedValue(undefined);
    mocks.drain.mockResolvedValue(undefined);
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  });

  it('writes large results to the confined tool-results layout', async () => {
    const output = 'x'.repeat(20_000); // over the 16k inline limit
    const onStored = vi.fn();
    const result = (await externalizeLargeToolResult({
      onStored,
      conversationId: CONVERSATION_ID,
      runId: RUN_ID,
      callId: 'call_1',
      output,
    })) as { stored: boolean; truncated: boolean; attachmentId: string };

    expect(result.truncated).toBe(true);
    expect(result.stored).toBe(true);
    expect(onStored).toHaveBeenCalledWith(result.attachmentId);
    expect(result).toMatchObject({ resultStatus: 'unknown' });
    expect(mocks.mkdir).toHaveBeenCalledWith(
      `/data/user/0/com.chatless.app/tool-results/${CONVERSATION_ID}/${RUN_ID}`,
      { recursive: true },
    );
    expect(mocks.writeTextFile).toHaveBeenCalledTimes(1);
    const [writtenPath, writtenContent] = mocks.writeTextFile.mock.calls[0] as [
      string,
      string,
    ];
    expect(writtenPath).toMatch(GENERATED_RESULT_PATH);
    expect(writtenContent).toBe(output);
    // The attachment id is the file stem, and the DB row records the same path.
    expect(result.attachmentId).toBe(
      writtenPath
        .split('/')
        .pop()!
        .replace(/\.txt$/, ''),
    );
    const [sql, params] = mocks.execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO tool_result_attachments');
    expect(params[0]).toBe(result.attachmentId);
    expect(params[1]).toBe(CONVERSATION_ID);
    expect(params[2]).toBe(RUN_ID);
    expect(params[4]).toBe(writtenPath);
  });

  it('keeps results under the inline limit away from the filesystem entirely', async () => {
    const result = await externalizeLargeToolResult({
      conversationId: CONVERSATION_ID,
      runId: RUN_ID,
      callId: 'call_1',
      output: 'small result',
    });
    expect(result).toBe('small result');
    expect(mocks.mkdir).not.toHaveBeenCalled();
    expect(mocks.writeTextFile).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('rejects unsafe conversation and run ids before touching the filesystem', async () => {
    const output = 'x'.repeat(20_000);
    await expect(
      externalizeLargeToolResult({
        conversationId: '../evil',
        runId: RUN_ID,
        callId: 'call_1',
        output,
      }),
    ).rejects.toThrow('unsafe tool-result path rejected');
    await expect(
      externalizeLargeToolResult({
        conversationId: CONVERSATION_ID,
        runId: 'a/b',
        callId: 'call_1',
        output,
      }),
    ).rejects.toThrow('unsafe tool-result path rejected');
    expect(mocks.mkdir).not.toHaveBeenCalled();
    expect(mocks.writeTextFile).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
  });

  it('re-enqueues with one atomic statement and retries the drain when a late write fails', async () => {
    const output = 'x'.repeat(20_000);
    mocks.writeTextFile.mockRejectedValue(new Error('disk full'));

    await expect(
      externalizeLargeToolResult({
        conversationId: CONVERSATION_ID,
        runId: RUN_ID,
        callId: 'call_1',
        output,
      }),
    ).rejects.toThrow('disk full');

    // One atomic statement: the NOT EXISTS guard on conversations keeps a
    // live conversation out of the queue inside the database, and INSERT OR
    // IGNORE absorbs a concurrent drain or a second late writer. There is
    // no separate liveness read for a concurrent re-creation to slip
    // between. The original error still propagates to the caller.
    const reenqueue = mocks.execute.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT OR IGNORE INTO pending_tool_result_cleanup'),
    );
    expect(reenqueue).toBeDefined();
    expect(String(reenqueue?.[0])).toContain(
      'WHERE NOT EXISTS (SELECT 1 FROM conversations',
    );
    expect(reenqueue?.[1]).toEqual([CONVERSATION_ID, CONVERSATION_ID]);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.drain).toHaveBeenCalledTimes(1);
  });

  it('also re-enqueues when only the attachment insert fails', async () => {
    const output = 'x'.repeat(20_000);
    mocks.execute.mockRejectedValueOnce(new Error('no such table'));

    await expect(
      externalizeLargeToolResult({
        conversationId: CONVERSATION_ID,
        runId: RUN_ID,
        callId: 'call_1',
        output,
      }),
    ).rejects.toThrow('no such table');

    const reenqueue = mocks.execute.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT OR IGNORE INTO pending_tool_result_cleanup'),
    );
    expect(reenqueue).toBeDefined();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.drain).toHaveBeenCalledTimes(1);
  });

  it('lets the database guard a live conversation instead of reading liveness first', async () => {
    const output = 'x'.repeat(20_000);
    mocks.writeTextFile.mockRejectedValue(new Error('disk full'));

    await expect(
      externalizeLargeToolResult({
        conversationId: CONVERSATION_ID,
        runId: RUN_ID,
        callId: 'call_1',
        output,
      }),
    ).rejects.toThrow('disk full');

    // The only queue write is the guarded statement: for a live conversation
    // the WHERE NOT EXISTS guard inserts nothing, so the queue never names a
    // conversation that still exists. No separate SELECT, and the drain -
    // which re-checks liveness natively - is still retried.
    expect(mocks.select).not.toHaveBeenCalled();
    const reenqueue = mocks.execute.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT OR IGNORE INTO pending_tool_result_cleanup'),
    );
    expect(reenqueue).toBeDefined();
    expect(String(reenqueue?.[0])).toContain(
      'WHERE NOT EXISTS (SELECT 1 FROM conversations',
    );
    expect(mocks.drain).toHaveBeenCalledTimes(1);
  });
});
