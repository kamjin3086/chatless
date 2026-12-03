import type {
  ModelEnablementRecord,
  ModelEnablementViewRow,
} from '@/lib/provider/modelEnablement';
import type { ModelMetadata, ProviderMetadata } from '@/lib/metadata/types';

type Translate = (key: 'modelEnablement.panel.count') => string;

/**
 * One row of the enablement panel: what the user reads, and what is ticked.
 *
 * `id` is the provider's own model id - the string a request is sent with - and
 * stays untranslated, because a model is looked up by it.
 */
export interface ModelEnablementPanelRow {
  id: string;
  /** the provider's label for the model, the id where there is none */
  display: string;
  /** what the checkbox shows: a local tick when there is one, the stored flag otherwise */
  enabled: boolean;
  /** the endpoint no longer offers this id; the row is kept until removal is confirmed */
  retired: boolean;
}

/**
 * What a broadcast leaves on the screen: the effective flag of the ids the write
 * decided about, ready to overlay onto the rows a panel is already showing.
 *
 * The write reaches the disk before it is published, so a screen that re-reads the
 * named ids reads the truth rather than a guess. An id the list no longer has is
 * left out - there is no row to show it on.
 */
export function writtenEnablementFlags(
  rows: readonly ModelEnablementViewRow[],
  modelIds: readonly string[],
): ModelEnablementRecord {
  const decided = new Set(modelIds);
  return rows.reduce<ModelEnablementRecord>((flags, row) => {
    if (decided.has(row.name)) flags[row.name] = row.enabled === true;
    return flags;
  }, {});
}

/** Everything one open panel shows, derived from what the entries handed in. */
export interface ModelEnablementPanelView {
  tabs: Array<{ name: string; display: string }>;
  /** the tab that is open: the asked-for provider, else the first one offered */
  activeProvider: string;
  /** the rows the filter leaves on the open tab, in the stored order */
  rows: ModelEnablementPanelRow[];
  /** the count line, counted over `rows`: what a bulk action would reach */
  enabledCount: number;
  totalCount: number;
}

/** The title count, `已启用 n / 共 m`: ticked first, then what is in view. */
export function formatModelEnablementCount(
  t: Translate,
  enabled: number,
  total: number,
): string {
  return t('modelEnablement.panel.count')
    .replace('{0}', String(enabled))
    .replace('{1}', String(total));
}

/**
 * What the panel shows for one set of providers, one filter and one round of
 * local ticking.
 *
 * The rows already carry the effective enablement flag - `ModelRepository.get`
 * fills it in - so this only projects, filters and counts; it decides nothing
 * about what is enabled and writes nothing. The count is taken over the rows the
 * filter leaves, which is what makes the count line and a bulk action agree with
 * the visible list.
 */
export function modelEnablementPanelView(input: {
  /** every visible provider, each model row carrying its effective flag */
  providers: readonly ProviderMetadata[];
  /** the tab an entry asks for; a provider that is not offered falls back to the first */
  providerName?: string | null;
  query?: string;
  /**
   * What the writes decided this session, per provider. A tick there wins over the
   * flag the rows carry, which is what lets an open panel show a write that its
   * entry has not re-read yet.
   */
  ticks?: Record<string, ModelEnablementRecord>;
  /** per provider, the ids the endpoint stopped offering (#283 keeps them as state) */
  retiredModelIds?: Record<string, readonly string[]>;
}): ModelEnablementPanelView {
  const tabs = input.providers.map((provider) => ({
    name: provider.name,
    display: provider.displayName || provider.name,
  }));
  const asked = input.providerName
    ? tabs.find((tab) => tab.name === input.providerName)?.name
    : undefined;
  const activeProvider = asked ?? tabs[0]?.name ?? '';

  const active = input.providers.find(
    (provider) => provider.name === activeProvider,
  );
  const retiredIds = new Set(input.retiredModelIds?.[activeProvider] ?? []);
  const localTicks = input.ticks?.[activeProvider];
  const query = (input.query ?? '').trim().toLowerCase();

  const rows = (active?.models ?? []).reduce<ModelEnablementPanelRow[]>(
    (kept, model) => {
      const display = model.label || model.name;
      if (query && !matchesFilter(model, display, query)) return kept;
      const tick = localTicks
        ? Object.prototype.hasOwnProperty.call(localTicks, model.name)
          ? localTicks[model.name] === true
          : undefined
        : undefined;
      kept.push({
        id: model.name,
        display,
        enabled: tick ?? model.enabled === true,
        retired: retiredIds.has(model.name),
      });
      return kept;
    },
    [],
  );

  return {
    tabs,
    activeProvider,
    rows,
    enabledCount: rows.filter((row) => row.enabled).length,
    totalCount: rows.length,
  };
}

/**
 * The filter is a substring test on the two names the user can see - the display
 * name and the provider's model id - in either case.
 */
function matchesFilter(
  model: ModelMetadata,
  display: string,
  query: string,
): boolean {
  return (
    display.toLowerCase().includes(query) ||
    model.name.toLowerCase().includes(query)
  );
}
