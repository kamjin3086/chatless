/**
 * When the turn-process row folds after a reply completes.
 *
 * Folding the instant the stream ends snaps the row shut while the last tokens
 * are still being read, and any late resume - a retried or continued run - opens
 * it again, so the row jumps between the two states. The fold therefore waits
 * out a settle window: the component cancels the pending fold whenever the run
 * resumes or the reader takes manual control, which is also what absorbs the
 * jump - a flapping stream never gets to close the row.
 *
 * The fold is reserved for confirmed successes. A run that ended in error, was
 * aborted or is parked waiting for input/approval keeps its process row open -
 * on reload too, because the message status is persisted - so the reader can
 * see what happened and where the run stopped.
 */
export const TURN_PROCESS_FOLD_SETTLE_MS = 2500;

/** What the fold effect should do with this transition, if anything. */
export type TurnProcessAction = 'fold-soon' | 'open' | 'keep';

/**
 * Outcome of the run behind the message, as far as the fold row is concerned.
 * `active` covers generation and tool rounds; `waiting` covers approval or
 * input pauses; the terminal states decide whether the row may fold.
 */
export type TurnRunOutcome =
  | 'active'
  | 'waiting'
  | 'success'
  | 'error'
  | 'aborted';

/**
 * `was` is the active state at the previous evaluation, `manual` says the reader
 * has taken control of the row. A manual control wins over everything: the row
 * stays as the reader left it, and a pending fold is cancelled by the caller.
 */
export function turnProcessFoldAction(
  was: boolean,
  isStreaming: boolean,
  manual: boolean,
  outcome: TurnRunOutcome,
): TurnProcessAction {
  if (manual) return 'keep';
  const active = isStreaming || outcome === 'active' || outcome === 'waiting';
  if (active) return was ? 'keep' : 'open';
  if (!was) return 'keep';
  // The run just became inactive: only a confirmed success may fold.
  return outcome === 'success' ? 'fold-soon' : 'keep';
}

/**
 * Initial openness on mount (including remount after reload). Everything except
 * a confirmed, non-streaming success starts open, so persisted error/aborted/
 * waiting runs re-open their process row instead of hiding it.
 */
export function turnProcessInitialOpen(
  isStreaming: boolean,
  outcome: TurnRunOutcome,
): boolean {
  if (isStreaming) return true;
  return outcome !== 'success';
}
