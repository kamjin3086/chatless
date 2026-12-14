import { isModelPickable } from '@/lib/provider/modelPickerVisibility';
import type { ModelPickerProvider } from '@/lib/provider/modelPickerVisibility';

/**
 * Where one send routes: one provider, and one model row of that provider.
 *
 * A model id alone does not name a destination - two providers can offer the
 * same id, and the enablement decision belongs to the row, under its own
 * provider. Validity is therefore only ever a question about the pair.
 */
export interface SendModelPair {
  provider: string;
  modelId: string;
}

/** The conversation row a retry replays, as far as the send target is concerned. */
export interface RetryConversationSource {
  model_id: string;
  model_provider?: string;
}

/** The composer's explicit selection; the provider may be empty until the picker settles. */
export interface SelectedModelSource {
  provider: string;
  modelId: string | null;
}

/**
 * Whether the picker's live list still offers this exact row under this exact
 * provider.
 *
 * The row rule is the chooser's own (`isModelPickable`): a row the user turned
 * off (`enabled === false`) is not on offer, and neither is a row that is
 * gone - a retired model is dropped from the provider's list, so it arrives
 * here as missing rather than as a flagged row. A provider the repository no
 * longer carries offers nothing either.
 *
 * Provider-qualified on purpose: another provider offering the same id does
 * not make this pair valid. There is no fallback - a pair that fails here is
 * refused, never re-pointed at a same-id row under a different provider.
 */
export function isSendModelPairOffered(
  allMetadata: readonly ModelPickerProvider[] | undefined | null,
  pair: SendModelPair | null | undefined,
): boolean {
  if (!pair || !pair.provider || !pair.modelId) return false;
  const provider = (allMetadata ?? []).find((p) => p?.name === pair.provider);
  if (!provider) return false;
  const row = (provider.models ?? []).find((m) => m?.name === pair.modelId);
  return isModelPickable(row);
}

/**
 * The pair a fresh send uses: the composer's explicit selection, exactly as
 * the user picked it.
 *
 * No last-used pair, no first-provider search: the send goes where the picker
 * points, and if that pair is not an offered row of its own provider the send
 * is refused instead of being re-pointed at a same-id row elsewhere.
 */
export function resolveExplicitSendTarget(
  allMetadata: readonly ModelPickerProvider[] | undefined | null,
  selected: SelectedModelSource,
): SendModelPair | null {
  const pair: SendModelPair = {
    provider: selected.provider,
    modelId: selected.modelId ?? '',
  };
  return isSendModelPairOffered(allMetadata, pair) ? pair : null;
}

/**
 * The pair a retry replays: the conversation's own provider and model.
 *
 * A row that predates `model_provider` carries no provider of its own. The
 * only pair that may stand in for it is the composer's current selection, and
 * only when that selection names the same model. Anything else - a model the
 * user turned off, a retired id, an empty model, a provider the repository no
 * longer has - is refused rather than silently re-pointed at a same-id row
 * under another provider or at the global default.
 */
export function resolveRetrySendTarget(
  allMetadata: readonly ModelPickerProvider[] | undefined | null,
  conversation: RetryConversationSource | null | undefined,
  selected: SelectedModelSource,
): SendModelPair | null {
  if (!conversation) return null;
  const modelId = conversation.model_id ?? '';
  let pair: SendModelPair;
  if (conversation.model_provider) {
    pair = { provider: conversation.model_provider, modelId };
  } else if (selected.provider && modelId && modelId === selected.modelId) {
    pair = { provider: selected.provider, modelId };
  } else {
    return null;
  }
  return isSendModelPairOffered(allMetadata, pair) ? pair : null;
}
