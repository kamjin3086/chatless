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
 * The window is user-configurable (0.5-3 s, default 1.5 s) through the run
 * settings; the value is clamped here so a corrupt or out-of-range stored
 * number can never hand the fold a nonsensical delay.
 *
 * The fold is reserved for confirmed successes. A run that ended in error, was
 * aborted or is parked waiting for input/approval keeps its process row open -
 * on reload too, because the message status is persisted - so the reader can
 * see what happened and where the run stopped.
 */
export const DEFAULT_TURN_PROCESS_FOLD_SETTLE_MS = 1500;
export const TURN_PROCESS_FOLD_SETTLE_MIN_MS = 500;
export const TURN_PROCESS_FOLD_SETTLE_MAX_MS = 3000;

/**
 * The settle window for a configured delay: the default when the value is
 * missing or not a finite number, otherwise clamped into [min, max] so a
 * corrupt stored value cannot produce a nonsensical fold delay.
 */
export function turnProcessFoldDelayMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_TURN_PROCESS_FOLD_SETTLE_MS;
  }
  return Math.min(
    Math.max(value, TURN_PROCESS_FOLD_SETTLE_MIN_MS),
    TURN_PROCESS_FOLD_SETTLE_MAX_MS,
  );
}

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
