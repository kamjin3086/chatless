/**
 * Where the new-conversation column puts the composer. Both render paths read this, so the
 * classes here are the whole layout decision: desktop centres the greeting above the
 * composer, Android anchors the pair to the bottom so the input is under the thumb.
 */
import { describe, expect, it } from 'vitest';
import { starterLayout } from '../starterLayout';

const DESKTOP_COLUMN =
  'flex min-h-0 flex-1 flex-col justify-center-safe overflow-y-auto';
const DESKTOP_BLOCK = 'max-w-3xl py-6';

describe('starter column on desktop', () => {
  it('keeps the incumbent centred composition', () => {
    expect(starterLayout(false, true)).toEqual({
      column: DESKTOP_COLUMN,
      block: DESKTOP_BLOCK,
    });
    expect(starterLayout(false, false)).toEqual({
      column: DESKTOP_COLUMN,
      block: DESKTOP_BLOCK,
    });
  });
});

describe('starter column on Android', () => {
  it('anchors the composer to the bottom of the column', () => {
    const { column, block } = starterLayout(true, true);
    expect(column).not.toContain('justify-center-safe');
    // A tall empty state must still scroll instead of being clipped above the top edge.
    expect(column).toContain('overflow-y-auto');
    expect(block).toContain('mt-auto');
  });

  it('leaves the gap to the home indicator on the anchored block', () => {
    expect(starterLayout(true, true).block).toContain(
      'env(safe-area-inset-bottom)',
    );
  });

  /**
   * Regression for #215: with the IME open at a large font scale, a theme switch reflows
   * the anchored column and the browser resets its scrollTop to 0. With a top-origin
   * `flex-col` that snaps the view to the top of the overflow and the composer leaves the
   * screen; a bottom-origin `flex-col-reverse` makes scrollTop 0 the bottom, so the
   * composer stays in view across the reset.
   */
  it('starts the anchored column scroll at the bottom', () => {
    const { column, block } = starterLayout(true, true);
    expect(column).toContain('flex-col-reverse');
    // The reversal belongs to the outer scroll column only: both render paths put exactly
    // one wrapper child in it, and that wrapper keeps greeting-above-composer ordering.
    expect(block).toContain('flex-col');
    expect(block).not.toContain('flex-col-reverse');
  });

  it('lets the anchored block grow to cover its children', () => {
    const { block } = starterLayout(true, true);
    // No min-h-0: the block's min-height stays auto, so it grows to cover the greeting and
    // the composer instead of shrinking below its content and spilling under the bottom.
    expect(block).not.toContain('min-h-0');
  });

  it('keeps the greeting centred when there is no composer to reach', () => {
    expect(starterLayout(true, false)).toEqual({
      column: DESKTOP_COLUMN,
      block: DESKTOP_BLOCK,
    });
  });
});
