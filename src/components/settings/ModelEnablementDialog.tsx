'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import { useLocaleStore } from '@/store/localeStore';
import { modelRepository } from '@/lib/provider/ModelRepository';
import { providerModelService } from '@/lib/provider/services/ProviderModelService';
import type { ProviderMetadata } from '@/lib/metadata/types';
import type {
  ModelEnablementBulkOperation,
  ModelEnablementRecord,
} from '@/lib/provider/modelEnablement';
import {
  applyModelEnablementUseCase,
  onModelEnablementChanged,
  type ModelEnablementChange,
} from '@/lib/provider/usecases/ApplyModelEnablement';
import {
  compareModels,
  formatConfirmedRemovalNotice,
  formatModelFetchNotice,
  formatModelListLastUpdated,
  formatModelRemovalDescription,
  mergedRetiredModelIds,
  modelEnablementEmptyStateKey,
  modelEnablementPanelView,
  modelRemovalConfirmationRows,
  writtenEnablementFlags,
  type ModelRemovalConfirmation,
} from './modelEnablementPanelPresentation';
import { useModelListPage } from './useModelListPage';
import { formatModelEnablementCount } from '@/components/modelEnablementCounts';

interface ModelEnablementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every visible provider, each model row carrying its effective enablement flag. */
  providers: readonly ProviderMetadata[];
  /** Open straight on this provider's tab - the settings row and the greyed chooser row. */
  providerName?: string | null;
  /** Per provider, the ids the endpoint no longer offers, kept until removal is confirmed. */
  retiredModelIds?: Record<string, readonly string[]>;
}

/** The bulk bar, in the order the buttons appear; each one writes the view it can see. */
const BULK_ACTIONS: Array<{
  operation: ModelEnablementBulkOperation;
  label:
    | 'modelEnablement.panel.selectAll'
    | 'modelEnablement.panel.selectNone'
    | 'modelEnablement.panel.invert';
}> = [
  { operation: 'all', label: 'modelEnablement.panel.selectAll' },
  { operation: 'none', label: 'modelEnablement.panel.selectNone' },
  { operation: 'invert', label: 'modelEnablement.panel.invert' },
];

/**
 * The 选择模型 panel (#277), writing (#284) and refreshing (#285).
 *
 * One tab per visible provider, the title count over the provider's own list, and
 * a row per model with its display name, the provider's model id and a badge for
 * an id the endpoint has stopped offering. The search box and the 只看待选 lens
 * narrow the rows - and what the three bulk actions reach - without moving the
 * count line, which stays the provider's. The rows render through the settings
 * list's measured pagination, in the settings order, and a page is a display
 * slice: the bulk actions reach the whole filtered view, page break or no page
 * break. Every tick goes through `applyModelEnablementUseCase`: it persists, clears
 * a selection that was sending
 * with a model that just went off and raises the one toast that names the count,
 * so the panel adds no notice of its own. What the write decided comes back through the
 * broadcast and lands on the checkboxes, the count line and the title without
 * reopening the dialog.
 *
 * The footer's 立即更新 is the only fetch this panel makes - nothing here pulls on
 * open, and the last-updated line is text, not a nag. An answer big enough to be
 * asked about stops in front of the house confirmation dialog: confirming retires
 * the pending ids, cancelling leaves them listed and ticked with the service still
 * holding them, and the additions the same answer brought stay applied either way.
 * The entries that open the panel are #282 and #286 - which is why the panel takes its
 * providers as props and reads a row only to follow a write.
 */
export function ModelEnablementDialog({
  open,
  onOpenChange,
  providers,
  providerName,
  retiredModelIds,
}: ModelEnablementDialogProps) {
  const t = useTranslation();
  const locale = useLocaleStore((state) => state.locale);
  const [query, setQuery] = useState('');
  /**
   * The 只看待选 lens: a viewing filter over the rows, like the search box. It
   * narrows what the list shows and what the bulk actions reach, and it never
   * writes - the count line stays the provider's.
   */
  const [onlyUnticked, setOnlyUnticked] = useState(false);
  /**
   * Per provider, the flags the writes this session decided, for the ids they named.
   * The entry's rows catch up through its own subscription; until they do, this is
   * what keeps the panel showing what was written instead of what was loaded.
   */
  const [written, setWritten] = useState<Record<string, ModelEnablementRecord>>(
    {},
  );
  // The entry's tab wins until the user picks another one; closing hands it back,
  // so the next open lands on the provider that entry was clicked from.
  const [pickedTab, setPickedTab] = useState<string | null>(null);
  // A pull in flight: the ticks wait for it, so a click made mid-request cannot be
  // overwritten by the answer that is already on its way.
  const [refreshing, setRefreshing] = useState(false);
  /** When the open provider's list was last pulled; null means never, shown as nothing. */
  const [lastFetchAt, setLastFetchAt] = useState<number | null>(null);
  /** The ids a fetch left waiting for the big-diff confirmation, per provider. */
  const [pendingRemovals, setPendingRemovals] = useState<
    Record<string, readonly string[]>
  >({});
  /**
   * The big-diff question, carrying the provider it was raised for with the rows
   * it lists, so answering applies to that provider and not to whichever tab is
   * open when the user answers. Null while nothing is asking.
   */
  const [confirming, setConfirming] = useState<ModelRemovalConfirmation | null>(
    null,
  );
  /**
   * Whether the panel is open right now: a pull that lands after the panel closed
   * must not raise its question over a closed panel - the pending set stays the
   * service's to hold, and the next open reads it back.
   */
  const panelOpenRef = useRef(open);
  useEffect(() => {
    panelOpenRef.current = open;
  }, [open]);

  // The provider strip scrolls sideways; hold a handle on it so the active tab
  // can be brought into view whenever the open tab changes.
  const tabsListRef = useRef<HTMLDivElement>(null);

  const view = modelEnablementPanelView({
    providers,
    providerName: pickedTab ?? providerName,
    query,
    onlyUnticked,
    ticks: written,
    retiredModelIds: mergedRetiredModelIds(retiredModelIds, pendingRemovals),
  });

  // With more providers than fit, the open tab can wait off-screen: an entry's
  // default or a write that switches the tab should not leave it hidden. block
  // stays "nearest" so the dialog itself never jumps.
  useEffect(() => {
    if (!open) return;
    tabsListRef.current
      ?.querySelector<HTMLElement>('[data-state="active"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [open, view.activeProvider]);

  /**
   * The open tab's rows in the settings order the list shows them in, before
   * the page slice. The bulk actions keep reaching `view.rows` whole; this is
   * what the list renders. The ordering reads the provider's own models, so a
   * row with no label sorts exactly as the settings list sorts it.
   */
  const modelByName = new Map(
    (
      providers.find((entry) => entry.name === view.activeProvider)?.models ??
      []
    ).map((model) => [model.name, model] as const),
  );
  const orderedRows = [...view.rows].sort((a, b) =>
    compareModels(
      modelByName.get(a.id) ?? { name: a.id },
      modelByName.get(b.id) ?? { name: b.id },
    ),
  );
  /**
   * The settings list's measured pagination over the ordered rows: the panel's
   * own list area decides how many rows a page holds, and the page resets
   * whenever the open tab, the search or the lens changes. The slice is
   * display only - the bulk actions reach `view.rows` whole.
   */
  const listPage = useModelListPage(
    orderedRows,
    `${view.activeProvider}|${open}|${query}|${onlyUnticked}`,
    { spare: 8 },
  );

  /**
   * What the open tab reads from the store the moment it becomes the open tab: when
   * its list was last pulled, and whether a confirmation is still waiting for it.
   *
   * Both are plain reads, not a request - the panel never fetches because it was
   * opened - and the pending set comes from the service, so a panel reopened after a
   * cancelled confirmation still shows the rows that answer left behind.
   */
  useEffect(() => {
    if (!open) return;
    const provider = view.activeProvider;
    if (!provider) return;
    let reading = true;
    setLastFetchAt(null);
    setPendingRemovals((prev) => ({
      ...prev,
      [provider]: providerModelService.getPendingRemovals(provider),
    }));
    void modelRepository.getLastFetchAt(provider).then((at) => {
      if (reading) setLastFetchAt(at);
    });
    return () => {
      reading = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the open tab is what
    // decides what to read; `view` is rebuilt on every render.
  }, [open, view.activeProvider]);

  useEffect(() => {
    if (!open) return;
    let listening = true;
    const unsubscribe = onModelEnablementChanged((detail) => {
      // The write is on disk before it is published, so re-reading the ids the
      // broadcast names shows what was decided, whoever decided it.
      void modelRepository.get(detail.providerName).then((rows) => {
        if (!listening) return;
        const flags = writtenEnablementFlags(rows ?? [], detail.modelIds);
        if (Object.keys(flags).length === 0) return;
        setWritten((prev) => ({
          ...prev,
          [detail.providerName]: { ...prev[detail.providerName], ...flags },
        }));
      });
    });
    return () => {
      listening = false;
      unsubscribe();
    };
  }, [open]);

  function changeOpen(next: boolean) {
    if (!next) {
      // The stored rows are the whole truth again on the next open, so a closed
      // panel keeps no half-decided view.
      setQuery('');
      setOnlyUnticked(false);
      setWritten({});
      setPickedTab(null);
      // An unanswered confirmation goes with the panel: the pending set is the
      // service's to keep, and the next open reads it back.
      setConfirming(null);
    }
    onOpenChange(next);
  }

  /** The tick is the save: the use case writes, and nothing here fetches. */
  function write(change: ModelEnablementChange) {
    void applyModelEnablementUseCase.execute(view.activeProvider, change);
  }

  function tick(modelId: string, checked: boolean) {
    write({ kind: 'models', modelIds: [modelId], enabled: checked });
  }

  /**
   * 全选 / 全不选 / 反选 over the rows the filter leaves on the open tab. The ids are
   * what bounds the action: an id scrolled out of sight keeps what it recorded.
   */
  function bulk(operation: ModelEnablementBulkOperation) {
    if (view.rows.length === 0) return;
    write({
      kind: 'bulk',
      operation,
      modelIds: view.rows.map((row) => row.id),
    });
  }

  /** The open tab's models, for naming a pending removal by the name it shows. */
  function modelsOf(provider: string) {
    return providers.find((entry) => entry.name === provider)?.models ?? [];
  }

  /**
   * 立即更新: the panel's one request, and the only thing that pulls a list.
   *
   * `force` is what a click means; the guard that is left is the service's own, the
   * one that answers `throttled` when a pull is already running. A failed or empty
   * answer leaves the stored list as it was, so what stays on screen is what the
   * user had before clicking - and the answer says so in its own words.
   */
  async function refresh() {
    const provider = view.activeProvider;
    if (!provider || refreshing) return;
    setRefreshing(true);
    try {
      const result = await providerModelService.fetchIfNeeded(provider, {
        force: true,
      });
      // The service stamps the time only on the answers that count, so reading it
      // back is what keeps a failed pull from claiming a fresh list.
      setLastFetchAt(await modelRepository.getLastFetchAt(provider));
      setPendingRemovals((prev) => ({
        ...prev,
        [provider]: providerModelService.getPendingRemovals(provider),
      }));
      if (result.status === 'needs-confirmation') {
        // The additions are already in; what is left is asking about the removals.
        // The question carries the provider it was raised for: the tab may have
        // moved on since the click, and the question is about the provider that
        // was pulled.
        if (panelOpenRef.current) {
          setConfirming({
            providerName: provider,
            rows: modelRemovalConfirmationRows(
              modelsOf(provider),
              result.removed,
            ),
          });
        }
        return;
      }
      const notice = formatModelFetchNotice(t, result);
      if (!notice) return;
      if (result.status === 'failed') toast.error(notice);
      else toast.info(notice);
    } finally {
      setRefreshing(false);
    }
  }

  /**
   * Confirming retires the pending ids with the side records a retirement cleans
   * up, and the retirement's own notice names how many went; the additions the
   * same answer brought stay applied either way. The confirmation answers for the
   * provider and the exact ids it carries - never for whichever tab is open - and
   * a waiting set a newer fetch has since replaced is refused instead of retiring
   * the newer set.
   */
  async function confirmRemovals() {
    if (!confirming) return;
    const { providerName, rows } = confirming;
    const modelIds = rows.map((row) => row.id);
    setConfirming(null);
    const removed = await providerModelService.applyPendingRemovals(
      providerName,
      modelIds,
    );
    setPendingRemovals((prev) => ({ ...prev, [providerName]: [] }));
    // The same removal notice the small answer raises, and only once the ids
    // are really gone: a confirmation that found nothing pending says nothing.
    const notice = formatConfirmedRemovalNotice(t, removed);
    if (notice) toast.info(notice);
  }

  /**
   * Cancelling is not an answer: the pending set stays where the service left it and
   * the rows keep their ticks, so the next 立即更新 asks about them again.
   */
  function cancelRemovals() {
    setConfirming(null);
  }

  /**
   * The confirmation names the provider it was raised for, so the question stays
   * attached to its provider even when the open tab has moved on since the click.
   */
  const confirmingProviderName = confirming
    ? providers.find((entry) => entry.name === confirming.providerName)
        ?.displayName || confirming.providerName
    : '';

  const lastUpdated = formatModelListLastUpdated(t, lastFetchAt, locale);

  return (
    <>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="flex max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] flex-col gap-3 sm:h-[640px] sm:max-w-[640px]"
        >
          <DialogHeader className="flex-row items-baseline justify-between gap-3 space-y-0 border-b border-slate-200/60 pb-3 dark:border-slate-700/60">
            <DialogTitle className="text-base">
              {t('modelEnablement.panel.title')}
            </DialogTitle>
            <span
              data-model-enablement-count="true"
              className="text-xs tabular-nums text-slate-500 dark:text-slate-400"
            >
              {formatModelEnablementCount(
                t,
                view.enabledCount,
                view.totalCount,
              )}
            </span>
          </DialogHeader>

          <Tabs
            value={view.activeProvider}
            onValueChange={setPickedTab}
            className="flex min-h-0 flex-1 flex-col gap-2"
          >
            {/*
              One row, scrolled sideways when there are more providers than fit:
              wrapping used to stack a second row of tabs over the filter line.
              The active tab is scrolled into view on open and on every switch,
              so an entry's default never waits off-screen.
            */}
            <TabsList
              ref={tabsListRef}
              className="custom-scrollbar max-w-full flex-nowrap justify-start overflow-x-auto"
            >
              {view.tabs.map((tab) => (
                <TabsTrigger
                  key={tab.name}
                  value={tab.name}
                  className="shrink-0 px-2.5 py-1 text-xs"
                >
                  {tab.display}
                </TabsTrigger>
              ))}
            </TabsList>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <label className="relative min-w-40 flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-slate-400"
                />
                <span className="sr-only">{t('provider.models.filter')}</span>
                <input
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t('provider.models.filter')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-8 w-full rounded-lg border border-slate-200/80 bg-slate-50/80 pr-2 pl-7 text-sm focus:border-blue-400/50 focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:border-slate-700/70 dark:bg-slate-800/50"
                />
              </label>
              {listPage.totalPages > 1 && (
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    className="flex size-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-slate-800"
                    disabled={listPage.page <= 1}
                    onClick={() =>
                      listPage.setPage((current) => Math.max(1, current - 1))
                    }
                    title={t('provider.models.previousPage')}
                    aria-label={t('provider.models.previousPage')}
                  >
                    <ChevronLeft aria-hidden="true" className="size-3.5" />
                  </button>
                  <span className="min-w-9 px-0.5 text-center text-xs tabular-nums text-slate-500 dark:text-slate-400">
                    {listPage.page} / {listPage.totalPages}
                  </span>
                  <button
                    type="button"
                    className="flex size-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-slate-800"
                    disabled={listPage.page >= listPage.totalPages}
                    onClick={() =>
                      listPage.setPage((current) =>
                        Math.min(listPage.totalPages, current + 1),
                      )
                    }
                    title={t('provider.models.nextPage')}
                    aria-label={t('provider.models.nextPage')}
                  >
                    <ChevronRight aria-hidden="true" className="size-3.5" />
                  </button>
                </div>
              )}
              {BULK_ACTIONS.map((action) => (
                <Button
                  key={action.operation}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => bulk(action.operation)}
                  disabled={refreshing}
                  className="h-8 shrink-0 px-2 text-[11px] text-slate-500 dark:text-slate-400"
                >
                  {t(action.label)}
                </Button>
              ))}
              <Button
                type="button"
                variant={onlyUnticked ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={onlyUnticked}
                onClick={() => setOnlyUnticked((pressed) => !pressed)}
                className="h-8 shrink-0 px-2 text-[11px] text-slate-500 dark:text-slate-400"
              >
                {t('modelEnablement.panel.onlyUnticked')}
              </Button>
            </div>

            <TabsContent
              value={view.activeProvider}
              ref={listPage.containerRef}
              className="min-h-0 flex-1 overflow-y-auto mt-0"
            >
              {view.rows.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                  {t(
                    modelEnablementEmptyStateKey({
                      query,
                      onlyUnticked,
                      totalCount: view.totalCount,
                    }),
                  )}
                </p>
              ) : (
                <ul className="flex flex-col">
                  {listPage.pageItems.map((row) => (
                    <li key={row.id}>
                      <label className="flex min-h-9 cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100/70 dark:hover:bg-white/5">
                        <Checkbox
                          className="mt-0.5"
                          checked={row.enabled}
                          disabled={refreshing}
                          onCheckedChange={(checked) =>
                            tick(row.id, checked === true)
                          }
                          aria-label={row.display}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-sm text-slate-800 dark:text-slate-100">
                              {row.display}
                            </span>
                            {row.retired && (
                              <Badge
                                variant="secondary"
                                className="px-1.5 py-0 text-[10px]"
                              >
                                {t('modelEnablement.panel.retired')}
                              </Badge>
                            )}
                          </span>
                          <span className="block truncate text-[11px] text-slate-400 dark:text-slate-500">
                            {row.id}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>
          </Tabs>

          <div className="flex shrink-0 items-center gap-3 border-t border-slate-200/60 pt-2 dark:border-slate-700/60">
            <span
              data-model-enablement-updated="true"
              className="min-w-0 flex-1 truncate text-xs text-slate-500 dark:text-slate-400"
            >
              {lastUpdated}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => refresh()}
              disabled={refreshing}
              className="h-8 shrink-0 gap-1.5 px-2 text-[11px] text-slate-500 dark:text-slate-400"
            >
              <RefreshCw
                aria-hidden="true"
                className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'}
              />
              {t('modelEnablement.panel.refresh')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/*
        The big-diff confirmation. It is a question about the ids a fetch left behind,
        so the count and the names are what it says; anything but the confirm button
        leaves them pending, which is the same answer as not asking yet.
      */}
      <AlertDialog
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next) cancelRemovals();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('modelEnablement.confirm.title')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {formatModelRemovalDescription(
                t,
                confirming?.rows.length ?? 0,
                confirmingProviderName,
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul
            data-model-removal-list="true"
            className="max-h-40 overflow-y-auto rounded-lg border border-slate-200/60 px-3 py-2 text-xs text-slate-600 dark:border-slate-700/60 dark:text-slate-300"
          >
            {(confirming?.rows ?? []).map((row) => (
              <li key={row.id}>{row.display}</li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={confirmRemovals}>
              {t('common.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
