'use client';

import React, { useState } from 'react';
import { Braces, Download, FileDown, FileText, Loader2 } from 'lucide-react';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n/types';
import { cn } from '@/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  MobileExportError,
  exportMobileConversation,
  type MobileExportFormat,
  type PdfLabels,
} from '@/lib/chat/actions/mobileConversationExport';

const FORMAT_OPTIONS: ReadonlyArray<{
  format: MobileExportFormat;
  icon: typeof FileText;
  title: TranslationKey;
  hint: TranslationKey;
  badge?: string;
}> = [
  {
    format: 'markdown',
    icon: FileText,
    title: 'conversation.exportMarkdown',
    hint: 'conversation.exportMarkdownHint',
    badge: '.md',
  },
  {
    format: 'pdf',
    icon: FileDown,
    title: 'conversation.exportPdf',
    hint: 'conversation.exportPdfHint',
    badge: '.pdf',
  },
  {
    format: 'json',
    icon: Braces,
    title: 'conversation.exportJson',
    hint: 'conversation.exportJsonHint',
    badge: '.json',
  },
];

export function ConversationExportDialog({
  open,
  onOpenChange,
  conversationId,
  title,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  title: string;
}) {
  const t = useTranslation();
  const [busyFormat, setBusyFormat] = useState<MobileExportFormat | null>(null);

  const labels: PdfLabels = {
    untitled: t('history.untitled'),
    user: t('history.export.roleUser'),
    assistant: t('history.export.roleAssistant'),
    thinking: t('conversation.exportThinking'),
    tool: t('conversation.exportTool'),
    arguments: t('conversation.exportArguments'),
    result: t('conversation.exportResult'),
    error: t('conversation.exportError'),
    image: t('conversation.exportImage'),
  };

  const exportAs = async (format: MobileExportFormat) => {
    if (busyFormat) return;
    setBusyFormat(format);
    try {
      const outcome = await exportMobileConversation({
        conversationId,
        title,
        format,
        labels,
      });
      if (outcome === 'shared' || outcome === 'saved') {
        toast.success(t('conversation.exportSucceeded'));
        onOpenChange(false);
      } else if (outcome === 'failed') {
        toast.error(t('conversation.exportFailed'));
      }
    } catch (error) {
      toast.error(
        t(
          error instanceof MobileExportError && error.code === 'too_large'
            ? 'conversation.exportTooLarge'
            : 'conversation.exportFailed',
        ),
      );
    } finally {
      setBusyFormat(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busyFormat) onOpenChange(next);
      }}
    >
      <DialogContent
        closeLabel={t('common.close')}
        data-conversation-export-dialog
        className="w-[calc(100vw-1.5rem)] max-w-md gap-0 rounded-2xl border-slate-200/80 bg-white p-0 shadow-2xl dark:border-white/10 dark:bg-slate-900"
      >
        <div className="px-5 pb-3 pt-5 pr-12">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              {t('conversation.export')}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 dark:text-slate-400">
              {t('conversation.exportDescription')}
            </DialogDescription>
          </DialogHeader>
        </div>
        <div className="flex flex-col gap-1.5 px-3 pb-4">
          {FORMAT_OPTIONS.map(
            ({ format, icon: Icon, title: titleKey, hint, badge }) => (
              <button
                key={format}
                type="button"
                disabled={Boolean(busyFormat)}
                onClick={() => void exportAs(format)}
                className={cn(
                  'flex min-h-16 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                  'text-slate-800 active:bg-slate-100 disabled:opacity-60 dark:text-slate-100 dark:active:bg-white/10',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
                )}
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300">
                  {busyFormat === format ? (
                    <Loader2 aria-hidden className="size-5 animate-spin" />
                  ) : (
                    <Icon aria-hidden className="size-5" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <span>{t(titleKey)}</span>
                    {badge && (
                      <span className="text-[11px] font-normal text-slate-400 dark:text-slate-500">
                        {badge}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                    {busyFormat === format
                      ? t('conversation.exporting')
                      : t(hint)}
                  </span>
                </span>
                <Download
                  aria-hidden
                  className="size-4 shrink-0 text-slate-400"
                />
              </button>
            ),
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
