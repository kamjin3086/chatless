/**
 * Startup wiring for the durable tool-result cleanup queue (plan A /
 * Integration): once the main-database startup migrations have succeeded and
 * the service is ready, DatabaseService schedules the drain without waiting
 * for it. Queued filesystem work must not delay initialization, a drain
 * failure must not break it, and the drain must never re-enter the
 * initializer that scheduled it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbInitialize: vi.fn(),
  dbExecute: vi.fn(),
  drain: vi.fn(),
}));

vi.mock('@/lib/database/index', () => ({
  DatabaseManager: class {
    initialize = mocks.dbInitialize;
    execute = mocks.dbExecute;
  },
  ConversationRepository: class {},
  MessageRepository: class {},
  KnowledgeBaseRepository: class {},
  DocumentRepository: class {},
  PromptRepository: class {},
}));
vi.mock('@/lib/config/database', () => ({
  getDefaultDatabaseConfig: () => ({ path: 'test-main.db' }),
}));
vi.mock('@/lib/utils/startupPerformanceMonitor', () => ({
  startupMonitor: {
    addSubPhase: vi.fn(),
    startPhase: vi.fn(),
    endPhase: vi.fn(),
  },
}));
vi.mock('@/lib/indexing/SemanticIndexQueue', () => ({
  semanticIndexQueue: { resume: vi.fn(async () => {}) },
}));
vi.mock('@/lib/mcp/toolResultCleanup', () => ({
  drainQueuedToolResultCleanupBestEffort: mocks.drain,
}));

import { DatabaseService } from '../DatabaseService';

describe('DatabaseService startup cleanup drain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbInitialize.mockResolvedValue(undefined);
    mocks.dbExecute.mockResolvedValue(undefined);
    mocks.drain.mockResolvedValue(undefined);
    DatabaseService.reset();
  });

  it('schedules the drain once after the startup migrations succeeded', async () => {
    await DatabaseService.getInstance().initialize();

    expect(mocks.dbInitialize).toHaveBeenCalledTimes(1);
    expect(mocks.drain).toHaveBeenCalledTimes(1);
    // Real ordering: the drain is scheduled only after the migration step
    // resolved, never before.
    expect(mocks.drain.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.dbInitialize.mock.invocationCallOrder[0],
    );
  });

  it('does not block initialization on the queued filesystem work', async () => {
    // A drain that never settles must not keep initialize() from resolving.
    mocks.drain.mockReturnValue(new Promise(() => {}));
    await expect(
      DatabaseService.getInstance().initialize(),
    ).resolves.toBeUndefined();
  });

  it('initializes successfully even when the drain fails', async () => {
    mocks.drain.mockRejectedValue(new Error('drain boom'));
    await expect(
      DatabaseService.getInstance().initialize(),
    ).resolves.toBeUndefined();
  });

  it('does not drain when the startup migration failed', async () => {
    mocks.dbInitialize.mockRejectedValue(new Error('migration failed'));
    await expect(DatabaseService.getInstance().initialize()).rejects.toThrow(
      'migration failed',
    );
    expect(mocks.drain).not.toHaveBeenCalled();
  });
});
