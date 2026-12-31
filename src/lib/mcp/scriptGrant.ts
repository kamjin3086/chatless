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
 * The script execution grant (#324): default off, two levels, and revocation
 * cancels what is running.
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

export async function setScriptGlobalEnabled(enabled: boolean): Promise<void> {
  useScriptGrantStore.getState().setGlobalEnabled(enabled);
  if (!enabled) {
    await cancelScriptJobs();
  }
}
