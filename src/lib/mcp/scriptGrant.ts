import { invoke } from '@tauri-apps/api/core';
import {
  SCRIPT_RUN_TOOL,
  SCRIPT_SERVER,
} from '@/lib/mcp/nativeTools/androidScript';
import {
  conversationToolKey,
  hasConversationToolGrant,
  useConversationAccessStore,
} from '@/store/conversationAccessStore';
import { useScriptGrantStore } from '@/store/scriptGrantStore';

/**
 * The script execution grant (#324): default on for a fresh install, two levels,
 * and revocation cancels what is running.
 *
 * The conversation level is an ordinary conversation tool grant, so it reuses
 * the existing per-conversation access machinery; the global level is its own
 * persisted switch because it is a settings-page fact, not a trust level.
 * Both levels are read by the contribution's availability (advertising) and
 * re-checked by the adapter (execution), so a revoked grant stops the next
 * call and cancels the active job.
 */
export function scriptConversationGrantKey(): string {
  return conversationToolKey(SCRIPT_SERVER, SCRIPT_RUN_TOOL);
}

export function isScriptConversationGranted(conversationId: string): boolean {
  return hasConversationToolGrant(
    conversationId,
    SCRIPT_SERVER,
    SCRIPT_RUN_TOOL,
  );
}

export async function isScriptGloballyGranted(): Promise<boolean> {
  const store = useScriptGrantStore.getState();
  if (!store.initialized) await store._load();
  return useScriptGrantStore.getState().globalEnabled;
}

export async function isScriptExecutionEnabled(
  conversationId: string,
): Promise<boolean> {
  return (
    isScriptConversationGranted(conversationId) ||
    (await isScriptGloballyGranted())
  );
}

/** Cancels active script jobs; returns how many were signalled. */
export async function cancelScriptJobs(
  conversationId?: string,
): Promise<number> {
  try {
    const payload = conversationId ? { conversationId } : {};
    return await invoke<number>('script_cancel', { payload });
  } catch (error) {
    // A platform without the command (desktop) has no jobs to cancel.
    console.warn('[scriptGrant] script_cancel unavailable:', error);
    return 0;
  }
}

export async function setScriptConversationEnabled(
  conversationId: string,
  enabled: boolean,
): Promise<void> {
  const store = useConversationAccessStore.getState();
  if (enabled) {
    store.grantTool(conversationId, scriptConversationGrantKey());
    return;
  }
  store.revokeTool(conversationId, scriptConversationGrantKey());
  await cancelScriptJobs(conversationId);
}

/**
 * Revoke every conversation grant of one conversation and cancel the script
 * jobs it may have started (#324).
 *
 * The approval dialog's mode switch and revoke button, the tool card's
 * conversation-grant undo and the conversation teardown all drop the script
 * grant through the whole-conversation revoke instead of the script-scoped
 * `setScriptConversationEnabled(false)`; a revoked grant must not leave the
 * engine running until the job times out, so those paths share this helper
 * instead of each remembering the cancel.
 */
export function revokeConversationGrantsAndCancelScripts(
  conversationId: string,
): void {
  const id = String(conversationId || '').trim();
  if (!id) return;
  useConversationAccessStore.getState().revoke(id);
  void cancelScriptJobs(id);
}

export async function setScriptGlobalEnabled(enabled: boolean): Promise<void> {
  useScriptGrantStore.getState().setGlobalEnabled(enabled);
  if (!enabled) {
    await cancelScriptJobs();
  }
}
const SCRIPT_NETWORK_SCOPE = 'script_network';
const SCRIPT_NETWORK_TOOL = 'run';

/** The independent script-network grant key (#326). */
export function scriptNetworkConversationGrantKey(): string {
  return conversationToolKey(SCRIPT_NETWORK_SCOPE, SCRIPT_NETWORK_TOOL);
}

export function isScriptNetworkConversationGranted(
  conversationId: string,
): boolean {
  return hasConversationToolGrant(
    conversationId,
    SCRIPT_NETWORK_SCOPE,
    SCRIPT_NETWORK_TOOL,
  );
}

export async function isScriptNetworkGloballyGranted(): Promise<boolean> {
  const store = useScriptGrantStore.getState();
  if (!store.initialized) await store._load();
  return useScriptGrantStore.getState().globalNetworkEnabled === true;
}

/** Network is independent of script execution; both are required for fetch. */
export async function isScriptNetworkEnabled(
  conversationId: string,
): Promise<boolean> {
  return (
    isScriptNetworkConversationGranted(conversationId) ||
    (await isScriptNetworkGloballyGranted())
  );
}

export async function setScriptNetworkConversationEnabled(
  conversationId: string,
  enabled: boolean,
): Promise<void> {
  const store = useConversationAccessStore.getState();
  if (enabled) {
    store.grantTool(conversationId, scriptNetworkConversationGrantKey());
    return;
  }
  store.revokeTool(conversationId, scriptNetworkConversationGrantKey());
  await cancelScriptJobs(conversationId);
}

export async function setScriptNetworkGlobalEnabled(
  enabled: boolean,
): Promise<void> {
  useScriptGrantStore.getState().setGlobalNetworkEnabled(enabled);
  if (!enabled) await cancelScriptJobs();
}
