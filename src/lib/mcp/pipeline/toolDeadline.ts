import { getRunSettings } from '@/lib/mcp/agentLoop/runSettings';

/**
 * Design B: every tool dispatch requires a finite positive execution deadline.
 * When neither the call nor the run settings can provide one, 30 minutes is
 * the fallback - long enough for real builds, short enough to never hang a run.
 */
export const TOOL_TIMEOUT_FALLBACK_MS = 30 * 60 * 1000;

/**
 * Upper bound for an explicit timeout argument. setTimeout delays above 2^31-1
 * overflow into immediate fires, so an explicit deadline is clamped to an
 * integer in 1..MAX_EXPLICIT_TIMEOUT_MS (24h) before it ever reaches a timer.
 */
export const MAX_EXPLICIT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/**
 * When an adapter enforces its deadline natively (the shell hands its timeout
 * to the backend, which kills the process tree), the pipeline's outer guard
 * must wait past that native deadline so the known timeout result lands before
 * the guard reports an unknown effect. This margin covers the backend kill
 * and the IPC return; it is not part of the model-visible deadline.
 */
export const NATIVE_KILL_GRACE_MS = 30_000;

export function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Resolve the execution deadline for one dispatch. An explicit positive
 * timeout (the shell tool's `timeout` argument) always wins, clamped to an
 * integer in 1..MAX_EXPLICIT_TIMEOUT_MS; otherwise the run settings' tool
 * timeout; otherwise the 30 minute fallback. Values that are not finite
 * positive numbers fall through to the settings.
 */
export async function resolveToolTimeoutMs(
  explicit?: unknown,
): Promise<number> {
  if (isPositiveFiniteNumber(explicit)) {
    return Math.min(Math.max(1, Math.floor(explicit)), MAX_EXPLICIT_TIMEOUT_MS);
  }
  const settings = await getRunSettings();
  if (isPositiveFiniteNumber(settings?.toolTimeoutMs))
    return settings.toolTimeoutMs;
  return TOOL_TIMEOUT_FALLBACK_MS;
}

/** Raised when a dispatch exceeds its execution deadline. */
export class ToolDeadlineError extends Error {
  readonly deadlineMs: number;

  constructor(deadlineMs: number) {
    super(`Tool execution timed out after ${deadlineMs}ms`);
    this.name = 'ToolDeadlineError';
    this.deadlineMs = deadlineMs;
  }
}

/**
 * Race a dispatch against its deadline. The timer is cleared as soon as the
 * work settles. Promise.race observes late rejections on both sides.
 */
export function withExecutionDeadline<T>(
  work: Promise<T>,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<T> {
  let abort: () => void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    // Aborting the wait is not evidence that a remote side effect stopped.
    abort = () =>
      reject(new DOMException('Stopped waiting for tool result', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    timer = setTimeout(
      () => reject(new ToolDeadlineError(deadlineMs)),
      deadlineMs,
    );
  });
  return Promise.race([work, deadline]).finally(() => {
    signal?.removeEventListener('abort', abort);
    if (timer !== undefined) clearTimeout(timer);
  });
}
