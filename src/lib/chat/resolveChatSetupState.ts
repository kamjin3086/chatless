import type { ProviderMetadata } from '@/lib/metadata/types';
import {
  hasPickableModels,
  selectPickableModels,
} from '@/lib/provider/modelPickerVisibility';
import type { ChatSetupState } from '@/components/chat/ChatEmptyState';

/**
 * What the chat screen is able to offer right now.
 *
 * Two questions are kept apart on purpose. Is there anything to pick at all -
 * `nothing_enabled` says a provider is configured and every one of its models is
 * turned off, which the empty state answers by pointing at the chooser rather
 * than at settings. And is the model this conversation points at still one of the
 * offered ones - a model disabled since the conversation last sent is `no_model`,
 * not `ready`, because sending with it would be a send nobody enabled.
 *
 * Both ask the picker's own rule (`modelPickerVisibility`), so the screen cannot
 * disagree with the list the user is choosing from.
 */
export function resolveChatSetupState(
  llmInitialized: boolean,
  allMetadata: ProviderMetadata[],
  selectedModelId: string | null
): ChatSetupState {
  if (!llmInitialized) return 'initializing';
  if (!allMetadata || allMetadata.length === 0) return 'no_provider';
  if (!allMetadata.some((p) => hasPickableModels(p))) return 'nothing_enabled';
  if (!selectedModelId) return 'no_model';
  const stillOffered = allMetadata.some((p) =>
    selectPickableModels(p.models).some((m) => m.name === selectedModelId),
  );
  return stillOffered ? 'ready' : 'no_model';
}
