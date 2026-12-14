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
 * The two fields the settings ordering reads off a model: the provider's model
 * id and its label. A panel row adapts into this shape with its display name
 * standing in for the label.
 */
interface ModelOrderFields {
  name: string;
  label?: string;
}

/** Variant weight, shared by the settings list and the enablement panel. */
const VARIANT_ORDER: Record<string, number> = {
  pro: 100,
  flash: 90,
  turbo: 80,
  ultra: 75,
  mini: 60,
  nano: 50,
  instruct: 40,
  preview: 10,
};

const KNOWN_BRANDS = [
  'gemini',
  'gpt',
  'deepseek',
  'qwen',
  'grok',
  'claude',
  'llama',
  'mistral',
  'glm',
  'gemma',
  'kimi',
  'moonshot',
  'yi',
];

function extractVersion(text: string): number {
  const match = text.match(/\b(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const version = parseFloat(match[1]);
  return isFinite(version) ? Math.round(version * 1000) : 0;
}

function buildModelOrderKey(model: ModelOrderFields) {
  const text = `${(model.label || '').toLowerCase()} ${(model.name || '').toLowerCase()}`;
  const isLatest = /\blatest\b/.test(text);
  let variant = 0;
  for (const [word, weight] of Object.entries(VARIANT_ORDER))
    if (text.includes(word)) variant = Math.max(variant, weight);
  const brand = KNOWN_BRANDS.find((name) => text.includes(name)) || '';
  // The first number wins, so Gemini 2.5 sorts above 1.5.
  const version = extractVersion(text);
  // A size score for the b/m/k suffixes.
  let sizeScore = 0;
  const sized = text.match(/(\d+(?:\.\d+)?)([bmk])\b/);
  if (sized) {
    const num = parseFloat(sized[1]);
    const unit = sized[2];
    const mul = unit === 'b' ? 1_000_000_000 : unit === 'm' ? 1_000_000 : 1_000;
    sizeScore = isFinite(num) ? num * mul : 0;
  }
  // A revision number, when the id carries one.
  let rev = 0;
  const revision = text.match(/(?:^|[^a-z])([0-9]{2,4})(?:[^a-z]|$)/);
  if (revision) {
    const parsed = parseInt(revision[1], 10);
    if (isFinite(parsed)) rev = parsed;
  }
  return { brand, version, variant, isLatest, sizeScore, rev, lower: text };
}

/**
 * The settings list's fallback ordering, shared so both surfaces show a
 * provider's models in the same order: brand first, then version down, then
 * variant down, then latest, then size, then revision, then name.
 */
export function compareModels(
  a: ModelOrderFields,
  b: ModelOrderFields,
): number {
  const ka = buildModelOrderKey(a);
  const kb = buildModelOrderKey(b);
  if (ka.brand !== kb.brand) return ka.brand.localeCompare(kb.brand);
  if (ka.version !== kb.version) return kb.version - ka.version;
  if (ka.variant !== kb.variant) return kb.variant - ka.variant;
  if (ka.isLatest !== kb.isLatest)
    return Number(kb.isLatest) - Number(ka.isLatest);
  if (ka.sizeScore !== kb.sizeScore) return kb.sizeScore - ka.sizeScore;
  if (ka.rev !== kb.rev) return kb.rev - ka.rev;
  return ka.lower.localeCompare(kb.lower);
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

/**
 * The big-diff confirmation's line, naming the provider the question was raised
 * for and how many ids are waiting to go.
 */
export function formatModelRemovalDescription(
  t: (key: 'modelEnablement.confirm.description') => string,
  removed: number,
  providerName: string,
): string {
  return t('modelEnablement.confirm.description')
    .replace('{0}', String(removed))
    .replace('{1}', providerName);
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
 * The big-diff question as the panel carries it: the provider the answer came
 * from, and the exact rows the confirmation lists. The provider travels with the
 * rows so the answer applies to the provider that was asked about - the tab a
 * panel sits on when the user answers is not what the question was about.
 */
export interface ModelRemovalConfirmation {
  providerName: string;
  rows: readonly ModelRemovalRow[];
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
   * The count line, counted over every row of the open provider with this
   * session's ticks folded in - before the search or the lens narrow anything.
   * Both filters decide what the list shows and what a bulk action reaches, and
   * neither ever moves the provider's own totals.
   */
  enabledCount: number;
  totalCount: number;
}

/**
 * What the panel shows for one set of providers, one filter and one round of
 * local ticking.
 *
 * The rows already carry the effective enablement flag - `ModelRepository.get`
 * fills it in - so this only projects, filters and counts; it decides nothing
 * about what is enabled and writes nothing. The rows are the search's and the
 * 只看待选 lens's intersection on the open tab, which is what a bulk action
 * reaches; the count is taken over the provider's whole row list, ticks
 * included, so the count line keeps telling the provider's story whatever the
 * filters leave in view.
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

  // The open provider's whole row list with this session's ticks folded in:
  // what the count is taken over, before any filter narrows the view.
  const effective: ModelEnablementPanelRow[] = (active?.models ?? []).map(
    (model) => {
      const tick = localTicks
        ? Object.prototype.hasOwnProperty.call(localTicks, model.name)
          ? localTicks[model.name] === true
          : undefined
        : undefined;
      return {
        id: model.name,
        display: model.label || model.name,
        enabled: tick ?? model.enabled === true,
        retired: retiredIds.has(model.name),
      };
    },
  );

  const searched = query
    ? effective.filter((row) => matchesFilter(row, query))
    : effective;
  const rows = input.onlyUnticked ? onlyUntickedRows(searched) : searched;

  return {
    tabs,
    activeProvider,
    rows,
    enabledCount: effective.filter((row) => row.enabled).length,
    totalCount: effective.length,
  };
}

/**
 * The filter is a substring test on the two names the user can see - the display
 * name and the provider's model id - in either case.
 */
function matchesFilter(
  row: { id: string; display: string },
  query: string,
): boolean {
  return (
    row.display.toLowerCase().includes(query) ||
    row.id.toLowerCase().includes(query)
  );
}

/**
 * Which of the two empty states the open tab's list shows.
 *
 * A filter that matches nothing - a search, or the 只看待选 lens narrowing a
 * provider that has models to nothing - is a filter result, and says so. Only
 * a provider with no models at all says it holds no model data.
 */
export function modelEnablementEmptyStateKey(input: {
  query: string;
  onlyUnticked: boolean;
  /** the open provider's own total, before any filter narrows it */
  totalCount: number;
}): 'modelChooser.noSearchResults' | 'modelChooser.noModels' {
  if (input.query.trim()) return 'modelChooser.noSearchResults';
  if (input.onlyUnticked && input.totalCount > 0)
    return 'modelChooser.noSearchResults';
  return 'modelChooser.noModels';
}
