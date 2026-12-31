'use client';

import React, { useCallback, useState } from 'react';
import { FileDown, Share2 } from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import {
  exportAndroidLogs,
  shareAndroidLogs,
} from '@/lib/android/androidLogExport';
import { cn } from '@/lib/utils';
import { settingsSecondaryButtonClass } from './androidSettingsChrome';

/** Inline action: the shared secondary button is full-width, which squeezes a row's filename to one character. */
const inlineSecondaryButtonClass =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3 text-xs font-medium text-slate-700 transition-colors active:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.045] dark:text-slate-200 dark:active:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400';

/** Shared log-export action used by the phone's Run settings page. */
export function AndroidLogExportButton({ className }: { className?: string }) {
  const t = useTranslation();
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [exportedName, setExportedName] = useState<string | null>(null);

  const exportLogs = useCallback(async () => {
    setBusy(true);
    try {
      const outcome = await exportAndroidLogs();
      switch (outcome.kind) {
        case 'shared':
          toast.success(t('androidLogs.shared'));
          break;
        case 'saved':
          setExportedName(outcome.name);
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

  const shareLogs = useCallback(async () => {
    setSharing(true);
    try {
      const outcome = await shareAndroidLogs(exportedName ?? undefined);
      if (outcome === 'shared') toast.success(t('androidLogs.shared'));
      else if (outcome === 'empty') toast.info(t('androidLogs.empty'));
      else if (outcome === 'failed') toast.error(t('androidLogs.shareFailed'));
    } finally {
      setSharing(false);
    }
  }, [exportedName, t]);

  return (
    <div className="flex min-w-0 flex-col gap-2">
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
      {exportedName && (
        <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-emerald-300/60 bg-emerald-50/60 px-2.5 py-2 dark:border-emerald-700/50 dark:bg-emerald-950/20">
          <span
            className="min-w-0 flex-1 break-all text-xs text-emerald-800 dark:text-emerald-200"
            title={exportedName}
          >
            {exportedName}
          </span>
          <button
            type="button"
            disabled={sharing}
            onClick={() => void shareLogs()}
            className={inlineSecondaryButtonClass}
          >
            <Share2 aria-hidden className="size-4 shrink-0" />
            {sharing ? t('androidLogs.sharing') : t('androidLogs.share')}
          </button>
        </div>
      )}
    </div>
  );
}
