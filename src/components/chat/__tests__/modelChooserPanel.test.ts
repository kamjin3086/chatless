import { describe, expect, it } from 'vitest';
import {
  CHOOSER_CLOSED,
  CHOOSER_DROPDOWN,
  modelPanelView,
  providerNameFromSelection,
} from '../modelChooserPanel';

describe('model chooser view', () => {
  it('is one value for the dropdown and the panel', () => {
    expect(CHOOSER_CLOSED).toEqual({ kind: 'closed' });
    expect(CHOOSER_DROPDOWN).toEqual({ kind: 'dropdown' });
    // The panel carries its tab in the same value that shuts the dropdown, so an
    // entry cannot open the panel and leave the popper up (the focus fight).
    expect(modelPanelView('Off')).toEqual({
      kind: 'panel',
      providerName: 'Off',
    });
    // The footer row names no provider unless the chooser knows one; the panel
    // then opens on the first provider it is offered.
    expect(modelPanelView()).toEqual({ kind: 'panel', providerName: null });
  });
});

describe('provider name of a chooser selection', () => {
  it('reads the provider the dropdown selected', () => {
    expect(providerNameFromSelection('Provider-Custom::Model-$&-V1')).toBe(
      'Provider-Custom',
    );
    // A bare model id - what a chooser holds before a pair is known - names no
    // provider, and neither does nothing at all.
    expect(providerNameFromSelection('Model-$&-V1')).toBeNull();
    expect(providerNameFromSelection(null)).toBeNull();
    expect(providerNameFromSelection(undefined)).toBeNull();
  });
});
