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
  scriptNetworkConversationGrantKey,
  setScriptConversationEnabled,
  setScriptGlobalEnabled,
  setScriptNetworkConversationEnabled,
  setScriptNetworkGlobalEnabled,
} from '@/lib/mcp/scriptGrant';
import { useConversationAccessStore } from '@/store/conversationAccessStore';
import { useScriptGrantStore } from '@/store/scriptGrantStore';
import { cn } from '@/lib/utils';

interface ScriptExecutionSettingsProps {
  compact?: boolean;
}

interface GlobalControlProps {
  compact: boolean;
  enabled: boolean;
  label: string;
  hint: string;
  onChange: (enabled: boolean) => void;
  t: ReturnType<typeof useTranslation>;
  hintClass: string;
}

function GlobalControl({
  compact,
  enabled,
  label,
  hint,
  onChange,
  t,
  hintClass,
}: GlobalControlProps) {
  if (compact) {
    return (
      <div className="mt-3">
        <ToggleSwitch
          compact
          label={label}
          checked={enabled}
          onChange={onChange}
        />
        <p className={hintClass}>{hint}</p>
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-slate-200/60 dark:border-slate-700/40 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
            {label}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {hint}
          </div>
        </div>
        <div className="shrink-0 flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              onClick={() => onChange(value)}
              className={cn(
                'px-2.5 py-1 text-[11px] transition-colors',
                enabled === value
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800',
              )}
            >
              {value
                ? t('settings.security.script.on')
                : t('settings.security.script.off')}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

interface ConversationControlProps {
  compact: boolean;
  conversationId: string | null;
  granted: boolean;
  globallyEnabled?: boolean;
  title: string;
  hint: string;
  noConversationText: string;
  noticeText: string;
  grantLabel: string;
  revokeLabel: string;
  onGrant: () => void;
  onRevoke: () => void;
  hintClass: string;
}

function ConversationControl({
  compact,
  conversationId,
  granted,
  globallyEnabled = false,
  title,
  hint,
  noConversationText,
  noticeText,
  grantLabel,
  revokeLabel,
  onGrant,
  onRevoke,
  hintClass,
}: ConversationControlProps) {
  if (!conversationId) {
    return <p className={cn('mt-2', hintClass)}>{noConversationText}</p>;
  }
  if (globallyEnabled) {
    return (
      <p
        className={cn(
          'mt-3 rounded-lg border border-emerald-300/60 bg-emerald-50/60 px-2.5 py-2 text-xs text-emerald-700 dark:border-emerald-700/50 dark:bg-emerald-950/20 dark:text-emerald-300',
        )}
      >
        {noticeText}
      </p>
    );
  }
  if (granted) {
    if (compact) {
      return (
        <div className="mt-3 grid gap-2">
          <p className="rounded-lg border border-amber-300/60 bg-amber-50/60 px-2.5 py-2 text-xs text-amber-700 dark:border-amber-700/50 dark:bg-amber-950/20 dark:text-amber-300">
            {noticeText}
          </p>
          <button
            type="button"
            className={settingsSecondaryButtonClass}
            onClick={onRevoke}
          >
            {revokeLabel}
          </button>
        </div>
      );
    }
    return (
      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-300/60 dark:border-amber-700/50 bg-amber-50/60 dark:bg-amber-950/20 px-2.5 py-2">
        <span className="text-[11px] text-amber-700 dark:text-amber-300">
          {noticeText}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-[11px]"
          onClick={onRevoke}
        >
          {revokeLabel}
        </Button>
      </div>
    );
  }
  if (compact) {
    return (
      <div className="mt-3 grid gap-2">
        <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
          {title}
        </div>
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {hint}
        </p>
        <button
          type="button"
          className={settingsPrimaryButtonClass}
          onClick={onGrant}
        >
          {grantLabel}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-slate-200/60 dark:border-slate-700/40 px-2.5 py-2">
      <div className="min-w-0">
        <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
          {title}
        </div>
        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          {hint}
        </div>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="h-8 shrink-0 px-2.5 text-[11px]"
        onClick={onGrant}
      >
        {grantLabel}
      </Button>
    </div>
  );
}

/**
 * The script execution (#324) and network (#326) grants: off by default,
 * global switch plus the current conversation's grant, and revocation that
 * cancels running scripts. Both capabilities stay independent: network never
 * turns execution on, and execution alone never injects fetch.
 */
export function ScriptExecutionSettings({
  compact = false,
}: ScriptExecutionSettingsProps) {
  const t = useTranslation();
  const conversationId = useChatStore((s) => s.currentConversationId);
  const globalEnabled = useScriptGrantStore((s) => s.globalEnabled ?? false);
  const globalNetworkEnabled = useScriptGrantStore(
    (s) => s.globalNetworkEnabled ?? false,
  );
  const conversationAccess = useConversationAccessStore((s) =>
    conversationId ? s.conversations[conversationId] : undefined,
  );
  const conversationGranted =
    conversationAccess?.tools.includes(scriptConversationGrantKey()) ?? false;
  const conversationNetworkGranted =
    conversationAccess?.tools.includes(scriptNetworkConversationGrantKey()) ??
    false;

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
  const onGrantNetwork = useCallback(() => {
    if (!conversationId) return;
    void setScriptNetworkConversationEnabled(conversationId, true);
  }, [conversationId]);
  const onRevokeNetwork = useCallback(() => {
    if (!conversationId) return;
    void setScriptNetworkConversationEnabled(conversationId, false);
  }, [conversationId]);

  const hintClass = compact
    ? 'mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400'
    : 'text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed';

  const content = (
    <>
      <p className={hintClass}>{t('settings.security.script.description')}</p>
      <GlobalControl
        compact={compact}
        enabled={globalEnabled}
        label={t('settings.security.script.global')}
        hint={t('settings.security.script.globalHint')}
        onChange={(enabled) => void setScriptGlobalEnabled(enabled)}
        t={t}
        hintClass={hintClass}
      />
      <ConversationControl
        compact={compact}
        conversationId={conversationId}
        granted={conversationGranted}
        globallyEnabled={globalEnabled}
        title={t('settings.security.script.conversation')}
        hint={t('settings.security.script.conversationHint')}
        noConversationText={t('settings.security.script.noConversation')}
        noticeText={t('settings.security.script.conversationNotice')}
        grantLabel={t('settings.security.script.grantConversation')}
        revokeLabel={t('settings.security.script.revokeConversation')}
        onGrant={onGrantConversation}
        onRevoke={onRevokeConversation}
        hintClass={hintClass}
      />

      <div
        className={cn(
          'mt-4 border-t pt-3',
          compact
            ? 'border-slate-200/70 dark:border-white/[0.06]'
            : 'border-slate-200/60 dark:border-slate-700/40',
        )}
      >
        <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
          {t('settings.security.script.network')}
        </div>
        <p className={hintClass}>{t('settings.security.script.networkHint')}</p>
        <GlobalControl
          compact={compact}
          enabled={globalNetworkEnabled}
          label={t('settings.security.script.networkGlobal')}
          hint={t('settings.security.script.networkGlobalHint')}
          onChange={(enabled) => void setScriptNetworkGlobalEnabled(enabled)}
          t={t}
          hintClass={hintClass}
        />
        <ConversationControl
          compact={compact}
          conversationId={conversationId}
          granted={conversationNetworkGranted}
          globallyEnabled={globalNetworkEnabled}
          title={t('settings.security.script.networkConversation')}
          hint={t('settings.security.script.networkConversationHint')}
          noConversationText={t(
            'settings.security.script.networkNoConversation',
          )}
          noticeText={t('settings.security.script.networkConversationNotice')}
          grantLabel={t('settings.security.script.grantNetworkConversation')}
          revokeLabel={t('settings.security.script.revokeNetworkConversation')}
          onGrant={onGrantNetwork}
          onRevoke={onRevokeNetwork}
          hintClass={hintClass}
        />
      </div>
    </>
  );

  if (compact) {
    return (
      <div className={settingsCardPaddedClass}>
        <h3 className={settingsCardTitleClass}>
          {t('settings.security.script.title')}
        </h3>
        {content}
      </div>
    );
  }

  return (
    <SettingsCard>
      <SettingsSectionHeader
        icon={Code}
        title={t('settings.security.script.title')}
      />
      {content}
    </SettingsCard>
  );
}
