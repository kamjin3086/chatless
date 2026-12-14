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

/**
 * A removal set bigger than this is not applied until the user confirms it. The
 * other half of the guard is half of the current list, whichever asks first.
 */
export const MODEL_REMOVAL_CONFIRMATION_LIMIT = 20;

/** What one endpoint answer decides for the stored model list. */
export interface ModelListMergePlan {
  /** ids the endpoint offers that the list does not have; they arrive unticked */
  added: string[];
  /** ids the endpoint no longer offers, built-in seeds excepted */
  removed: string[];
  /** the endpoint answered with no models at all: an outage, not a retirement */
  empty: boolean;
  /** the removal set is big enough that it must be confirmed before it applies */
  needsConfirm: boolean;
}

/**
 * The merge decision for one successful answer: which ids arrive, which go.
 *
 * The caller owns the list, so nothing here writes anything - the service applies
 * the plan and cleans up the side records of the retired ids. A built-in seed is
 * never a removal: it was written when the provider was enabled, not by the
 * endpoint, and it would be re-seeded at the next start anyway.
 */
export function planModelListMerge(input: {
  /** the ids the list holds today, in its own order */
  current: readonly string[];
  /** the ids the endpoint offered, in the order it offered them */
  offered: readonly string[];
  /** the provider's built-in ids, which no refresh may remove */
  staticSeedIds?: readonly string[];
}): ModelListMergePlan {
  const offered = new Set(input.offered);
  if (offered.size === 0) {
    return { added: [], removed: [], empty: true, needsConfirm: false };
  }

  const held = new Set(input.current);
  const seeds = new Set(input.staticSeedIds ?? []);
  const added = [...offered].filter((id) => !held.has(id));
  const removed = input.current.filter(
    (id) => !offered.has(id) && !seeds.has(id),
  );

  return {
    added,
    removed,
    empty: false,
    needsConfirm:
      removed.length > MODEL_REMOVAL_CONFIRMATION_LIMIT ||
      removed.length > input.current.length / 2,
  };
}

/**
 * One model as a bulk operation sees it: its id, and whether it is ticked right now.
 *
 * `enabled` is the effective flag the panel is showing - what `resolveModelEnablement`
 * or `ModelRepository` produced - because a bulk action has to flip what the user is
 * looking at, not re-derive it somewhere else.
 */
export interface ModelEnablementViewRow {
  name: string;
  enabled?: boolean;
}

/** The bulk actions that write a tick, named after the buttons that run them. */
export type ModelEnablementBulkOperation = 'all' | 'none' | 'invert';

/**
 * What select all / select none / invert writes, over the rows in view.
 *
 * A bulk action acts on the current filter of the current provider and on nothing
 * else: an id outside the view keeps whatever it recorded, so "全选" in a filtered
 * list never sweeps up the models scrolled out of sight. Absence of a tick is a
 * false flag, never a missing key, which is what lets the panel write the result
 * through the same merge `setEnablement` does.
 */
export function applyModelEnablementOperation(
  view: readonly ModelEnablementViewRow[],
  operation: ModelEnablementBulkOperation,
): ModelEnablementRecord {
  return view.reduce<ModelEnablementRecord>((entries, model) => {
    const ticked = model.enabled === true;
    entries[model.name] =
      operation === 'all' ? true : operation === 'none' ? false : !ticked;
    return entries;
  }, {});
}

/**
 * The "只看待选" filter: the rows of a view that are still waiting for a decision.
 *
 * A refresh that lands a hundred new ids is only survivable if the unticked ones can
 * be looked at on their own; re-ticking a model the user already decided about is noise.
 *
 * The predicate reads the effective flag and nothing else: a row needs no `name` to
 * be filtered, so a panel row keyed by `id` passes through as it is.
 */
export function onlyUntickedRows<T extends { enabled?: boolean }>(
  view: readonly T[],
): T[] {
  return view.filter((model) => model.enabled !== true);
}
