/**
 * The one choice the model chooser makes about what is on screen: nothing, its
 * dropdown, or the panel that decides which models are on offer (#282).
 *
 * The dropdown is a Radix select popper and it keeps focus for as long as it is up;
 * the panel is a dialog. A dialog opened while the popper is still on screen ends up
 * fighting it for focus - the popper hands focus back to its own trigger when it
 * closes, over the dialog that has just taken it - so an entry that opens the panel
 * has to close the dropdown first. One value for both is what makes half-open
 * impossible rather than a call order a later edit can get wrong: asking for the
 * panel is what shuts the dropdown.
 */

import type { ModelMetadata, ProviderMetadata } from '@/lib/metadata/types';

export type ModelChooserView =
  | { kind: 'closed' }
  | { kind: 'dropdown' }
  /**
   * The panel. `providerName` is the tab an entry asked for; `null` leaves the
   * panel to open on the first provider it is offered.
   */
  | { kind: 'panel'; providerName: string | null };

/** Neither the dropdown nor the panel: also where both of them come back to. */
export const CHOOSER_CLOSED: ModelChooserView = { kind: 'closed' };

/** The dropdown on its own - a panel underneath an open popper cannot be reached. */
export const CHOOSER_DROPDOWN: ModelChooserView = { kind: 'dropdown' };

/**
 * The panel, on the tab the entry named - the greyed provider row names its
 * provider, the footer row of the dropdown names none. The dropdown is closed in
 * the same value, so no caller has to remember to close it.
 */
export function modelPanelView(providerName?: string | null): ModelChooserView {
  return { kind: 'panel', providerName: providerName ?? null };
}

/**
 * The provider a chooser selection belongs to.
 *
 * The dropdown's own value is `provider::model`, so an entry that opens the panel
 * can name its tab from the selection the chooser already holds instead of looking
 * a provider up again - and a selection that is missing or not a pair names no
 * provider, which leaves the panel on the first tab it is offered.
 */
export function providerNameFromSelection(
  selection?: string | null,
): string | null {
  if (!selection || !selection.includes('::')) return null;
  return selection.split('::')[0] || null;
}

/**
 * What one chooser search keeps a model for.
 *
 * The provider model id always counts, on every surface: it is what a row
 * selects and what the enablement panel shows, so a user who just read an id
 * in the panel can search for it in the chooser. The phone additionally
 * matches the friendlier spellings - the provider's display name and the
 * model label - because the phone list shows those and no id column.
 */
export function chooserModelMatches(
  query: string,
  provider: ProviderMetadata,
  model: ModelMetadata,
  android: boolean,
): boolean {
  if (
    model.name.toLowerCase().includes(query) ||
    provider.name.toLowerCase().includes(query)
  ) {
    return true;
  }
  if (!android) return false;
  return Boolean(
    provider.displayName?.toLowerCase().includes(query) ||
      model.label?.toLowerCase().includes(query),
  );
}
