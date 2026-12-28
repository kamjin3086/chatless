import { describe, expect, it } from 'vitest';
import {
  TURN_PROCESS_FOLD_SETTLE_MS,
  turnProcessFoldAction,
} from '../turnProcessFold';

describe('turnProcessFoldAction', () => {
  it('folds after a reply completes, but only once the settle window passes', () => {
    // The fold is scheduled, not applied: the caller holds the timer so a resume
    // can cancel it before the row snaps shut.
    expect(turnProcessFoldAction(true, false, false)).toBe('fold-soon');
    expect(TURN_PROCESS_FOLD_SETTLE_MS).toBeGreaterThan(1000);
  });

  it('re-opens a resumed stream so the progress stays visible', () => {
    expect(turnProcessFoldAction(false, true, false)).toBe('open');
  });

  it('leaves the row to the reader once manual control is taken', () => {
    expect(turnProcessFoldAction(true, false, true)).toBe('keep');
    expect(turnProcessFoldAction(false, true, true)).toBe('keep');
  });

  it('does nothing while the reply streams or when nothing changed', () => {
    expect(turnProcessFoldAction(true, true, false)).toBe('keep');
    expect(turnProcessFoldAction(false, false, false)).toBe('keep');
  });
});
