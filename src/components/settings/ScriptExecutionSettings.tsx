'use client';

import { useCallback, useEffect } from 'react';
import { Code } from 'lucide-react';
import { Button } from '@/components/ui/button';

import { SettingsCard } from './SettingsCard';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { ToggleSwitch } from './ToggleSwitch';
import {
  settingsCardPaddedClass,
  settingsCardTitleClass,
  settingsPrimaryButtonClass,
  settingsSecondaryButtonClass,
} from './androidSettingsChrome';
import { useChatStore } from '@/store/chatStore';
import { useTranslation } from '@/i18n/useTranslation';
import {
  scriptConversationGrantKey,
  setScriptConversationEnabled,
  setScriptGlobalEnabled,
} from '@/lib/mcp/scriptGrant';
import { useConversationAccessStore } from '@/store/conversationAccessStore';
import { useScriptGrantStore } from '@/store/scriptGrantStore';
import { cn } from '@/lib/utils';

/**
 * The script execution grant (#324): default off, global switch plus the
 * current conversation's grant, and revocation that cancels running scripts.
 *
 * The conversation row is the only way to grant scripts for one conversation
 * from the app, so it shows a grant action while the conversation is
 * ungranted and the revoke action once it is granted; revocation is the
 * destructive half of the control, so the granted row says what it does
 * before the button does it. Both levels read the stores directly, so the
 * card follows a conversation switch and a grant changed elsewhere without
 * a second copy of the state.
 *
 * `compact` is the phone mount (#324): the Android run settings page uses
 * switches and full-width touch buttons instead of the desktop card's
 * segmented control - the security page it replaces is never mounted on the
 * phone, so without this mount the grant was unreachable there.
 */
/** Phone mount (#324): switch + full-width touch controls instead of the desktop card. */
interface ScriptExecutionSettingsProps {
  compact?: boolean;
}

export function ScriptExecutionSettings({
  compact = false,
}: ScriptExecutionSettingsProps) {
  const t = useTranslation();
  const conversationId = useChatStore((s) => s.currentConversationId);
  const globalEnabled = useScriptGrantStore((s) => s.globalEnabled);
  const conversationAccess = useConversationAccessStore((s) =>
    conversationId ? s.conversations[conversationId] : undefined,
  );
  const conversationGranted =
    conversationAccess?.tools.includes(scriptConversationGrantKey()) ?? false;

  useEffect(() => {
    void useScriptGrantStore.getState()._load();
  }, []);

  const onGrantConversation = useCallback(() => {
    if (!conversationId) return;
    void setScriptConversationEnabled(conversationId, true);
  }, [conversationId]);

  const onRevokeConversation = useCallback(() => {
    if (!conversationId) return;
    void setScriptConversationEnabled(conversationId, false);
  }, [conversationId]);

  const hintClass = compact
    ? 'mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400'
    : 'text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed';

  const globalControl = compact ? (
    <div className="mt-3">
      <ToggleSwitch
        compact
        label={t('settings.security.script.global')}
        checked={globalEnabled}
        onChange={(checked) => void setScriptGlobalEnabled(checked)}
      />
      <p className={hintClass}>{t('settings.security.script.globalHint')}</p>
    </div>
  ) : (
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
              onClick={() => void setScriptGlobalEnabled(enabled)}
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
  );

  const conversationControl = !conversationId ? (
    <p className={cn('mt-2', hintClass)}>
      {t('settings.security.script.noConversation')}
    </p>
  ) : conversationGranted ? (
    compact ? (
      <div className="mt-3 grid gap-2">
        <p className="rounded-lg border border-amber-300/60 bg-amber-50/60 px-2.5 py-2 text-xs text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/20 dark:text-amber-300">
          {t('settings.security.script.conversationNotice')}
        </p>
        <button
          type="button"
          className={settingsSecondaryButtonClass}
          onClick={onRevokeConversation}
        >
          {t('settings.security.script.revokeConversation')}
        </button>
      </div>
    ) : (
      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-300/60 dark:border-amber-700/50 bg-amber-50/60 dark:bg-amber-950/20 px-2.5 py-2">
        <span className="text-[11px] text-amber-700 dark:text-amber-300">
          {t('settings.security.script.conversationNotice')}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-[11px]"
          onClick={onRevokeConversation}
        >
          {t('settings.security.script.revokeConversation')}
        </Button>
      </div>
    )
  ) : compact ? (
    <div className="mt-3 grid gap-2">
      <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
        {t('settings.security.script.conversation')}
      </div>
      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        {t('settings.security.script.conversationHint')}
      </p>
      <button
        type="button"
        className={settingsPrimaryButtonClass}
        onClick={onGrantConversation}
      >
        {t('settings.security.script.grantConversation')}
      </button>
    </div>
  ) : (
    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-slate-200/60 dark:border-slate-700/40 px-2.5 py-2">
      <div className="min-w-0">
        <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
          {t('settings.security.script.conversation')}
        </div>
        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          {t('settings.security.script.conversationHint')}
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="h-8 shrink-0 px-2.5 text-[11px]"
        onClick={onGrantConversation}
      >
        {t('settings.security.script.grantConversation')}
      </Button>
    </div>
  );

  if (compact) {
    return (
      <div className={settingsCardPaddedClass}>
        <h3 className={settingsCardTitleClass}>
          {t('settings.security.script.title')}
        </h3>
        <p className={hintClass}>{t('settings.security.script.description')}</p>
        {globalControl}
        {conversationControl}
      </div>
    );
  }

  return (
    <SettingsCard>
      <SettingsSectionHeader
        icon={Code}
        title={t('settings.security.script.title')}
      />
      <p className={hintClass}>{t('settings.security.script.description')}</p>
      {globalControl}
      {conversationControl}
    </SettingsCard>
  );
}
