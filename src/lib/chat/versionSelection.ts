import type { Message } from '@/types/chat';

/**
 * #214: manual version selection for a versioned assistant group.
 *
 * The pick lives in the mounted ChatMessageList, not in the group component:
 * react-virtuoso unmounts group items outside the viewport, and component-local state
 * died with them, silently snapping the switcher back to the newest version. The list
 * keeps a sparse record of manual picks - only groups the user actually switched -
 * keyed by group id and scoped to the chat the pick was made in.
 *
 * Validation happens at render time, never in an effect that sweeps the message list:
 * a pick applies only while its chat still matches, the group's newest id is unchanged
 * (so a retry auto-selects the new newest immediately) and the picked id still exists
 * in the group.
 */

/** One manual version pick, recorded when the user taps the switcher. */
export interface VersionPick {
  /** Chat the pick was made in; a pick never applies to another chat. */
  chatId: string;
  /** Newest version id of the group at pick time; a change means a retry appended a version. */
  latestId: string;
  /** The version message id the user picked. */
  selectedId: string;
}

/** Sparse manual picks of one mounted list, keyed by version group id. */
export type ManualVersionPicks = Record<string, VersionPick>;

/** Pick state of one mounted list, tagged with the chat it belongs to. */
export interface VersionPickState {
  chatId: string;
  picks: ManualVersionPicks;
}

/**
 * Index of the version to show: the manual pick while it still applies, else the newest.
 * The result is a position in the displayed (sorted) array, so gaps in version_index
 * cannot shift what the switcher shows.
 */
export function resolveVersionedIndex(
  sorted: Message[],
  pick: VersionPick | undefined,
  chatId: string,
): number {
  if (sorted.length === 0) return -1;
  const newest = sorted.length - 1;
  if (pick && pick.chatId === chatId && pick.latestId === sorted[newest].id) {
    const idx = sorted.findIndex((m) => m.id === pick.selectedId);
    if (idx >= 0) return idx;
  }
  return newest;
}

/**
 * Record a manual pick. Picks recorded in another chat are dropped instead of carried
 * over, so a previous chat's state is never retained in the current one.
 */
export function recordVersionPick(
  prev: VersionPickState,
  chatId: string,
  groupId: string,
  latestId: string,
  selectedId: string,
): VersionPickState {
  const base = prev.chatId === chatId ? prev.picks : {};
  return {
    chatId,
    picks: { ...base, [groupId]: { chatId, latestId, selectedId } },
  };
}
