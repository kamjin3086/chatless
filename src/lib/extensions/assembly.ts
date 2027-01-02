/**
 * Assembly entry: the sanctioned seam where concrete extensions are wired with
 * their real dependencies and the registry is built once (§4.3: core modules
 * import only this, never the manifest internals).
 *
 * The knowledge data-presence predicate previously lived inline inside
 * promptBuilder's hand-written knowledge mount query (attachment store +
 * document mapping count); it is moved here verbatim, catch included, so PR B
 * changes the mechanism without touching the behavior (plan §10 phase 2
 * compatibility requirement).
 */
import { buildExtensionRegistry } from './registry';
import { assembleBuiltinExtensions } from './builtin';
import { ANDROID_EXTENSION_ID } from './android/contribution';
import { normalizeServerName } from '@/lib/mcp/toolNaming';
import { isScriptExecutionEnabled } from '@/lib/mcp/scriptGrant';
import { isAndroidTauri } from '@/lib/utils/runtimePlatform';
import { webSearchForChat } from '@/lib/websearch/availability';
import { useNetworkPreferences } from '@/store/networkPreferences';
import { useWebSearchStore } from '@/store/webSearchStore';
import type { ExtensionRegistry } from './registry';

let registry: ExtensionRegistry | null = null;

/**
 * Lazily built on first use: the manifest is static and fully validated by the
 * contract tests, so a broken contribution surfaces in CI, not at runtime.
 * If a future bootstrap wants startup-time validation, calling this from app
 * init is the one-line change (review note PR B: lazy init accepted).
 */
export function getExtensionRegistry(): ExtensionRegistry {
  if (!registry) {
    registry = buildExtensionRegistry(
      assembleBuiltinExtensions({
        knowledge: { hasConversationKnowledge },
        web: { isWebSearchEnabled },
        android: {
          isAndroidPlatform: () => isAndroidTauri(),
          hasAuthorizedFolders: hasAndroidAuthorizedFolders,
          hasAttachedDocument: hasAndroidAttachedDocument,
          hasSelectedPhotos: hasAndroidSelectedPhotos,
        },
        script: {
          isAndroidPlatform: () => isAndroidTauri(),
          isScriptExecutionEnabled,
        },
      }),
      { isEnabled: isExtensionEnabled },
    );
  }
  return registry;
}

/** For tests: drop the lazily built singleton. */
export function resetExtensionRegistry(): void {
  registry = null;
}

async function hasConversationKnowledge(
  conversationId?: string,
): Promise<boolean> {
  if (!conversationId) return false;
  try {
    const { useConversationAttachmentStore } = await import(
      '@/store/conversationAttachmentStore'
    );
    const kb = useConversationAttachmentStore
      .getState()
      .getKnowledgeBase(conversationId);
    const { DatabaseService } = await import(
      '@/lib/database/services/DatabaseService'
    );
    const rows = await DatabaseService.getInstance()
      .getDbManager()
      .select<{ n: number }>(
        'SELECT COUNT(*) AS n FROM conversation_document_mappings WHERE conversation_id = ?',
        [conversationId],
      );
    return !!(kb?.id || Number(rows[0]?.n || 0) > 0);
  } catch {
    return false;
  }
}

/** Use the same conversation-specific policy for discovery, prompting and execution. */
function isWebSearchEnabled(conversationId?: string): boolean {
  return webSearchForChat(
    useWebSearchStore.getState(),
    useNetworkPreferences.getState(),
    conversationId,
  ).enabled;
}

/**
 * Which extensions this build can run.
 *
 * Registration says a name is spoken for; this says the capability exists here. The phone's
 * tools are the one case with a platform answer, and it is asked live rather than baked into
 * the build, so the registry describes one application instead of one per start-up order.
 */
function isExtensionEnabled(id: string): boolean | undefined {
  return id === ANDROID_EXTENSION_ID ? isAndroidTauri() : undefined;
}

/**
 * The three phone presence checks, as injected closures.
 *
 * Each one is a question to the Kotlin side, so the module is imported lazily: §8.1 forbids
 * a shared entry point from importing a native module at top level, and a desktop must not
 * pay for - or break on - a bridge it does not have.
 */
async function hasAndroidAuthorizedFolders(): Promise<boolean> {
  const { hasAndroidAuthorizedFolders: check } = await import(
    '@/lib/documents/android/androidAuthorizedRoots'
  );
  return check();
}

async function hasAndroidAttachedDocument(
  conversationId?: string,
): Promise<boolean> {
  const { hasAndroidDocumentAttachment } = await import(
    '@/lib/documents/android/androidDocumentAttachment'
  );
  return hasAndroidDocumentAttachment(conversationId);
}

async function hasAndroidSelectedPhotos(
  conversationId?: string,
): Promise<boolean> {
  const { hasAndroidPhotoBatchSelection } = await import(
    '@/lib/android/androidPhotoBatch'
  );
  return hasAndroidPhotoBatchSelection(conversationId);
}

/**
 * Does this call belong to the phone's own tools?
 *
 * The approval gate asks this instead of keeping its own list of Android tool names. The
 * identity is the manifest's; the rule - that these calls need no card, because the user
 * authorized the folder or the attachment outside this chat - stays in `policy.ts`. Answered
 * from the enabled view, so a desktop gets `false` for every one of them exactly as before.
 */
export function androidNativeCall(server: string, tool: string): boolean {
  const registry = getExtensionRegistry();
  const extension = registry.extensions.get(ANDROID_EXTENSION_ID);
  if (!extension) return false;
  const enabled = new Set(registry.enabledGroups().map((g) => g.id));
  return (
    registry.toolFor(
      server,
      tool,
      extension.toolGroups.filter((group) => enabled.has(group.id)),
    ) !== undefined
  );
}

/**
 * Server-name spellings owned by registered contributions (raw + canonical,
 * e.g. `web` and `web_search`). Config-time checks (load normalization, the
 * settings UI) treat them like reserved names: the bridge routes these
 * servers first, so an external server under a claimed name could never
 * execute - renaming at config time beats a silently uncallable server.
 */
export function claimedExternalServerNames(): string[] {
  const names: string[] = [];
  for (const g of getExtensionRegistry().groups()) {
    const raw = String(g.server).trim().toLowerCase();
    if (!raw) continue;
    names.push(raw);
    const canon = normalizeServerName(g.server);
    if (canon !== raw) names.push(canon);
  }
  return names;
}
