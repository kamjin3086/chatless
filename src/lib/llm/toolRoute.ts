import type { BaseProvider } from './providers/BaseProvider';
import { ProviderRegistry } from './ProviderRegistry';
import { resolveThinkingModelName } from './thinkingLevels';

export type ToolAdapter =
  | 'openai-compatible'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'deepseek'
  | 'openai-responses'
  | 'ollama'
  | 'multi'
  | 'unknown';

/** Shared by the interpreter and the agent. Never infer a serializer from a user label. */
export async function configuredDelegate(provider: string, model: string) {
  const {
    specializedStorage: { models },
  } = await import('@/lib/storage');
  const value =
    (await models.getModelStrategy(provider, model)) ||
    (await models.getProviderDefaultStrategy(provider));
  switch (value) {
    case 'anthropic':
    case 'gemini':
    case 'openai':
    case 'openai-compatible':
    case 'openai-responses':
    case 'deepseek':
      return value;
    default:
      return null;
  }
}

// The multi wrapper looks up the post-effort alias when no upstream override applies.
export async function multiDelegate(provider: string, wireModel: string) {
  const { specializedStorage } = await import('@/lib/storage');
  const value = await specializedStorage.models.getModelStrategy(
    provider,
    wireModel,
  );
  switch (value) {
    case 'anthropic':
    case 'gemini':
    case 'openai':
    case 'openai-responses':
    case 'deepseek':
      return value;
    default:
      return 'openai-compatible' as const;
  }
}

export async function usesRegisteredAdapter(provider: string) {
  const { providerRepository } = await import(
    '@/lib/provider/ProviderRepository'
  );
  const original = (await providerRepository.getAll()).find(
    (p) => p.name === provider,
  );
  return !!original && !original.requiresKey && original.strategy !== 'multi';
}

export async function toolRoute(
  provider: string,
  model: string,
  options: Record<string, any>,
) {
  const { initializeLLM } = await import('./index');
  if (!(await initializeLLM()))
    throw new Error('Provider initialization failed');
  const registered = ProviderRegistry.get(provider);
  if (!registered) throw new Error('Provider unavailable');
  const configured = await configuredDelegate(provider, model);
  const delegated = configured && !(await usesRegisteredAdapter(provider));
  const wireModel = resolveThinkingModelName({
    model,
    level: options.thinkingLevel,
    suffixes: options.thinkingModelSuffixes,
  });
  const adapter: ToolAdapter = delegated
    ? configured
    : registered.toolAdapter === 'multi'
      ? await multiDelegate(provider, wireModel)
      : registered.toolAdapter;
  // Keep the destination inside a closure, never in provider options or diagnostics.
  const sameDestination = registered.captureDestination();
  return {
    adapter,
    wireModel,
    host: registered.destinationHost(),
    sameDestination,
    matches(previous: { sameDestination: (adapter: BaseProvider) => boolean }) {
      return previous.sameDestination(registered);
    },
    assertRoute(actual: BaseProvider, actualModel: string) {
      const actualAdapter = actual.toolAdapter;
      if (
        actualAdapter !== adapter ||
        actualModel !== wireModel ||
        !sameDestination(actual)
      )
        throw new Error('Tool route changed; start a new turn');
    },
  };
}
