'use client';

import { useEffect, useState } from 'react';
import { SettingsCard } from './SettingsCard';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { ToggleSwitch } from './ToggleSwitch';
import { RefreshCw } from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import {
  DEFAULT_RUN_SETTINGS,
  getRunSettings,
  resetRunSettings,
  setRunSettings,
  type RunSettings,
} from '@/lib/mcp/agentLoop/runSettings';

/**
 * Number field for a run setting: keeps a local draft while the user types,
 * commits the parsed value on blur/Enter, and reverts the draft when the
 * value is unparseable or the save fails.
 */
function RunSettingNumberField({
  id,
  label,
  value,
  onCommit,
}: {
  id: string;
  label: string;
  value: number;
  onCommit: (next: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const trimmed = draft.trim();
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(parsed) || parsed !== value) {
      void onCommit(parsed).then((ok) => {
        if (!ok) setDraft(String(value));
      });
      return;
    }
    setDraft(String(value));
  };

  return (
    <div className="flex items-center justify-between gap-4">
      <label
        htmlFor={id}
        className="text-xs text-slate-700 dark:text-slate-300"
      >
        {label}
      </label>
      <input
        id={id}
        type="number"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        className="h-7 w-28 px-2 text-xs border border-slate-200/60 dark:border-slate-700/40 rounded-md bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-slate-300"
      />
    </div>
  );
}

export function AgentRunSettings() {
  const t = useTranslation();
  const [settings, setSettings] = useState<RunSettings>(DEFAULT_RUN_SETTINGS);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getRunSettings()
      .then(setSettings)
      .catch(() => toast.error(t('agentRunSettings.loadFailed')));
    // Load once on mount; the runner reads its own settings at run start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = async (patch: Partial<RunSettings>): Promise<boolean> => {
    setSaving(true);
    try {
      setSettings(await setRunSettings(patch));
      return true;
    } catch {
      toast.error(t('agentRunSettings.saveFailed'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      await resetRunSettings();
      setSettings(DEFAULT_RUN_SETTINGS);
    } catch {
      toast.error(t('agentRunSettings.resetFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsCard>
      <SettingsSectionHeader
        icon={RefreshCw}
        title={t('agentRunSettings.title')}
      />
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        {t('agentRunSettings.description')}
      </p>
      <div className="space-y-2 pt-1">
        <RunSettingNumberField
          id="agent-run-max-tool-rounds"
          label={t('agentRunSettings.maxToolRounds')}
          value={settings.maxToolRounds}
          onCommit={(next) => commit({ maxToolRounds: next })}
        />
        <p className="text-[10px] text-slate-400">
          {t('agentRunSettings.maxToolRoundsHint')}
        </p>
        <ToggleSwitch
          label={t('agentRunSettings.retryEnabled')}
          checked={settings.retryEnabled}
          onChange={(checked) => void commit({ retryEnabled: checked })}
        />
        <RunSettingNumberField
          id="agent-run-max-retries"
          label={t('agentRunSettings.maxRetries')}
          value={settings.maxRetries}
          onCommit={(next) => commit({ maxRetries: next })}
        />
        <RunSettingNumberField
          id="agent-run-retry-delay"
          label={t('agentRunSettings.retryDelayMs')}
          value={settings.retryDelayMs / 1000}
          onCommit={(next) => commit({ retryDelayMs: Math.round(next * 1000) })}
        />
        <RunSettingNumberField
          id="agent-run-tool-timeout"
          label={t('agentRunSettings.toolTimeoutMs')}
          value={settings.toolTimeoutMs / 60000}
          onCommit={(next) =>
            commit({ toolTimeoutMs: Math.round(next * 60000) })
          }
        />
        <ToggleSwitch
          label={t('agentRunSettings.autoCompact')}
          checked={settings.autoCompact}
          onChange={(checked) => void commit({ autoCompact: checked })}
        />
        <RunSettingNumberField
          id="agent-run-compact-threshold"
          label={t('agentRunSettings.compactThreshold')}
          value={settings.compactThreshold}
          onCommit={(next) => commit({ compactThreshold: next })}
        />
        <p className="text-[10px] text-slate-400">
          {t('agentRunSettings.compactThresholdHint')}
        </p>
        <div className="pt-1">
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={saving}
            className="h-7 px-2 text-xs rounded-md border border-slate-200/60 dark:border-slate-700/40 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
          >
            {t('agentRunSettings.reset')}
          </button>
        </div>
      </div>
    </SettingsCard>
  );
}
