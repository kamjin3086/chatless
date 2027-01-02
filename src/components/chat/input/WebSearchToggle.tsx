"use client";

/**
 * Web search mode toggle (off / smart / prefer).
 *
 * First use shows a disclosure and consents to nothing: no mode is applied
 * until the user explicitly picks one, including Off. Mode changes go through
 * the store's setMode, whose failure keeps the previous mode and offers a
 * retry. Provider readiness is derived from providerConfiguredMap; the
 * provider picker and settings entry are preserved.
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Globe, Check, Settings, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { translate } from '@/i18n';
import type { TranslationKey } from '@/i18n/types';
import { useLocaleStore } from '@/store/localeStore';
import {
  useWebSearchStore,
  type SearchProvider,
  type WebSearchMode,
} from "@/store/webSearchStore";
import { useNetworkPreferences } from '@/store/networkPreferences';
import { useRouter } from "next/navigation";
import { useAndroidChatNavigation } from '@/components/chat/androidChatNavigation';
import {
  ActionPanel,
  ActionPanelTrigger,
  ActionPanelContent,
  ActionPanelHeader,
  ActionPanelList,
  ActionPanelItem,
  ActionPanelDivider,
  ActionPanelFooter,
} from "@/components/ui/action-panel";
import { listAllProviders, providerConfiguredMap, providerLabel } from "@/lib/websearch/registry";

interface WebSearchToggleProps {
  conversationId?: string;
  disabled?: boolean;
}

const MODES: Array<{
  mode: WebSearchMode;
  labelKey: TranslationKey;
  descriptionKey: TranslationKey;
}> = [
  { mode: 'off', labelKey: 'chatComposer.webSearchModeOff', descriptionKey: 'chatComposer.webSearchModeOffDescription' },
  { mode: 'smart', labelKey: 'chatComposer.webSearchModeSmart', descriptionKey: 'chatComposer.webSearchModeSmartDescription' },
  { mode: 'prefer', labelKey: 'chatComposer.webSearchModePrefer', descriptionKey: 'chatComposer.webSearchModePreferDescription' },
];

export function WebSearchToggle({
  conversationId,
  disabled = false,
}: WebSearchToggleProps) {
  const locale = useLocaleStore((state) => state.locale);
  const t = (key: TranslationKey) => translate(locale, key);
  const [open, setOpen] = useState(false);
  const [savingMode, setSavingMode] = useState<WebSearchMode | null>(null);
  const [failedMode, setFailedMode] = useState<WebSearchMode | null>(null);
  const router = useRouter();
  const androidNavigation = useAndroidChatNavigation();
  const android = Boolean(androidNavigation);

  const config = useWebSearchStore(state => state);
  const { mode, modeChosen, initialized, setMode, setConversationProvider } = config;
  const currentProvider = conversationId ? config.getConversationProvider(conversationId) : config.provider;
  const configured = providerConfiguredMap(config);
  const providerReady = configured[currentProvider];
  const { offline, initialized: networkReady } = useNetworkPreferences(state => state);
  const isActive = initialized && modeChosen && mode !== 'off' && networkReady && !offline && providerReady;

  const applyMode = async (nextMode: WebSearchMode) => {
    if (!initialized || savingMode !== null) return;
    setSavingMode(nextMode);
    setFailedMode(null);
    const saved = await setMode(nextMode);
    setSavingMode(null);
    if (!saved) setFailedMode(nextMode);
  };

  const handleProviderChange = (next: SearchProvider) => {
    if (!configured[next] || !conversationId) return;
    setConversationProvider(conversationId, next);
  };

  const handleGoToSettings = () => {
    setOpen(false);
    if (androidNavigation) {
      androidNavigation.openSettings('webSearch');
      return;
    }
    router.push("/settings?tab=webSearch");
  };

  return (
    <ActionPanel open={open} onOpenChange={setOpen}>
      <ActionPanelTrigger>
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          className={cn(
            "composer-tool h-8 w-8 shrink-0 rounded-md border-0 bg-transparent shadow-none hover:bg-transparent dark:hover:bg-transparent",
            isActive
              ? "glass-chip-search"
              : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          )}
          title={t('chatComposer.webSearch')}
          aria-label={t('chatComposer.webSearch')}
        >
          <Globe className="w-4 h-4" />
        </Button>
      </ActionPanelTrigger>

      <ActionPanelContent width="md" collisionPadding={8}
        className="overflow-y-auto overscroll-contain"
        style={{ maxWidth: 'calc(100vw - 16px)', maxHeight: 'min(36rem, var(--radix-popover-content-available-height))' }}>
        <ActionPanelHeader
          title={t('chatComposer.webSearchMode')}
          subtitle={!modeChosen ? t('chatComposer.webSearchNotChosen') : undefined}
          icon={<Globe className={cn("w-4 h-4", isActive ? "text-sky-600 dark:text-sky-400" : "text-slate-400")} />}
        />

        {(!modeChosen || mode === 'off') && (
          <p className="px-3 py-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400" role="note">
            {t('chatComposer.webSearchFirstUseDisclosure')}
          </p>
        )}

        <ActionPanelDivider />

        {!initialized && <button type="button" className="min-h-11 px-3 text-sm underline" onClick={() => void config._load()}>{t('error.retry')}</button>}
        <ActionPanelList maxHeight="none">
          {MODES.map(({ mode: option, labelKey, descriptionKey }) => (
            <ActionPanelItem
              key={option}
              title={t(labelKey)}
              description={t(descriptionKey)}
              aria-pressed={modeChosen && mode === option}
              selected={modeChosen && mode === option}
              disabled={!initialized || savingMode !== null}
              className={cn("[&_p]:whitespace-normal [&_p]:break-words", android && "min-h-11")}
              suffix={modeChosen && mode === option ? <Check className="w-4 h-4 text-slate-600 dark:text-slate-300" /> : null}
              onClick={() => void applyMode(option)}
            />
          ))}
        </ActionPanelList>

        {failedMode !== null && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-red-600 dark:text-red-400" role="alert">
            <span>{t('chatComposer.webSearchSaveFailed')}</span>
            <button
              type="button"
              onClick={() => void applyMode(failedMode)}
              className={cn("shrink-0 underline", android && "min-h-11")}
            >
              {t('error.retry')}
            </button>
          </div>
        )}

        {modeChosen && mode !== 'off' && !providerReady && (
          <p className="px-3 py-2 text-xs leading-relaxed text-amber-600 dark:text-amber-400" role="status">
            {t('chatComposer.webSearchProviderNotReady')} ({providerLabel(currentProvider)})
          </p>
        )}

        {offline && (
          <p className="px-3 py-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400" role="status">
            {t('chatComposer.webSearchOffline')}
          </p>
        )}

        <ActionPanelDivider />

        <div className="px-3 py-2">
          <p className="text-[11px] font-medium text-slate-400 dark:text-slate-500 uppercase tracking-wide">
            {t('chatComposer.searchProvider')}
          </p>
        </div>

        <ActionPanelList maxHeight="10rem">
          {conversationId ? (
            listAllProviders().map((entry) => {
              const isConfigured = configured[entry];
              const isSelected = currentProvider === entry;
              return (
                <ActionPanelItem
                  key={entry}
                  title={entry === 'custom_scrape' ? t('chatComposer.customSearchProvider') : providerLabel(entry)}
                  description={
                    t(!isConfigured
                      ? 'chatComposer.providerNotConfigured'
                      : entry === 'duckduckgo'
                        ? 'chatComposer.providerFree'
                        : 'chatComposer.providerConfigured')
                  }
                  selected={isSelected}
                  disabled={!initialized || !isConfigured}
                  className={cn(android && "min-h-11")}
                  suffix={isSelected ? <Check className="w-4 h-4 text-slate-600 dark:text-slate-300" /> : null}
                  onClick={() => handleProviderChange(entry)}
                />
              );
            })
          ) : (
            <div className="px-3 py-4 text-center text-[12px] text-slate-400">
              {t('chatComposer.chooseSearchConversation')}
            </div>
          )}
        </ActionPanelList>

        <ActionPanelFooter>
          <button
            onClick={handleGoToSettings}
            className={cn(
              "inline-flex items-center gap-1.5 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition-colors",
              android ? "min-h-11 w-full text-sm" : "text-[11px]",
            )}
          >
            <Settings className="w-3.5 h-3.5" />
            {t('chatComposer.configureSearchKeys')}
            <ExternalLink className="w-3 h-3 opacity-60" />
          </button>
        </ActionPanelFooter>
      </ActionPanelContent>
    </ActionPanel>
  );
}
