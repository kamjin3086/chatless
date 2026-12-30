"use client";

/**
 * 网络搜索快速切换组件
 * 
 * 使用统一的 ActionPanel 组件实现，提供网络搜索开关和提供商选择
 * 启用时显示蓝色高亮
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Globe, Check, Settings, ExternalLink } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { translate } from '@/i18n';
import type { TranslationKey } from '@/i18n/types';
import { useLocaleStore } from '@/store/localeStore';
import { useWebSearchStore, type SearchProvider } from "@/store/webSearchStore";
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

export function WebSearchToggle({
  conversationId,
  disabled = false,
}: WebSearchToggleProps) {
  const locale = useLocaleStore((state) => state.locale);
  const t = (key: TranslationKey) => translate(locale, key);
  const [open, setOpen] = useState(false);
  const webSearch = useWebSearchStore();
  const router = useRouter();
  const androidNavigation = useAndroidChatNavigation();
  const android = Boolean(androidNavigation);

  const configured = providerConfiguredMap({
    apiKeyGoogle: webSearch.apiKeyGoogle,
    cseIdGoogle: webSearch.cseIdGoogle,
    apiKeyBing: webSearch.apiKeyBing,
    apiKeyOllama: webSearch.apiKeyOllama,
    apiKeyTavily: webSearch.apiKeyTavily,
    apiKeyBrave: webSearch.apiKeyBrave,
    searxngBaseUrl: webSearch.searxngBaseUrl,
  });

  const currentProvider = conversationId
    ? webSearch.getConversationProvider(conversationId)
    : webSearch.provider;

  const handleProviderChange = (provider: SearchProvider) => {
    if (!configured[provider]) return;
    if (conversationId) {
      webSearch.setConversationProvider(conversationId, provider as any);
    }
  };

  const handleGoToSettings = () => {
    setOpen(false);
    if (androidNavigation) {
      androidNavigation.openSettings('webSearch');
      return;
    }
    router.push("/settings?tab=webSearch");
  };

  const isEnabled = webSearch.isWebSearchEnabled;

  return (
    <ActionPanel open={open} onOpenChange={setOpen}>
      <ActionPanelTrigger>
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          className={cn(
            "composer-tool h-8 w-8 shrink-0 rounded-md border-0 bg-transparent shadow-none hover:bg-transparent dark:hover:bg-transparent",
            isEnabled
              ? "glass-chip-search"
              : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          )}
          title={t('chatComposer.webSearch')}
          aria-label={t('chatComposer.webSearch')}
        >
          <Globe className="w-4 h-4" />
        </Button>
      </ActionPanelTrigger>

      <ActionPanelContent width="md" maxHeight="20rem">
        <ActionPanelHeader
          title={t('chatComposer.webSearch')}
          aria-label={t('chatComposer.webSearch')}
          icon={<Globe className={cn("w-4 h-4", isEnabled ? "text-sky-600 dark:text-sky-400" : "text-slate-400")} />}
          action={
            <div className="flex items-center gap-2">
              <span className={cn(
                "text-[11px]",
                isEnabled ? "text-sky-600 dark:text-sky-400" : "text-slate-400"
              )}>
                {t(isEnabled ? 'chatComposer.enabled' : 'chatComposer.disabled')}
              </span>
              <Switch
                size="sm"
                aria-label={t('chatComposer.webSearch')}
                checked={isEnabled}
                onCheckedChange={(v) => webSearch.toggleWebSearch(!!v)}
              />
            </div>
          }
        />

        <ActionPanelDivider />

        <div className="px-3 py-2">
          <p className="text-[11px] font-medium text-slate-400 dark:text-slate-500 uppercase tracking-wide">
            {t('chatComposer.searchProvider')}
          </p>
        </div>

        <ActionPanelList maxHeight="10rem">
          {conversationId ? (
            listAllProviders().map((provider) => {
              const isConfigured = configured[provider];
              const isSelected = currentProvider === provider;

              return (
                <ActionPanelItem
                  key={provider}
                  title={provider === 'custom_scrape' ? t('chatComposer.customSearchProvider') : providerLabel(provider)}
                  description={
                    t(!isConfigured
                      ? 'chatComposer.providerNotConfigured'
                      : provider === 'duckduckgo'
                        ? 'chatComposer.providerFree'
                        : 'chatComposer.providerConfigured')
                  }
                  selected={isSelected}
                  disabled={!isConfigured}
                  suffix={isSelected ? <Check className="w-4 h-4 text-slate-600 dark:text-slate-300" /> : null}
                  onClick={() => handleProviderChange(provider)}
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
