import { describe, expect, it } from 'vitest';
import {
  applyModelEnablementOperation,
  onlyUntickedRows,
  resolveModelEnablement,
} from '@/lib/provider/modelEnablement';

/**
 * A hundred models cannot be clicked one at a time, so the panel ticks the view
 * it is showing - the provider's list after its search box and its "只看待选"
 * filter. Every operation is therefore a pure function over that view: it never
 * reaches past what the user is looking at, and it never sweeps up another tab.
 *
 * Rows arrive from `resolveModelEnablement`, so an operation flips what the user
 * actually sees ticked rather than a second copy of the truth.
 */
const fetched = [
  { name: 'deepseek-chat' },
  { name: 'deepseek-reasoner' },
  { name: 'deepseek-coder' },
];

const viewOf = (ticked: Record<string, boolean> = {}) =>
  resolveModelEnablement(fetched, ticked);

describe('model enablement bulk operations', () => {
  it('selects every model of the view', () => {
    expect(
      applyModelEnablementOperation(
        viewOf({ 'deepseek-reasoner': true }),
        'all',
      ),
    ).toEqual({
      'deepseek-chat': true,
      'deepseek-reasoner': true,
      'deepseek-coder': true,
    });
  });

  it('clears every model of the view, including one the user had just ticked', () => {
    expect(
      applyModelEnablementOperation(viewOf({ 'deepseek-chat': true }), 'none'),
    ).toEqual({
      'deepseek-chat': false,
      'deepseek-reasoner': false,
      'deepseek-coder': false,
    });
  });

  it('inverts what the view shows ticked and what it shows clear', () => {
    expect(
      applyModelEnablementOperation(
        viewOf({ 'deepseek-reasoner': true }),
        'invert',
      ),
    ).toEqual({
      'deepseek-chat': true,
      'deepseek-reasoner': false,
      'deepseek-coder': true,
    });
  });

  it('acts on the filtered view only and says nothing about the rest of the provider', () => {
    const filtered = viewOf({ 'deepseek-reasoner': true }).filter(
      (model) => model.name !== 'deepseek-coder',
    );
    expect(Object.keys(applyModelEnablementOperation(filtered, 'all'))).toEqual(
      ['deepseek-chat', 'deepseek-reasoner'],
    );
  });

  it('reads a row that carries no tick as unticked', () => {
    // A projection that has no say about enablement must not invert into a tick.
    expect(
      applyModelEnablementOperation([{ name: 'handed-in-row' }], 'invert'),
    ).toEqual({
      'handed-in-row': true,
    });
  });

  it('filters the view down to the models still waiting to be ticked', () => {
    expect(
      onlyUntickedRows(viewOf({ 'deepseek-chat': true })).map((m) => m.name),
    ).toEqual(['deepseek-reasoner', 'deepseek-coder']);
  });

  it('filters rows that carry nothing but the tick', () => {
    // The panel's rows are keyed by their model id, not by `name`: the lens
    // reads the effective flag alone, so a row needs no name to be filtered.
    expect(
      onlyUntickedRows([{ enabled: true }, { enabled: false }, {}]),
    ).toEqual([{ enabled: false }, {}]);
  });

  it('keeps a whole view when none of it has been ticked yet', () => {
    // The state a fetched list arrives in: every model is still a to-do.
    expect(onlyUntickedRows(viewOf()).map((m) => m.name)).toEqual(
      fetched.map((m) => m.name),
    );
  });
});
