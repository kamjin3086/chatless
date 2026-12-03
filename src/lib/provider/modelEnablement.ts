/**
 * Model enablement - which models of a provider the user actually picked.
 *
 * The decision is stored per provider as a `模型id -> true/false` map (see
 * `specializedStorage.models.setModelEnablement`). A model id is enabled when
 * the record says so, and nothing else is: a fetched list arrives unticked, and
 * the only exception is an id in the provider's built-in static seed list, which
 * reads as enabled because seeding the built-in models is what makes a provider
 * usable the moment it is enabled.
 *
 * Absence is meaningful, so nothing here fills it with a default: a missing key
 * stays "no decision recorded" and a missing record for the whole provider is
 * handled here at read time, not by writing anything.
 */

/** Stored map of `model id -> enabled`. A missing key means "no decision". */
export type ModelEnablementRecord = Record<string, boolean>;

/**
 * Whether one model is enabled.
 *
 * `staticSeedIds` is the provider's built-in list: those ids read as enabled
 * until the user says otherwise, so an explicit `false` still beats them.
 */
export function isModelEnabled(
  modelId: string,
  record: ModelEnablementRecord | null | undefined,
  staticSeedIds?: readonly string[],
): boolean {
  // A model id is arbitrary user data, so only own keys count: a model named
  // `constructor` must not read the inherited object member as a tick.
  if (record && Object.prototype.hasOwnProperty.call(record, modelId)) {
    return record[modelId] === true;
  }
  return staticSeedIds?.includes(modelId) ?? false;
}

/**
 * The model rows a provider offers, each with its effective `enabled` flag.
 *
 * Rows are copied rather than mutated so the caller keeps ownership of what it
 * handed in; unrelated fields ride through untouched.
 */
export function resolveModelEnablement<T extends { name: string }>(
  models: readonly T[],
  record: ModelEnablementRecord | null | undefined,
  staticSeedIds?: readonly string[],
): Array<T & { enabled: boolean }> {
  return models.map((model) => ({
    ...model,
    enabled: isModelEnabled(model.name, record, staticSeedIds),
  }));
}
