import { describe, expect, it } from 'vitest';
import {
  TURN_PROCESS_FOLD_SETTLE_MS,
  turnProcessFoldAction,
  turnProcessInitialOpen,
} from '../turnProcessFold';

describe('turnProcessFoldAction', () => {
  it('folds after a confirmed success, but only once the settle window passes', () => {
    // The fold is scheduled, not applied: the caller holds the timer so a resume
    // can cancel it before the row snaps shut.
    expect(turnProcessFoldAction(true, false, false, 'success')).toBe(
      'fold-soon',
    );
    expect(TURN_PROCESS_FOLD_SETTLE_MS).toBeGreaterThan(1000);
  });

  it('re-opens a resumed stream so the progress stays visible', () => {
    expect(turnProcessFoldAction(false, true, false, 'active')).toBe('open');
  });

  it('leaves the row to the reader once manual control is taken', () => {
    expect(turnProcessFoldAction(true, false, true, 'success')).toBe('keep');
    expect(turnProcessFoldAction(false, true, true, 'active')).toBe('keep');
  });

  it('keeps error, aborted and waiting runs expanded instead of folding', () => {
    // A run that ended badly or is parked must not snap shut: the reader needs
    // the process row to see what happened and where it stopped.
    expect(turnProcessFoldAction(true, false, false, 'error')).toBe('keep');
    expect(turnProcessFoldAction(true, false, false, 'aborted')).toBe('keep');
    expect(turnProcessFoldAction(true, false, false, 'waiting')).toBe('keep');
  });

  it('opens a waiting or active run that is not open yet', () => {
    expect(turnProcessFoldAction(false, false, false, 'waiting')).toBe('open');
    expect(turnProcessFoldAction(false, true, false, 'active')).toBe('open');
  });

  it('does nothing while the run is active or when nothing changed', () => {
    expect(turnProcessFoldAction(true, true, false, 'active')).toBe('keep');
    expect(turnProcessFoldAction(false, false, false, 'success')).toBe('keep');
  });
});

describe('turnProcessInitialOpen', () => {
  it('opens the row on remount for every outcome except a confirmed success', () => {
    // Reload persists the message status, so an errored or aborted run re-opens
    // its process row instead of hiding the failure behind the summary row.
    expect(turnProcessInitialOpen(false, 'error')).toBe(true);
    expect(turnProcessInitialOpen(false, 'aborted')).toBe(true);
    expect(turnProcessInitialOpen(false, 'waiting')).toBe(true);
    expect(turnProcessInitialOpen(false, 'active')).toBe(true);
    expect(turnProcessInitialOpen(true, 'success')).toBe(true);
    expect(turnProcessInitialOpen(false, 'success')).toBe(false);
  });
});
