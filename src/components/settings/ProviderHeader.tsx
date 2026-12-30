"use client";
import React from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";
import { Loader2, Wifi, BugPlay, MoreVertical, Undo2, Sliders } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { getHtmlLang, translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import { useLocaleStore } from '@/store/localeStore';
import type { ProviderWithStatus } from "@/hooks/useProviderManagement";

function formatLastCheckedTime(locale: Locale, timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (diff < 60000) return translate(locale, 'provider.connection.justNow');
  const relativeTime = new Intl.RelativeTimeFormat(getHtmlLang(locale));
  if (diff < 3600000) return relativeTime.format(-Math.floor(diff / 60000), 'minute');
  if (diff < 86400000) return relativeTime.format(-Math.floor(diff / 3600000), 'hour');
  return relativeTime.format(-Math.floor(diff / 86400000), 'day');
}

interface ProviderHeaderProps {
  provider: ProviderWithStatus;
  isConnecting: boolean;
  isGloballyInitializing: boolean;
  resolvedIconSrc: string;
  onRefresh: (provider: ProviderWithStatus) => void;
  onOpenFetchDebugger?: (provider: ProviderWithStatus) => void;
  hasFetchRule?: boolean;
  onOpenSettings?: () => void;
  onResetUrl?: () => void;
  /** The phone pane is narrow, so the controls here carry 44dp hit areas instead of 28. */
  compact?: boolean;
}

function ProviderHeaderImpl(props: ProviderHeaderProps) {
  const locale = useLocaleStore((state) => state.locale);
  const {
    provider,
    compact,
    isConnecting,
    isGloballyInitializing,
    resolvedIconSrc,
    onRefresh,
  } = props;

  return (
    <div className={cn('flex items-center justify-between w-full px-5 py-3 border-b border-slate-200/50 dark:border-slate-700/40', compact && "px-0 py-2 border-b-0 dark:border-b-0")}>
      <div className="flex items-center gap-2.5 min-w-0 mr-3">
        <div className={cn("w-6 h-6 rounded-md overflow-hidden flex-shrink-0", compact && "size-10 rounded-xl")}>
          <Image
            src={resolvedIconSrc}
            alt={translate(locale, 'settings.providerHeader.iconAlt').replace('{0}', provider.name)}
            width={24}
            height={24}
            className={cn("w-6 h-6 object-contain", compact && "size-10")}
            priority
            key={`${provider.name}-${resolvedIconSrc}`}
          />
        </div>
        <div className="min-w-0">
          {/* The phone header is flat inside the detail flow, and the provider
              name wraps in full - a long name is the one thing here that must
              not lose its tail to an ellipsis. */}
          <div className={cn("font-medium text-slate-800 dark:text-slate-100 leading-tight", compact ? "text-base font-semibold whitespace-normal break-words leading-snug" : "text-[15px] truncate")}>
            {provider.displayName || provider.name}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-0.5 flex-shrink-0">
        {props.onOpenFetchDebugger && (
          <button
            onClick={(e) => { e.stopPropagation(); props.onOpenFetchDebugger?.(provider); }}
            className={cn(
              "p-1.5 rounded-lg focus:outline-none transition-colors",
              compact && "size-11",
              props.hasFetchRule
                ? "text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            )}
            title={translate(locale, 'settings.providerHeader.fetchDebugger')}
          >
            <BugPlay className="w-4 h-4" />
          </button>
        )}
        <TooltipProvider delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={async (e) => {
                  e.stopPropagation();
                  onRefresh(provider);
                }}
                disabled={isConnecting || isGloballyInitializing}
                className={cn(
                  "p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors",
                  compact && "size-11",
                )}
              >
                {isConnecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wifi className="w-4 h-4" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="center">
              <div className="text-xs max-w-xs">
                {isConnecting ? (
                  <p>{translate(locale, 'provider.connection.checkingTooltip')}</p>
                ) : provider.lastCheckedAt ? (
                  <div>
                    <p className="font-medium">{translate(locale, 'provider.connection.lastChecked').replace('{0}', formatLastCheckedTime(locale, provider.lastCheckedAt))}</p>
                    <p className="text-slate-400 mt-1">{translate(locale, 'provider.connection.recheck')}</p>
                  </div>
                ) : (
                  <p>{translate(locale, 'provider.connection.check')}</p>
                )}
              </div>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
        {props.onOpenSettings && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                onClick={(e) => e.stopPropagation()}
                className={cn(
                  "relative p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg focus:outline-none transition-colors",
                  compact && "size-11",
                  provider.preferences?.useBrowserRequest && "text-blue-600 dark:text-blue-400"
                )}
                title={translate(locale, 'settings.providerHeader.settings')}
              >
                <MoreVertical className="w-4 h-4" />
                {provider.preferences?.useBrowserRequest && (
                  <div className="absolute top-1 right-1 w-1.5 h-1.5 bg-blue-500 rounded-full" />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuLabel>{translate(locale, 'settings.providerHeader.settings')}</DropdownMenuLabel>
              <DropdownMenuSeparator />

              {props.onResetUrl && (
                <DropdownMenuItem
                  title={translate(locale, 'provider.connection.restoreDefaults')}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onResetUrl?.();
                  }}
                >
                  <Undo2 />
                  {translate(locale, 'provider.connection.resetUrl')}
                </DropdownMenuItem>
              )}

              <DropdownMenuItem
                title={translate(locale, 'settings.providerHeader.advancedOptionsHint')}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onOpenSettings?.();
                }}
              >
                <Sliders />
                {translate(locale, 'settings.providerHeader.advancedOptions')}
                {provider.preferences?.useBrowserRequest && (
                  <span className="ml-auto h-1.5 w-1.5 rounded-full bg-blue-500" />
                )}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}

export const ProviderHeader = React.memo(ProviderHeaderImpl, (prev, next) => {
  return (
    prev.provider.name === next.provider.name &&
    prev.provider.displayName === next.provider.displayName &&
    prev.resolvedIconSrc === next.resolvedIconSrc &&
    prev.isConnecting === next.isConnecting &&
    prev.isGloballyInitializing === next.isGloballyInitializing &&
    prev.provider.lastCheckedAt === next.provider.lastCheckedAt &&
    (prev.provider.preferences?.useBrowserRequest ?? false) === (next.provider.preferences?.useBrowserRequest ?? false) &&
    prev.hasFetchRule === next.hasFetchRule
  );
});
