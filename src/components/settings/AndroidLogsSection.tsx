'use client';

/**
 * Log export as a place (#272 review).
 *
 * The export button started as a debug aid bolted to the corner of the model list - a floating
 * pill over somebody's provider rows, labelled "临时调试用". It is still the only way to get a
 * log off a phone that is not plugged into a computer, which makes it a feature worth a door
 * rather than a sticker: here it sits with the sentence that says what it is for, as one button
 * rather than two doors for the same action.
 */
import React, { useCallback, useState } from 'react';
import { FileDown } from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import { Button } from '@/components/ui/button';
import { exportAndroidLogs } from '@/lib/android/androidLogExport';
import {
  SettingsSectionHeader,
  SettingsSectionHint,
} from './androidSettingsChrome';

export function AndroidLogsSection() {
  const t = useTranslation();
  const [busy, setBusy] = useState(false);

  const exportLogs = useCallback(async () => {
    setBusy(true);
    try {
      const outcome = await exportAndroidLogs();
      switch (outcome.kind) {
        case 'shared':
          toast.success(t('androidLogs.shared'));
          break;
        case 'saved':
          toast.success(t('androidLogs.saved').replace('{0}', outcome.name));
          break;
        case 'clipboard':
          toast.success(t('androidLogs.copied'));
          break;
        case 'empty':
          toast.info(t('androidLogs.empty'));
          break;
        case 'failed':
          toast.error(t('androidLogs.failed'));
          break;
        case 'cancelled':
          break;
      }
    } finally {
      setBusy(false);
    }
  }, [t]);

  return (
    <div className="flex min-h-0 flex-col p-4">
      <SettingsSectionHeader title={t('androidSettings.logs')} />
      <SettingsSectionHint>{t('androidSettings.logsHint')}</SettingsSectionHint>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void exportLogs()}
        className="h-12 w-full gap-2 text-[15px]"
      >
        <FileDown
          className={`size-4 shrink-0 ${busy ? 'animate-pulse' : ''}`}
          aria-hidden
        />
        {busy ? t('androidLogs.exporting') : t('androidLogs.export')}
      </Button>
    </div>
  );
}
