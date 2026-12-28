"use client";

import { cn } from "@/lib/utils";
import { Star } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ProviderMetadata, ModelMetadata } from "@/lib/metadata/types";
import { ProviderGlyph } from "./ProviderGlyph";
import { translate } from "@/i18n";
import { useLocaleStore } from "@/store/localeStore";

interface ModelSelectItemProps {
  provider: ProviderMetadata;
  model: ModelMetadata;
  isDefault: boolean;
  isSelected: boolean;
  showProviderIcon?: boolean;
  onSetDefault: (e: React.MouseEvent, providerName: string, modelName: string) => void;
}

export function ModelSelectItem({
  provider,
  model,
  isDefault,
  isSelected,
  showProviderIcon = false,
  onSetDefault,
}: ModelSelectItemProps) {
  const locale = useLocaleStore((state) => state.locale);
  const label = model.label || model.name;
  const providerLabel = (provider as { displayName?: string }).displayName || provider.name;
  const setDefaultLabel = translate(locale, 'modelChooser.setDefault');
  const clearDefaultLabel = translate(locale, 'modelChooser.clearDefault');

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          className={cn(
            "group flex w-full items-center gap-2 rounded-md px-2 py-1 min-h-7 cursor-pointer",
            isSelected
              ? "bg-slate-200/70 dark:bg-white/10"
              : "hover:bg-slate-100/80 dark:hover:bg-white/5"
          )}
        >
          {showProviderIcon && <ProviderGlyph provider={provider} size={14} />}
          <span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-slate-700 dark:text-slate-200">
            {label}
          </span>
          {/*
            The default model is decided from the row itself, on the path that
            already saves it: the star makes this model the default, and the
            filled star on the default clicks back to no default. It is a button
            inside the row, so it stops the row from selecting the model - see
            `handleSetDefault`. The stop is on pointerup too: the Radix select
            item selects on the item's own pointerup, which bubbles from this
            button and would unmount the row before the click ever fired, leaving
            the press dead. The star stays hidden until the row is hovered, except
            when the filled star has to say which model is the default.
          */}
          <button
            type="button"
            data-default-state={isDefault ? 'default' : 'unset'}
            title={isDefault ? clearDefaultLabel : setDefaultLabel}
            aria-label={isDefault ? clearDefaultLabel : setDefaultLabel}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => onSetDefault(e, provider.name, model.name)}
            className={cn(
              'shrink-0 rounded p-0.5 transition-opacity focus-visible:opacity-100',
              isDefault
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100',
            )}
          >
            <Star
              aria-hidden="true"
              className={cn(
                'h-3.5 w-3.5',
                isDefault
                  ? 'fill-yellow-400 text-yellow-500 dark:text-yellow-400'
                  : 'fill-transparent text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300',
              )}
            />
          </button>
        </div>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[420px] text-xs">
        <div className="space-y-0.5">
          <div>
            <span className="text-slate-400 mr-1">{translate(locale, 'modelChooser.modelId')}</span>
            {model.name}
          </div>
          <div className="text-slate-400">{providerLabel}</div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
