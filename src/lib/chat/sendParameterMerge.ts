import { takeMessageScope } from '@/lib/chat/messageThinkingScope';
import {
  foldMessageScopeIntoSession,
  migrateLegacyThinkingBoolean,
  readThinkingChoice,
} from '@/lib/chat/thinkingScope';
import {
  ModelParametersService,
  sanitizeParameterPatch,
} from '@/lib/model-parameters';
import { specializedStorage } from '@/lib/storage';
/**
 * The one place a send's conversation-level parameters get settled.
 *
 * Two send paths used to do this themselves and had already drifted: one honoured a
 * conversation's "switch this off" flags, the regenerate path carried its own shorter list
 * that never learned about thinking, so a conversation could turn thinking off for a normal
 * message and get it back on a regeneration. Whatever the message that triggered a run, the
 * parameters behind it must be the same, so both paths call this.
 */
import type {
  ModelParameterPatch,
  ModelParameters,
} from '@/types/model-params';

/**
 * What a send should carry for this conversation, as a patch: session bag, plus the
 * one-shot message choice folded over it, minus anything untrustworthy. It is deliberately
 * not a complete object - "this scope has no opinion about temperature" is carried by the
 * key being absent, and the caller decides what that means against the model's own bag.
 * The bag is cleaned here too, not because storage skipped it, but because a one-shot
 * choice reaches this function from memory and has never been through the store at all.
 */
export async function resolveConversationParameters(args: {
  conversationId: string;
  provider: string;
  modelId: string;
  sessionParams?: Partial<ModelParameters> | null;
  /**
   * False for a regeneration or a continued run: a one-shot belongs to the message the user
   * was about to send, and spending it on a run that revises an older answer would leave the
   * next real message with nothing.
   */
  applyMessageScope?: boolean;
}): Promise<ModelParameterPatch | null> {
  const { conversationId, provider, modelId } = args;
  // Consumed here, so the choice applies to this run and to no later one.
  const messageParams =
    args.applyMessageScope === false ? null : takeMessageScope(conversationId);
  const session = args.sessionParams ?? null;
  const migrated =
    session === null
      ? {}
      : migrateLegacyThinkingBoolean({ provider, modelId, params: session })
          .params;
  const settled = messageParams
    ? foldMessageScopeIntoSession(migrated, messageParams)
    : migrated;
  let clean = sanitizeParameterPatch(settled);
  // The global level the quick switch remembers answers when neither the message nor
  // the conversation has an opinion, and it answers before the model's own bag: a
  // new conversation opens on the default, not on auto.
  if (readThinkingChoice(clean) === 'inherit') {
    try {
      const def = await specializedStorage.models.getDefaultThinkingLevel();
      if (def && def !== 'auto') {
        clean =
          sanitizeParameterPatch({
            ...(clean ?? {}),
            enableThinkingLevel: true,
            thinkingLevel: def,
          }) ?? clean;
      }
    } catch (_) {}
  }
  return clean != null && Object.keys(clean).length > 0 ? clean : null;
}

/**
 * The merged request options for one send: the model's bag, minus what the conversation
 * switched off, plus the conversation's own overrides. Both the send path and the session
 * dialog's preview call this, so the preview cannot drift from what is sent.
 */
export function mergeSessionParameterOptions(
  model: ModelParameterPatch,
  session: ModelParameterPatch | null | undefined,
): Record<string, any> {
  return ModelParametersService.assembleChatOptions(model, session);
}
