/** One queued conversation the native drain could not clean. */
export interface ToolResultCleanupFailure {
  conversationId: string;
  error: string;
  /**
   * False for deterministic rejections (unsafe id, symlinked directory): a
   * later drain meets the same state. True for I/O or database errors worth
   * retrying.
   */
  retryable: boolean;
}

/** Report returned by the `drain_tool_result_cleanup` native command. */
export interface ToolResultCleanupReport {
  /** False until migration 022 creates the queue table; nothing to drain. */
  queuePresent: boolean;
  /** Queued ids whose generated files are gone and whose queue row was deleted. */
  cleaned: number;
  filesDeleted: number;
  dirsRemoved: number;
  /** Conversations that still exist (re-created or racing a delete); untouched, still queued. */
  skippedLive: string[];
  /** Ids that could not be cleaned; their queue rows stay for a later drain. */
  failed: ToolResultCleanupFailure[];
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Drains the durable `pending_tool_result_cleanup` queue with the confined
 * native command (`src-tauri/src/tool_result_cleanup.rs`). The native side
 * reads the queue itself and acts only on the pinned main-database pool, so
 * no conversation ids, paths, file names or database keys cross the
 * boundary and no JavaScript-side database handle is involved. Wire it
 * after the startup migration and after committed conversation deletes; a
 * rejected promise means the drain itself could not run. Returns undefined
 * outside the Tauri runtime - there is no app data directory to clean there.
 */
export async function drainPendingToolResultCleanup(): Promise<
  ToolResultCleanupReport | undefined
> {
  if (!isTauriRuntime()) return undefined;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<ToolResultCleanupReport>('drain_tool_result_cleanup');
}

/**
 * Best-effort drain for the lifecycle hooks: never rejects, so queued
 * filesystem work can neither block nor fail its caller. Whatever could not
 * be cleaned stays queued for a later drain. The indication carries counts
 * only - conversation ids, paths or raw error text could carry user data.
 */
export function drainQueuedToolResultCleanupBestEffort(): Promise<void> {
  return drainPendingToolResultCleanup()
    .then((report) => {
      if (report && report.failed.length > 0) {
        console.warn(
          `[toolResultCleanup] ${report.failed.length} queued conversation(s) need a later cleanup pass`,
        );
      }
    })
    .catch(() => {
      console.warn(
        '[toolResultCleanup] cleanup queue drain did not run; queued rows stay for a later pass',
      );
    });
}
