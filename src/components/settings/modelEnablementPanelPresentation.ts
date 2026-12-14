import { formatDistanceToNow } from 'date-fns';
import { enUS, zhCN } from 'date-fns/locale';
import type { Locale } from '@/i18n/types';
import {
  onlyUntickedRows,
  type ModelEnablementRecord,
  type ModelEnablementViewRow,
} from '@/lib/provider/modelEnablement';
import type { ModelMetadata, ProviderMetadata } from '@/lib/metadata/types';
import type { ModelFetchResult } from '@/lib/provider/services/ProviderModelService';

type Translate = (key: 'modelEnablement.panel.count') => string;

type NoticeTranslate = (
  key:
    | 'modelEnablement.refresh.failed'
    | 'modelEnablement.refresh.empty'
    | 'modelEnablement.refresh.throttled'
    | 'modelEnablement.refresh.removed.one'
    | 'modelEnablement.refresh.removed.other',
) => string;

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

/**
 * When the list was last pulled, in the panel's own words: `上次更新：3 天前`.
 *
 * The timestamp is whatever the store holds - this never decides how current a list
 * is, and it never nags. A provider that was never fetched has no timestamp to dress
 * up, so the line says so in as many words - `从未更新` - rather than showing
 * nothing a reader could mistake for a missing seam.
 */
export function formatModelListLastUpdated(
  t: (
    key:
      | 'modelEnablement.panel.lastUpdated'
      | 'modelEnablement.panel.neverUpdated',
  ) => string,
  at: number | null,
  locale: Locale,
): string {
  if (at == null) return t('modelEnablement.panel.neverUpdated');
  const ago = formatDistanceToNow(at, {
    addSuffix: true,
    locale: locale === 'en' ? enUS : zhCN,
  });
  return t('modelEnablement.panel.lastUpdated').replace('{0}', ago);
}

/**
 * The one line a refresh answer owes the user, and nothing more.
 *
 * A failed pull, an endpoint that answered with no models and a click that came too
 * soon after the last one are three different facts, so they are three different
 * strings; a list that lost rows says how many. An answer waiting on the big-diff
 * confirmation is not told here - the confirmation dialog names it instead.
 */
export function formatModelFetchNotice(
  t: NoticeTranslate,
  result: ModelFetchResult,
): string {
  switch (result.status) {
    case 'failed':
      return t('modelEnablement.refresh.failed');
    case 'empty':
      return t('modelEnablement.refresh.empty');
    case 'throttled':
      return t('modelEnablement.refresh.throttled');
    case 'applied':
      return result.removed.length
        ? formatModelRemovalCount(t, result.removed.length)
        : '';
    case 'needs-confirmation':
      return '';
  }
}

/** `远端已移除 6 个模型（已清理）`, counted the way the enablement toast counts. */
function formatModelRemovalCount(t: NoticeTranslate, removed: number): string {
  return t(
    removed === 1
      ? 'modelEnablement.refresh.removed.one'
      : 'modelEnablement.refresh.removed.other',
  ).replace('{0}', String(removed));
}

/**
 * The notice a confirmed retirement owes the user, and nothing more.
 *
 * The ids the confirmation really retired are the count it names, through the same
 * removal wording the small answer raises right away. A confirmation that found
 * nothing pending retired nothing, so it has nothing to say - which is what keeps
 * a no-op from raising a notice.
 */
export function formatConfirmedRemovalNotice(
  t: NoticeTranslate,
  removed: readonly string[],
): string {
  return removed.length ? formatModelRemovalCount(t, removed.length) : '';
}

/** The big-diff confirmation's line, naming how many ids are waiting to go. */
export function formatModelRemovalDescription(
  t: (key: 'modelEnablement.confirm.description') => string,
  removed: number,
): string {
  return t('modelEnablement.confirm.description').replace(
    '{0}',
    String(removed),
  );
}

/**
 * One pending id as the confirmation names it: the display name the panel shows, the
 * provider's model id where there is none. The id is what goes back to the service, so
 * a rename in the list cannot make the confirmation retire the wrong model.
 */
export interface ModelRemovalRow {
  id: string;
  display: string;
}

/**
 * The pending ids as the confirmation lists them, in the order the panel shows them.
 *
 * An id the list no longer has is named by its id: it is still waiting to be cleaned
 * up, and a confirmation that quietly drops it would claim a smaller change than it
 * is asking about.
 */
export function modelRemovalConfirmationRows(
  models: readonly ModelMetadata[],
  ids: readonly string[],
): ModelRemovalRow[] {
  const displayed = new Map(
    models.map((model) => [model.name, model.label || model.name]),
  );
  return ids.map((id) => ({ id, display: displayed.get(id) ?? id }));
}

/**
 * The ids a panel marks 远端已下线: what the entry says the endpoint stopped
 * offering, plus what a fetch made inside the panel left waiting for the
 * confirmation. A provider the panel itself fetched reads from that answer, because
 * it is the newer one - and it empties when the confirmation is answered, which is
 * what stops a retired badge outliving the answer that raised it.
 */
export function mergedRetiredModelIds(
  entry: Record<string, readonly string[]> | undefined,
  fetched: Record<string, readonly string[]>,
): Record<string, readonly string[]> {
  return { ...entry, ...fetched };
}

/** Everything one open panel shows, derived from what the entries handed in. */
export interface ModelEnablementPanelView {
  tabs: Array<{ name: string; display: string }>;
  /** the tab that is open: the asked-for provider, else the first one offered */
  activeProvider: string;
  /**
   * the rows the search and the 只看待选 lens leave on the open tab, in the stored
   * order - what the list shows and what a bulk action reaches
   */
  rows: ModelEnablementPanelRow[];
  /**
   * The count line, counted over the rows the search leaves - the provider's own
   * totals for the open tab. The lens narrows what is shown, but it never moves
   * these: a filtered list still tells the reader what the provider holds.
   */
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
 * about what is enabled and writes nothing. The rows are the search's and the
 * 只看待选 lens's intersection on the open tab, which is what a bulk action
 * reaches; the count is taken over the rows the search leaves, so the count line
 * keeps telling the provider's story while the lens decides what is shown.
 */
export function modelEnablementPanelView(input: {
  /** every visible provider, each model row carrying its effective flag */
  providers: readonly ProviderMetadata[];
  /** the tab an entry asks for; a provider that is not offered falls back to the first */
  providerName?: string | null;
  query?: string;
  /**
   * The 只看待选 lens: when set, the rows narrow to the unticked ones the search
   * left. The counts stay the provider's - the lens is a viewing filter.
   */
  onlyUnticked?: boolean;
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

  const searched = (active?.models ?? []).reduce<ModelEnablementPanelRow[]>(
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
  const rows = input.onlyUnticked ? untickedOnly(searched) : searched;

  return {
    tabs,
    activeProvider,
    rows,
    enabledCount: searched.filter((row) => row.enabled).length,
    totalCount: searched.length,
  };
}

/**
 * The 只看待选 lens over the rows the search left, through the library's own
 * predicate: `onlyUntickedRows` keys a row by `name`, while a panel row is keyed
 * by `id`, so the lens keeps the ids it decides and the rows are read back by
 * them. The flag it reads is the effective one - local ticks included - because
 * the lens has to show what the user sees, not what was stored.
 */
function untickedOnly(
  rows: readonly ModelEnablementPanelRow[],
): ModelEnablementPanelRow[] {
  const keep = new Set(
    onlyUntickedRows(
      rows.map((row) => ({ name: row.id, enabled: row.enabled })),
    ).map((row) => row.name),
  );
  return rows.filter((row) => keep.has(row.id));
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
