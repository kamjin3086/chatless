import React, { createElement, type PropsWithChildren } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';

const holder = vi.hoisted(() => ({ locale: 'zh' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: Locale }) => unknown) =>
    select(holder),
}));
vi.mock('@/components/ui/dialog', () => {
  const box = ({ children }: PropsWithChildren) => children;
  return {
    Dialog: box,
    DialogContent: box,
    DialogHeader: box,
    DialogTitle: box,
    DialogDescription: box,
  };
});

import { ConversationExportDialog } from '../ConversationExportDialog';

it.each(['zh', 'en'] as const)(
  'offers Markdown, PDF and JSON in the export dialog in %s',
  (locale) => {
    holder.locale = locale;
    const html = renderToStaticMarkup(
      createElement(ConversationExportDialog, {
        open: true,
        onOpenChange: vi.fn(),
        conversationId: 'c1',
        title: 'Chat',
      }),
    );
    for (const key of [
      'conversation.export',
      'conversation.exportMarkdown',
      'conversation.exportPdf',
      'conversation.exportJson',
      'conversation.exportJsonHint',
    ] as const) {
      expect(html).toContain(translate(locale, key));
    }
    expect(html).toContain('.md');
    expect(html).toContain('.pdf');
    expect(html).toContain('.json');
  },
);

it('adds export and larger grouped items to the Android conversation menu', () => {
  const header = readFileSync(resolve(__dirname, '../ChatHeader.tsx'), 'utf8');
  const css = readFileSync(
    resolve(__dirname, '../../../styles/globals.css'),
    'utf8',
  );
  expect(header).toContain('data-conversation-actions');
  expect(header).toContain('setShowExportDialog(true)');
  expect(header).toMatch(
    /useManualCompact\(conversationId,\s*\{\s*provider: currentProviderName,\s*model: currentModelId/,
  );
  expect(header).toContain('min-h-12 gap-3 rounded-xl');
  expect(header).toContain('w-60 max-w-[calc(100vw-1.5rem)]');
  expect(header).toContain('ConversationExportDialog');
  expect(css).toContain('[data-conversation-actions="mobile"]');
});
