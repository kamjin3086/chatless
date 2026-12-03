/**
 * Which providers, and which model rows of a provider, the chat model picker offers.
 *
 * The picker used to hide every provider that "requires a key" but has no key
 * recorded, which also hid providers the user had just added by hand: a local
 * OpenAI-compatible endpoint usually needs no key at all, so it never appeared
 * in the picker even though it was configured and its models had been fetched.
 * Whether a provider needs a key is a static guess (`strategy !== 'ollama'`),
 * so it cannot be the only signal that makes a configured provider reachable.
 *
 * The row rule sits here for the same reason: whether a model may be picked is the
 * user's decision (`enabled`), and one spelling of it is what keeps the chooser,
 * the auto-selection ladder and the empty state from disagreeing.
 */

export interface ModelPickerProvider {
  /** Provider key as stored in the repository (stable identifier). */
  name: string;
  /** Explicit user decision to hide the provider from the UI. */
  isVisible?: boolean;
  /** True when the user created the provider themselves. */
  isUserAdded?: boolean;
  /** Static guess: does this provider need an API key? */
  requiresApiKey?: boolean;
  /** Provider-level key copy kept in the repository for display. */
  default_api_key?: string | null;
  /** Per-model key copies (model-level overrides) and their enablement flag. */
  models?: Array<ModelPickerModel & { api_key?: string | null }>;
}

/**
 * A model row as the picker reads it.
 *
 * `enabled` is the effective flag the repository resolved for the row. Absence is
 * not a decision: a row that came from a projection with no say about enablement
 * stays on offer, and only an explicit `false` takes it away.
 */
export interface ModelPickerModel {
  /** Model id as stored in the repository - the value a row selects. */
  name?: string;
  enabled?: boolean;
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * A provider is offered when the user has not hidden it and there is a reason
 * to believe it can answer: it needs no key, a key is configured, or the user
 * added it deliberately and can still fix its configuration from the picker.
 */
export function isProviderSelectable(provider: ModelPickerProvider | undefined | null): boolean {
  if (!provider) return false;
  if (provider.isVisible === false) return false;
  if (provider.isUserAdded) return true;
  if (provider.requiresApiKey === false) return true;
  if (hasText(provider.default_api_key)) return true;
  return Array.isArray(provider.models)
    && provider.models.some((model) => hasText(model?.api_key));
}

export function selectSelectableProviders<T extends ModelPickerProvider>(providers: T[] | undefined): T[] {
  return (providers || []).filter((provider) => isProviderSelectable(provider));
}

/**
 * Whether one model row is on offer in the picker.
 *
 * The enablement decision belongs to the user, so the picker is the place where
 * a model they turned off has to stop being selectable - and it has to be the
 * same rule everywhere the chooser is fed, otherwise a disabled model keeps being
 * auto-selected, keeps its label in the composer and stays sendable. A missing row
 * is nothing to pick, which is the answer for no provider too.
 */
export function isModelPickable(model: ModelPickerModel | undefined | null): boolean {
  if (!model) return false;
  return model.enabled !== false;
}

/** The rows of one provider that the chooser may offer, in the provider's own order. */
export function selectPickableModels<T extends ModelPickerModel>(models: readonly T[] | undefined | null): T[] {
  if (!Array.isArray(models)) return [];
  return models.filter((model) => isModelPickable(model));
}

/**
 * Whether a provider has anything to select.
 *
 * Being offered and having something to pick are two questions: a visible provider
 * whose every model is disabled is still offered - as a row that cannot be picked -
 * so that the user sees the provider they configured rather than a vanished one.
 */
export function hasPickableModels(provider: ModelPickerProvider | undefined | null): boolean {
  const models = provider?.models;
  return Array.isArray(models) && models.some((model) => isModelPickable(model));
}
