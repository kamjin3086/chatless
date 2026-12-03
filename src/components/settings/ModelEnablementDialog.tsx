'use client';

import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTranslation } from '@/i18n/useTranslation';
import { modelRepository } from '@/lib/provider/ModelRepository';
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
  formatModelEnablementCount,
  modelEnablementPanelView,
  writtenEnablementFlags,
} from './modelEnablementPanelPresentation';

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
 * The 选择模型 panel (#277), writing (#284).
 *
 * One tab per visible provider, the title count over the rows in view, and a row
 * per model with its display name, the provider's model id and a badge for an id
 * the endpoint has stopped offering. Every tick goes through
 * `applyModelEnablementUseCase`: it persists, clears a selection that was sending
 * with a model that just went off and raises the one toast that names the count,
 * so the panel adds no notice of its own. What the write decided comes back through the
 * broadcast and lands on the checkboxes, the count line and the title without
 * reopening the dialog. The refresh and its confirmation are #285, and the entries
 * that open it are #282 and #286 - which is why the panel takes its providers as
 * props and reads a row only to follow a write.
 */
export function ModelEnablementDialog({
  open,
  onOpenChange,
  providers,
  providerName,
  retiredModelIds,
}: ModelEnablementDialogProps) {
  const t = useTranslation();
  const [query, setQuery] = useState('');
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

  const view = modelEnablementPanelView({
    providers,
    providerName: pickedTab ?? providerName,
    query,
    ticks: written,
    retiredModelIds,
  });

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
      setWritten({});
      setPickedTab(null);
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

  return (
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
            {formatModelEnablementCount(t, view.enabledCount, view.totalCount)}
          </span>
        </DialogHeader>

        <Tabs
          value={view.activeProvider}
          onValueChange={setPickedTab}
          className="flex min-h-0 flex-1 flex-col gap-2"
        >
          <TabsList className="max-w-full flex-wrap justify-start">
            {view.tabs.map((tab) => (
              <TabsTrigger
                key={tab.name}
                value={tab.name}
                className="px-2.5 py-1 text-xs"
              >
                {tab.display}
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="flex shrink-0 items-center gap-1.5">
            <label className="relative min-w-0 flex-1">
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
            {BULK_ACTIONS.map((action) => (
              <Button
                key={action.operation}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => bulk(action.operation)}
                className="h-8 shrink-0 px-2 text-[11px] text-slate-500 dark:text-slate-400"
              >
                {t(action.label)}
              </Button>
            ))}
          </div>

          <TabsContent
            value={view.activeProvider}
            className="min-h-0 flex-1 overflow-y-auto mt-0"
          >
            {view.rows.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                {query.trim()
                  ? t('modelChooser.noSearchResults')
                  : t('modelChooser.noModels')}
              </p>
            ) : (
              <ul className="flex flex-col">
                {view.rows.map((row) => (
                  <li key={row.id}>
                    <label className="flex min-h-9 cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100/70 dark:hover:bg-white/5">
                      <Checkbox
                        className="mt-0.5"
                        checked={row.enabled}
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
      </DialogContent>
    </Dialog>
  );
}
