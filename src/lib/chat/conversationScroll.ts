/**
 * Bottom-pinning for opening or switching a conversation.
 *
 * Virtuoso fills in real item heights over several frames, so a single
 * scrollTo lands on an intermediate estimate; the pin retries until the
 * position stops drifting. Every entry point reports readiness so a caller
 * can retry later instead of marking the conversation anchored on a silent
 * skip (no scroll container yet, or nothing to position).
 */

export interface ScrollBottomTarget {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  scrollTo(options: { top: number; behavior: ScrollBehavior }): void;
}

/** Once the pin is within this many pixels of the true bottom it is done. */
export const BOTTOM_EPSILON = 2;
export const PIN_RETRIES = 10;
export const PIN_RETRY_MS = 60;

/**
 * Scroll the container to its true bottom, retrying while virtualized heights
 * still settle. Returns false when there is no container to pin yet, so the
 * caller keeps the conversation un-anchored and tries again later.
 */
export function pinConversationBottom(
  target: ScrollBottomTarget | null,
  onRetry: (fn: () => void) => void,
  retries = PIN_RETRIES,
): boolean {
  if (!target) return false;
  const max = Math.max(0, target.scrollHeight - target.clientHeight);
  if (Math.abs(target.scrollTop - max) <= BOTTOM_EPSILON) return true;
  target.scrollTo({ top: max, behavior: 'auto' });
  if (retries > 0)
    onRetry(() => pinConversationBottom(target, onRetry, retries - 1));
  return true;
}

/**
 * Land the thread on its bottom when a conversation opens or switches.
 * Returns false when there is nothing to position yet (empty conversation or
 * no scroll container), which callers read as "try again later".
 */
export function positionConversationAtBottom(opts: {
  messageIds: Array<string | undefined>;
  scrollToMessage: ((id: string) => void) | null;
  getTarget: () => ScrollBottomTarget | null;
  onRetry: (fn: () => void) => void;
}): boolean {
  const lastId = opts.messageIds[opts.messageIds.length - 1];
  if (!lastId) return false;
  if (opts.scrollToMessage) opts.scrollToMessage(lastId);
  return pinConversationBottom(opts.getTarget(), opts.onRetry);
}
