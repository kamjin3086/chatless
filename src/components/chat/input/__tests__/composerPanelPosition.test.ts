import { describe, expect, it } from 'vitest';
import { composerPanelPosition } from '../panel-styles';

// The panel spans the composer that triggered it: same width, left edges
// aligned, so it never floats as a narrower sheet over the input box.
describe('composer panel placement', () => {
  it('spans the composer and opens above a bottom-docked composer', () => {
    expect(
      composerPanelPosition(
        { left: 240, width: 600, top: 590, bottom: 650 },
        1000,
        720,
      ),
    ).toEqual({ left: 240, width: 600, bottom: 138, maxHeight: 574 });
  });

  it('opens below the composer when there is more room there', () => {
    expect(
      composerPanelPosition(
        { left: 160, width: 540, top: 190, bottom: 245 },
        900,
        580,
      ),
    ).toEqual({ left: 160, width: 540, top: 253, maxHeight: 319 });
  });

  it('clamps to the viewport when the composer is wider than the space left', () => {
    expect(
      composerPanelPosition(
        { left: 12, width: 400, top: 215, bottom: 280 },
        320,
        500,
      ),
    ).toEqual({ left: 8, width: 304, top: 288, maxHeight: 204 });
  });
});
