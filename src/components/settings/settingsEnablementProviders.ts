import {
  selectSelectableProviders,
  type ModelPickerProvider,
} from '@/lib/provider/modelPickerVisibility';

/**
 * The provider list the settings entry feeds the shared enablement panel.
 *
 * The panel and the chat chooser must not disagree about who is on offer, so
 * the base is the same visible set the chooser shows: `selectSelectableProviders`
 * over the full live metadata - not the pickable-models subset the dropdown
 * narrows to, which would drop a provider whose every model is off. The clicked
 * provider is then substituted by the settings card's own rows - the live
 * repository rows with their enablement flags - at the position it already
 * holds, so the panel opens on its tab and the tabs switch. A provider chat
 * does not offer (hidden, or not yet reachable) is appended instead: the entry
 * still opens the panel on it, and the appended entry keeps the visibility it
 * came with, so nothing here changes what chat offers. Entries are deduplicated
 * by provider name, so a stale duplicate in the live metadata cannot become a
 * second tab.
 *
 * The projection is a view: the live metadata it is built from is never written.
 */
export function buildSettingsEnablementProviders<T extends ModelPickerProvider>(
  liveProviders: T[] | undefined,
  clicked: T,
): T[] {
  const visible = selectSelectableProviders(liveProviders);
  const result: T[] = [];
  let placed = false;
  for (const entry of visible) {
    if (entry.name === clicked.name) {
      // Substitute the clicked entry once, in place; a later same-name entry is
      // a stale duplicate and is dropped.
      if (!placed) {
        result.push(clicked);
        placed = true;
      }
      continue;
    }
    result.push(entry);
  }
  if (!placed) result.push(clicked);
  return result;
}
