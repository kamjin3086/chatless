'use client';

import { useManualCompact } from '@/components/chat/useManualCompact';
import { useTranslation } from '@/i18n/useTranslation';
import { cn } from '@/lib/utils';
import { useChatStore } from '@/store/chatStore';
import { Layers, RefreshCw, RotateCcw } from 'lucide-react';
import React from 'react';
import {
  FOLD_DELAY_OPTIONS_MS,
  RunSettingNumberField,
  RunSettingSelectField,
  useRunSettingsEditor,
} from './AgentRunSettings';
import { AndroidLogExportButton } from './AndroidLogsSection';
import { ScriptExecutionSettings } from './ScriptExecutionSettings';
import { ToggleSwitch } from './ToggleSwitch';
import { SettingsSectionHeader } from './androidSettingsChrome';
import {
  settingsCardClass,
  settingsCardTitleClass,
  settingsPageClass,
  settingsPageHintClass,
  settingsPrimaryButtonClass,
  settingsSecondaryButtonClass,
} from './androidSettingsChrome';

const rowDivider = 'border-t border-slate-100 dark:border-white/[0.06]';
const numberStyles =
  '[&_input]:h-11 [&_input]:w-20 [&_input]:rounded-xl [&_input]:text-base [&_label]:text-sm';
// Same touch-target sizing as the number rows, for the select control.
const selectStyles =
  '[&_select]:h-11 [&_select]:w-32 [&_select]:rounded-xl [&_select]:text-base [&_label]:text-sm';
const hintClass =
  'mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400';

export function AndroidRunSettingsSection({
  onOpenConversation,
}: {
  onOpenConversation?: () => void;
}) {
  const t = useTranslation();
  const { settings, saving, commit, reset } = useRunSettingsEditor();
  const conversationId = useChatStore((state) => state.currentConversationId);
  // The same availability decision as the composer ring and the chat header:
  // block, meter and the request all come from the one hook, so the entries
  // cannot disagree and no window-loading effect is duplicated here.
  const {
    pending: compactPending,
    request: queueCompact,
    block: compactBlock,
    meter: usageMeter,
  } = useManualCompact(conversationId);
  return (
    <div className={settingsPageClass}>
      <div className="px-1">
        <SettingsSectionHeader title={t('agentRunSettings.title')} />
        <p className={settingsPageHintClass}>
          {t('agentRunSettings.description')}
        </p>
      </div>

      <section className={settingsCardClass}>
        <div className="px-4 pb-1 pt-4">
          <h3 className={settingsCardTitleClass}>
            {t('agentRunSettings.executionSection')}
          </h3>
        </div>
        <div className="px-4 pb-4 pt-4">
          <div className="grid gap-4">
            <div className={numberStyles}>
              <RunSettingNumberField
                id="android-run-max-tool-rounds"
                label={t('agentRunSettings.maxToolRounds')}
                value={settings.maxToolRounds}
                onCommit={(next) => commit({ maxToolRounds: next })}
              />
              <p className={hintClass}>
                {t('agentRunSettings.maxToolRoundsHint')}
              </p>
            </div>
            <div className={numberStyles}>
              <RunSettingNumberField
                id="android-run-tool-timeout"
                label={t('agentRunSettings.toolTimeoutMs')}
                value={settings.toolTimeoutMs / 60000}
                onCommit={(next) =>
                  commit({ toolTimeoutMs: Math.round(next * 60000) })
                }
              />
            </div>
            <div className={selectStyles}>
              <RunSettingSelectField
                id="android-run-fold-delay"
                label={t('agentRunSettings.foldDelay')}
                value={settings.processFoldDelayMs}
                options={FOLD_DELAY_OPTIONS_MS.map((ms) => ({
                  value: ms,
                  label: t('agentRunSettings.foldDelayOption').replace(
                    '{seconds}',
                    String(ms / 1000),
                  ),
                }))}
                onCommit={(next) => commit({ processFoldDelayMs: next })}
              />
              <p className={hintClass}>{t('agentRunSettings.foldDelayHint')}</p>
            </div>
          </div>
        </div>
        <div className={cn('px-4 py-3', rowDivider)}>
          <ToggleSwitch
            compact
            label={t('agentRunSettings.retryEnabled')}
            checked={settings.retryEnabled}
            onChange={(checked) => void commit({ retryEnabled: checked })}
          />
          <p className={hintClass}>{t('agentRunSettings.retryHint')}</p>
        </div>
        {settings.retryEnabled && (
          <div className={cn('grid gap-4 px-4 py-3', rowDivider)}>
            <div className={numberStyles}>
              <RunSettingNumberField
                id="android-run-max-retries"
                label={t('agentRunSettings.maxRetries')}
                value={settings.maxRetries}
                onCommit={(next) => commit({ maxRetries: next })}
              />
            </div>
            <div className={numberStyles}>
              <RunSettingNumberField
                id="android-run-retry-delay"
                label={t('agentRunSettings.retryDelayMs')}
                value={settings.retryDelayMs / 1000}
                onCommit={(next) =>
                  commit({ retryDelayMs: Math.round(next * 1000) })
                }
              />
            </div>
          </div>
        )}
      </section>

      {/* The script execution grant (#324) lives with the run settings on the
          phone: the desktop security page is never mounted in this surface,
          so this card is the only place a user can grant scripts for the
          current conversation or the whole app from Android. */}
      <ScriptExecutionSettings compact />

      <section className={settingsCardClass}>
        <div className="px-4 pb-1 pt-4">
          <h3 className={settingsCardTitleClass}>
            {t('compressionSettings.title')}
          </h3>
          <p className={cn('mt-1', hintClass)}>
            {t('compressionSettings.description')}
          </p>
        </div>
        <div className="px-4 py-2">
          <ToggleSwitch
            compact
            label={t('agentRunSettings.autoCompact')}
            checked={settings.autoCompact}
            onChange={(checked) => void commit({ autoCompact: checked })}
          />
        </div>
        {settings.autoCompact && (
          <div className={cn('px-4 py-3', rowDivider)}>
            <div className={numberStyles}>
              <RunSettingNumberField
                id="android-run-compact-threshold"
                label={t('agentRunSettings.compactThreshold')}
                value={settings.compactThreshold}
                onCommit={(next) => commit({ compactThreshold: next })}
              />
            </div>
            <p className={hintClass}>
              {t('agentRunSettings.compactThresholdHint')}
            </p>
          </div>
        )}
        <div className={cn('px-4 py-3', rowDivider)}>
          <button
            type="button"
            disabled={
              !conversationId ||
              compactPending ||
              saving ||
              Boolean(compactBlock)
            }
            onClick={() => queueCompact()}
            className={settingsPrimaryButtonClass}
          >
            {compactPending ? (
              <RefreshCw aria-hidden className="size-4 animate-spin" />
            ) : (
              <Layers aria-hidden className="size-4" />
            )}
            {compactPending
              ? t('agentProgress.compacting')
              : t('compressionSettings.manual')}
          </button>
          <p className={hintClass}>{t('compressionSettings.manualHint')}</p>
          {compactBlock && (
            <p className={hintClass}>
              {compactBlock === 'window-unknown'
                ? t('chatComposer.contextWindowUnknown')
                : compactBlock === 'nothing-to-summarize'
                  ? t('chatComposer.contextNotEnough')
                  : t('chatComposer.compressBlockedTooLow').replace(
                      '{percent}',
                      usageMeter.label,
                    )}
            </p>
          )}
          {!conversationId && onOpenConversation && (
            <button
              type="button"
              onClick={onOpenConversation}
              className={cn(settingsSecondaryButtonClass, 'mt-3')}
            >
              {t('compressionSettings.openConversation')}
            </button>
          )}
        </div>
      </section>

      {/* Reset covers every run setting on this page - rounds, retries, timeout and
          compaction - so it sits after the last one it touches, before the logs. */}
      <div className="px-1">
        <button
          type="button"
          disabled={saving}
          onClick={() => void reset()}
          className={settingsSecondaryButtonClass}
        >
          <RotateCcw aria-hidden className="size-4" />
          {t('agentRunSettings.reset')}
        </button>
      </div>

      <section className={settingsCardClass}>
        <div className="px-4 pb-3 pt-4">
          <h3 className={settingsCardTitleClass}>
            {t('androidSettings.logs')}
          </h3>
          <p className={cn('mt-1', hintClass)}>
            {t('androidSettings.logsHint')}
          </p>
        </div>
        <div className="px-4 pb-4">
          <AndroidLogExportButton />
        </div>
      </section>
    </div>
  );
}
