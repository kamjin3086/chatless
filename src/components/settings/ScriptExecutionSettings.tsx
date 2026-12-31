'use client';

import { useCallback, useEffect, useState } from 'react';
import { Code } from 'lucide-react';
import { Button } from '@/components/ui/button';

import { SettingsCard } from './SettingsCard';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { useChatStore } from '@/store/chatStore';
import { useTranslation } from '@/i18n/useTranslation';
import {
  isScriptConversationGranted,
  setScriptConversationEnabled,
  setScriptGlobalEnabled,
} from '@/lib/mcp/scriptGrant';
import { useScriptGrantStore } from '@/store/scriptGrantStore';
import { cn } from '@/lib/utils';

/**
 * The script execution grant (#324): default off, global switch plus the
 * current conversation's grant, and revocation that cancels running scripts.
 *
 * Revocation is the destructive half of the control, so the conversation
 * row says what it does before the button does it.
 */
export function ScriptExecutionSettings() {
  const t = useTranslation();
  const conversationId = useChatStore((s) => s.currentConversationId);
  const [globalEnabled, setGlobalEnabled] = useState(false);
  const [conversationGranted, setConversationGranted] = useState(false);

  useEffect(() => {
    void useScriptGrantStore
      .getState()
      ._load()
      .then(() =>
        setGlobalEnabled(useScriptGrantStore.getState().globalEnabled),
      );
  }, []);

  useEffect(() => {
    setConversationGranted(isScriptConversationGranted(conversationId || ''));
  }, [conversationId]);

  const onChangeGlobal = useCallback(async (enabled: boolean) => {
    setGlobalEnabled(enabled);
    try {
      await setScriptGlobalEnabled(enabled);
    } catch (error) {
      console.error(
        '[ScriptExecutionSettings] saving script grant failed:',
        error,
      );
      setGlobalEnabled(useScriptGrantStore.getState().globalEnabled);
    }
  }, []);

  const onRevokeConversation = useCallback(async () => {
    await setScriptConversationEnabled(conversationId || '', false);
    setConversationGranted(false);
  }, [conversationId]);

  return (
    <SettingsCard>
      <SettingsSectionHeader
        icon={Code}
        title={t('settings.security.script.title')}
      />

      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
        {t('settings.security.script.description')}
      </p>

      <div className="mt-3 rounded-lg border border-slate-200/60 dark:border-slate-700/40 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
              {t('settings.security.script.global')}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {t('settings.security.script.globalHint')}
            </div>
          </div>
          <div className="shrink-0 flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
            {[false, true].map((enabled) => (
              <button
                key={String(enabled)}
                type="button"
                onClick={() => void onChangeGlobal(enabled)}
                className={cn(
                  'px-2.5 py-1 text-[11px] transition-colors',
                  globalEnabled === enabled
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800',
                )}
              >
                {enabled
                  ? t('settings.security.script.on')
                  : t('settings.security.script.off')}
              </button>
            ))}
          </div>
        </div>
      </div>

      {conversationGranted && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-300/60 dark:border-amber-700/50 bg-amber-50/60 dark:bg-amber-950/20 px-2.5 py-2">
          <span className="text-[11px] text-amber-700 dark:text-amber-300">
            {t('settings.security.script.conversationNotice')}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-6 px-2 text-[11px]"
            onClick={() => void onRevokeConversation()}
          >
            {t('settings.security.script.revokeConversation')}
          </Button>
        </div>
      )}
    </SettingsCard>
  );
}
