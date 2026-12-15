/**
 * Resolving the selections a model going away invalidates (#273).
 *
 * One rule covers unchecking and retirement alike: when the model a conversation
 * is sending with, or the global default, is among the ids that just went off
 * under a provider, that selection stops using it. The conversation row and the
 * per-conversation pick in `model-usage.json` both go, so the conversation
 * really ends up with no model instead of falling back onto a model the user
 * turned off or the endpoint stopped offering; the global default goes with them.
 *
 * This is the cleanup and nothing else: it writes no enablement, raises no toast
 * and never reaches the fetch service. The caller decides what the user is told -
 * the uncheck toast names the models that went off, and the refresh's removal
 * notice names the ids the endpoint stopped offering.
 */
import { specializedStorage } from '@/lib/storage';
import { useChatStore } from '@/store/chatStore';

export interface ClearedModelSelections {
  clearedCurrentModel: boolean;
  clearedDefault: boolean;
}

/**
 * Drop the selections that point at `ids` under `providerName`, and report which
 * ones went.
 *
 * Both selections are resolved against the provider and the ids at call time: an
 * identically named model under another provider is left alone, and ids nobody
 * is using clear nothing.
 */
export async function clearModelSelections(
  providerName: string,
  ids: readonly string[],
): Promise<ClearedModelSelections> {
  return {
    clearedCurrentModel: await clearConversationModel(providerName, ids),
    clearedDefault: await clearDefaultModel(providerName, ids),
  };
}

/**
 * Drop the model the current conversation is sending with.
 *
 * The conversation row is what the send path reads, so the row decides. When it
 * points at a model that just went off, both records go - the row, and the
 * per-conversation pick in `model-usage.json` that the chooser reads first - so
 * the conversation really ends up with no model instead of falling back onto the
 * model that was just turned off or retired.
 */
async function clearConversationModel(
  providerName: string,
  turnedOff: readonly string[],
): Promise<boolean> {
  const { currentConversationId, conversations, updateConversation } =
    useChatStore.getState();
  const conversation = conversations.find(
    (conversation) => conversation.id === currentConversationId,
  );
  if (!conversation || conversation.model_provider !== providerName)
    return false;
  if (!conversation.model_id || !turnedOff.includes(conversation.model_id))
    return false;

  await updateConversation(conversation.id, {
    model_id: '',
    // The row type spells "no provider" an absent value, the same way the model-change
    // path clears it; the column itself ends up NULL either way.
    model_provider: undefined,
    model_full_id: '',
  });
  await specializedStorage.models.removeConversationSelectedModel(
    conversation.id,
  );
  return true;
}

/** Drop the global default when it is one of the models that went off. */
async function clearDefaultModel(
  providerName: string,
  turnedOff: readonly string[],
): Promise<boolean> {
  const pair = await specializedStorage.models.getLastSelectedModelPair();
  if (
    !pair ||
    pair.provider !== providerName ||
    !turnedOff.includes(pair.modelId)
  ) {
    return false;
  }
  await specializedStorage.models.removeLastSelectedModelPair();
  return true;
}
