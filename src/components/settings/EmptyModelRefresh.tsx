import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import { formatModelFetchNotice } from './modelEnablementPanelPresentation';

/** Explicit recovery for mobile providers created before first-enable discovery. */
export function EmptyModelRefresh({
  provider,
  onChoose,
}: {
  provider: string;
  onChoose?: () => void;
}) {
  const t = useTranslation();
  const [busy, setBusy] = useState(false);
  async function refresh() {
    if (busy) return;
    setBusy(true);
    try {
      const { providerModelService } = await import(
        '@/lib/provider/services/ProviderModelService'
      );
      const result = await providerModelService.fetchIfNeeded(provider, {
        force: true,
      });
      const notice = formatModelFetchNotice(t, result);
      if (result.status === 'failed') toast.error(notice);
      else if (notice) toast.info(notice);
      if (result.status === 'applied' || result.status === 'needs-confirmation')
        onChoose?.();
    } catch {
      toast.error(t('modelEnablement.refresh.failed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={refresh}
      className="inline-flex h-11 items-center gap-1.5 rounded-lg px-3 text-[13px] text-blue-600 disabled:opacity-60 dark:text-blue-400"
    >
      <RefreshCw
        aria-hidden
        className={busy ? 'size-4 animate-spin' : 'size-4'}
      />
      {t('modelEnablement.panel.refresh')}
    </button>
  );
}
