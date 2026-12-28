/**
 * When the turn-process row folds after a reply completes.
 *
 * Folding the instant the stream ends snaps the row shut while the last tokens
 * are still being read, and any late resume - a retried or continued run - opens
 * it again, so the row jumps between the two states. The fold therefore waits
 * out a settle window: the component cancels the pending fold whenever the stream
 * resumes or the reader takes manual control, which is also what absorbs the
 * jump - a flapping stream never gets to close the row.
 */
export const TURN_PROCESS_FOLD_SETTLE_MS = 2500;

/** What the fold effect should do with this transition, if anything. */
export type TurnProcessAction = 'fold-soon' | 'open' | 'keep';

/**
 * `was` is the streaming state at the previous run, `manual` says the reader has
 * taken control of the row. A manual control wins over everything: the row stays
 * as the reader left it, and a pending fold is cancelled by the caller.
 */
export function turnProcessFoldAction(
  was: boolean,
  isStreaming: boolean,
  manual: boolean,
): TurnProcessAction {
  if (manual) return 'keep';
  if (was && !isStreaming) return 'fold-soon';
  if (!was && isStreaming) return 'open';
  return 'keep';
}
