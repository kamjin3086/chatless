import { specializedStorage } from '@/lib/storage';
import { THINKING_LEVELS } from '@/lib/llm/thinkingLevels';
import type { ModelParameterPatch } from '@/types/model-params';

/** Stars seed a new conversation, never an existing conversation's next request. */
export async function initialThinkingParameters(): Promise<ModelParameterPatch> {
  const stored = await specializedStorage.models
    .getDefaultThinkingLevel()
    .catch(() => null);
  const level = THINKING_LEVELS.find((value) => value === stored);
  return level && level !== 'auto'
    ? { enableThinkingLevel: true, thinkingLevel: level }
    : {};
}

export async function newChatDefaults(
  modelId: string,
  providerName?: string,
  draft?: ModelParameterPatch,
) {
  const placeholder =
    !providerName &&
    (!modelId || modelId === 'default' || modelId === 'default-model');
  const [pair, params] = await Promise.all([
    placeholder
      ? specializedStorage.models.getDefaultModelPair().catch(() => null)
      : null,
    draft ?? initialThinkingParameters(),
  ]);
  return {
    modelId: pair?.modelId || modelId,
    providerName: pair?.provider || providerName,
    params,
  };
}
