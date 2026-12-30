'use client';

import React, { useCallback, useState } from 'react';
import { FileDown } from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import { exportAndroidLogs } from '@/lib/android/androidLogExport';
import { cn } from '@/lib/utils';
import { settingsSecondaryButtonClass } from './androidSettingsChrome';

/** Shared log-export action used by the phone's Run settings page. */
export function AndroidLogExportButton({ className }: { className?: string }) {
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
    <button
      type="button"
      disabled={busy}
      onClick={() => void exportLogs()}
      className={cn(settingsSecondaryButtonClass, className)}
    >
      <FileDown
        aria-hidden
        className={cn('size-4 shrink-0', busy && 'animate-pulse')}
      />
      {busy ? t('androidLogs.exporting') : t('androidLogs.export')}
    </button>
  );
}
