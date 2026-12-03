"use client";

import React, { useState } from "react";
import { SelectItem, SelectGroup } from "@/components/ui/select";
import { ChevronRight } from "lucide-react";
import { ModelSelectItem } from "./ModelSelectItem";
import { Bot, Search } from "lucide-react";
import type { ProviderMetadata } from "@/lib/metadata/types";
import { cn } from "@/lib/utils";
import { ProviderGlyph } from "./ProviderGlyph";
import { providerNameFromSelection } from "./modelChooserPanel";
import { formatModelEnablementCount } from "@/components/settings/modelEnablementPanelPresentation";
import { translate } from "@/i18n";
import { useLocaleStore } from "@/store/localeStore";

/** Per provider, how many models are on and how many the endpoint is known for. */
export type ModelEnablementCounts = Record<
  string,
  { enabled: number; total: number }
>;

interface ModelListProps {
  models: ProviderMetadata[];
  /**
   * What the count line says for each provider, counted over the provider's whole
   * model list rather than the search-filtered rows shown here. A group missing
   * from the map reports the rows it can see.
   */
  enablementCounts?: ModelEnablementCounts;
  globalDefaultModel: string | null;
  currentModelId: string | null;
  currentSelection?: string | null;
  searchQuery: string;
  onSetDefault: (e: React.MouseEvent, providerName: string, modelName: string) => void;
  onOpenParameters?: (providerName: string, modelId: string, modelLabel?: string) => void;
  /**
   * The panel that decides which models are on offer (#282), asked for by the row
   * that says a provider has nothing enabled. It names that provider's tab.
   */
  onOpenPanel?: (providerName: string) => void;
  /**
   * Which provider group the user opened, so the entry that opens the panel can
   * open the tab they are looking at. Only an opening is reported: a closed group
   * is not what is in view, and collapsing one leaves the last opened standing.
   */
  onProviderInView?: (providerName: string) => void;
}

export function ModelList({
  models,
  enablementCounts,
  globalDefaultModel,
  currentModelId,
  currentSelection,
  searchQuery,
  onSetDefault,
  onOpenParameters,
  onOpenPanel,
  onProviderInView,
}: ModelListProps) {
  const locale = useLocaleStore((state) => state.locale);
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    const selectedProvider = providerNameFromSelection(currentSelection);
    if (selectedProvider) {
      initial.add(selectedProvider);
    } else if (currentModelId) {
      const provider = models.find((p) => p.models.some((m) => m.name === currentModelId));
      if (provider) initial.add(provider.name);
    }
    return initial;
  });

  React.useEffect(() => {
    const providerName = providerNameFromSelection(currentSelection);
    if (!providerName) return;
    setExpandedProviders((prev) => {
      if (prev.has(providerName)) return prev;
      const next = new Set(prev);
      next.add(providerName);
      return next;
    });
  }, [currentSelection]);

  const toggleProvider = (name: string) => {
    const opening = !expandedProviders.has(name);
    if (opening) onProviderInView?.(name);
    setExpandedProviders((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  if (models.length === 0) {
    return (
      <div className="py-6 text-center text-slate-500 dark:text-slate-400">
        {searchQuery ? (
          <>
            <Search className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">{translate(locale, 'modelChooser.noSearchResults')}</p>
          </>
        ) : (
          <>
            <Bot className="w-8 h-8 mx-auto mb-2 opacity-50" />
            <p className="text-sm">{translate(locale, 'modelChooser.noModels')}</p>
          </>
        )}
      </div>
    );
  }

  const searching = searchQuery.trim().length > 0;

  return (
    <div className="flex flex-col gap-0.5">
      {models.map((provider) => {
        const expanded = searching || expandedProviders.has(provider.name);
        const providerLabel = (provider as { displayName?: string }).displayName || provider.name;
        const counts =
          enablementCounts?.[provider.name] ??
          { enabled: provider.models.length, total: provider.models.length };
        return (
          <SelectGroup key={provider.name}>
            <button
              type="button"
              className="flex w-full items-center gap-2 h-8 px-2 rounded-md hover:bg-slate-100/80 dark:hover:bg-white/5 cursor-pointer"
              onClick={() => toggleProvider(provider.name)}
            >
              <ProviderGlyph provider={provider} size={16} />
              <span className="min-w-0 flex-1 truncate text-left text-[13px] font-medium text-slate-700 dark:text-slate-200">
                {providerLabel}
              </span>
              <span className="shrink-0 text-[11px] tabular-nums text-slate-400">
                {provider.models.length}
              </span>
              <ChevronRight
                className={cn(
                  "w-3.5 h-3.5 shrink-0 text-slate-400 transition-transform",
                  expanded && "rotate-90"
                )}
              />
            </button>
            {expanded && (
              <>
                {/*
                  What this provider is offering and how much of it is switched on -
                  the same line the enablement panel titles itself with, so the two
                  never disagree. It is the way in: it opens that panel on this
                  provider's tab, which is also what a provider with nothing enabled
                  needs. Deliberately not a SelectItem: it selects no model.
                */}
                <button
                  type="button"
                  data-enablement-provider={provider.name}
                  className="flex w-full items-center h-7 pl-6 pr-2 rounded-md text-left text-[11px] tabular-nums text-slate-400 dark:text-slate-500 hover:bg-slate-100/80 dark:hover:bg-white/5 cursor-pointer"
                  onClick={() => onOpenPanel?.(provider.name)}
                >
                  {formatModelEnablementCount(
                    (key) => translate(locale, key),
                    counts.enabled,
                    counts.total,
                  )}
                </button>
                {provider.models.map((model) => (
                  <SelectItem
                    key={`${provider.name}::${model.name}`}
                    value={`${provider.name}::${model.name}`}
                    className="p-0 m-0 pr-7 rounded-md"
                  >
                    <div className="pl-6 w-full">
                      <ModelSelectItem
                        provider={provider}
                        model={model}
                        isDefault={globalDefaultModel === `${provider.name}/${model.name}`}
                        isSelected={
                          currentSelection
                            ? currentSelection === `${provider.name}::${model.name}`
                            : currentModelId === model.name
                        }
                        onSetDefault={onSetDefault}
                        onOpenParameters={onOpenParameters}
                      />
                    </div>
                  </SelectItem>
                ))}
              </>
            )}
          </SelectGroup>
        );
      })}
    </div>
  );
}
