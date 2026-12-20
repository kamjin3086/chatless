import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

// Only the Tauri core is mocked: the drain must work with no database
// service in the picture at all.
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

import {
  drainPendingToolResultCleanup,
  drainQueuedToolResultCleanupBestEffort,
} from '../toolResultCleanup';

const CLEAN_REPORT = {
  queuePresent: true,
  cleaned: 1,
  filesDeleted: 2,
  dirsRemoved: 1,
  skippedLive: [],
  failed: [],
};

describe('drainPendingToolResultCleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invoke.mockResolvedValue({ ...CLEAN_REPORT });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is a no-op outside the Tauri runtime', async () => {
    vi.stubGlobal('window', undefined);
    await expect(drainPendingToolResultCleanup()).resolves.toBeUndefined();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('invokes the confined native drain with no arguments at all', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const report = await drainPendingToolResultCleanup();
    // The native command reads the queue itself and acts only on the pinned
    // main-database pool: no conversation ids, paths, file names or database
    // keys cross the boundary. With no DatabaseService mocked, a drain that
    // still reached for one (and tried to initialize it) would fail here.
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith('drain_tool_result_cleanup');
    expect(report?.cleaned).toBe(1);
    expect(report?.queuePresent).toBe(true);
  });

  it('propagates a drain failure instead of hiding it', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    mocks.invoke.mockRejectedValue(new Error('database is not loaded'));
    await expect(drainPendingToolResultCleanup()).rejects.toThrow(
      'database is not loaded',
    );
  });
});

describe('drainQueuedToolResultCleanupBestEffort', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.invoke.mockResolvedValue({ ...CLEAN_REPORT });
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('resolves silently after a clean drain', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      drainQueuedToolResultCleanupBestEffort(),
    ).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('never rejects when the drain itself fails, and indicates the failure without sensitive values', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.invoke.mockRejectedValue(
      new Error('could not resolve app data dir /home/user/secret-data'),
    );
    await expect(
      drainQueuedToolResultCleanupBestEffort(),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const indication = String(warn.mock.calls[0][0]);
    expect(indication).toContain('toolResultCleanup');
    // The raw error text could carry user data; it must not reach the log.
    expect(indication).not.toContain('/home/user/secret-data');
    expect(indication).not.toContain('could not resolve');
  });

  it('reports the failed count only, never conversation ids or error text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.invoke.mockResolvedValue({
      ...CLEAN_REPORT,
      cleaned: 0,
      failed: [
        {
          conversationId: 'conv-secret-1',
          error: 'io error on /secret/path',
          retryable: true,
        },
        {
          conversationId: 'conv-secret-2',
          error: 'db lock',
          retryable: true,
        },
      ],
    });
    await expect(
      drainQueuedToolResultCleanupBestEffort(),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const indication = String(warn.mock.calls[0][0]);
    expect(indication).toContain('2');
    expect(indication).not.toContain('conv-secret-1');
    expect(indication).not.toContain('conv-secret-2');
    expect(indication).not.toContain('/secret/path');
    expect(indication).not.toContain('db lock');
  });

  it('is silent outside the Tauri runtime', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', undefined);
    await expect(
      drainQueuedToolResultCleanupBestEffort(),
    ).resolves.toBeUndefined();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
