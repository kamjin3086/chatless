/**
 * The assembly deps of a phone build, shared by the patrols that must cover its manifest
 * (#269): the phone is the heavier manifest - four extra groups, their presence predicates
 * answering "yes" - so it is the one whose tools get cross-checked against the risk table,
 * the approval buckets, the i18n catalogs and the card metadata.
 *
 * `mounted` answers "does this chat already hold the folder / document / photo batch?". It
 * defaults to no, because a patrol that walks every contributed tool wants the manifest, not
 * a conversation; the discoverability assertions are the ones that ask for yes.
 */
export function phoneAssemblyDeps(mounted = false) {
  return {
    knowledge: { hasConversationKnowledge: async () => true },
    web: { isWebSearchEnabled: () => true },
    android: {
      isAndroidPlatform: () => true,
      hasAuthorizedFolders: async () => mounted,
      hasAttachedDocument: async () => mounted,
      hasSelectedPhotos: async () => mounted,
    },
  };
}
