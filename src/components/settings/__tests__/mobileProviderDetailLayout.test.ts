import React, {
  createElement,
  type MouseEventHandler,
  type PropsWithChildren,
  type ReactElement,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import type { ProviderWithStatus } from '@/hooks/useProviderManagement';
import type { ModelMetadata } from '@/lib/metadata/types';
import { ProviderConnectionSection } from '../ProviderConnectionSection';
import { ProviderHeader } from '../ProviderHeader';
import { ProviderModelList } from '../ProviderModelList';

/**
 * The phone provider detail (#273 follow-up): one natural vertical scroll from
 * the header through the last model. What is pinned here is the shape of that
 * scroll - the toolbar wraps instead of clipping, the list owns no scroll box
 * of its own, rows are flat rather than cards inside the section card, and a
 * model id or a provider URL wraps in full instead of losing its tail.
 *
 * Server rendering rather than a browser: these are class-shape and copy
 * questions, and the wrapping itself is the stylesheet's job.
 */
const state = vi.hoisted(() => ({ locale: 'en' as Locale }));

vi.stubGlobal('React', React);

vi.mock('@/store/localeStore', () => {
  const getState = () => ({ locale: state.locale });
  const useLocaleStore = (
    selector: (snapshot: ReturnType<typeof getState>) => unknown,
  ) => selector(getState());
  return { useLocaleStore: Object.assign(useLocaleStore, { getState }) };
});
vi.mock('@/store/modelCheckStore', () => ({
  useModelCheckStore: (select: (snapshot: unknown) => unknown) =>
    select({ getResult: () => undefined, setResult: vi.fn() }),
}));
vi.mock('@/lib/storage', () => ({ specializedStorage: {} }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock('next/image', () => ({
  default: (props: { src: string; alt: string }) =>
    createElement('img', { src: props.src, alt: props.alt }),
}));
vi.mock('../useStableProviderIcon', () => ({
  useStableProviderIcon: () => ({ iconSrc: '/provider-icon.svg' }),
}));

// Render the children of Radix portals so SSR can check the actual markup.
vi.mock('@/components/ui/dialog', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Dialog: inline,
    DialogContent: inline,
    DialogHeader: inline,
    DialogTitle: inline,
    DialogDescription: inline,
    DialogTrigger: inline,
    DialogFooter: inline,
  };
});
vi.mock('@/components/ui/select', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Select: inline,
    SelectContent: inline,
    SelectTrigger: inline,
    SelectItem: inline,
    SelectValue: ({ placeholder }: { placeholder?: string }) => placeholder,
  };
});
vi.mock('@/components/ui/dropdown-menu', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    DropdownMenu: inline,
    DropdownMenuContent: inline,
    DropdownMenuItem: inline,
    DropdownMenuLabel: inline,
    DropdownMenuSeparator: () => null,
    DropdownMenuTrigger: inline,
    DropdownMenuSub: inline,
    DropdownMenuSubContent: inline,
    DropdownMenuSubTrigger: inline,
  };
});
vi.mock('@/components/ui/alert-dialog', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    AlertDialog: inline,
    AlertDialogAction: inline,
    AlertDialogCancel: inline,
    AlertDialogContent: inline,
    AlertDialogDescription: inline,
    AlertDialogFooter: inline,
    AlertDialogHeader: inline,
    AlertDialogTitle: inline,
    AlertDialogTrigger: inline,
  };
});
vi.mock('@/components/ui/tooltip', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Tooltip: inline,
    TooltipContent: inline,
    TooltipProvider: inline,
    TooltipTrigger: ({ children }: { children: ReactElement }) => children,
  };
});
vi.mock('@/components/ui/checkbox', () => ({
  Checkbox: ({ id }: { id?: string }) =>
    createElement('input', { id, type: 'checkbox' }),
}));

const provider: ProviderWithStatus = {
  name: 'ProviderFixture',
  displayName: 'Provider Fixture',
  api_base_url: 'https://example.invalid/v1/chat/completions',
  requiresApiKey: false,
  displayStatus: 'CONNECTED',
  models: [],
};
/** An unbroken id: the row must wrap it in full, never ellipsise its tail. */
const model: ModelMetadata = {
  name: 'Qwen4-35B-A3B',
  aliases: ['Qwen4-35B-A3B'],
};
const noop = () => {};

const renderList = (compact: boolean) =>
  renderToStaticMarkup(
    createElement(ProviderModelList, {
      provider,
      compact,
      modelsForDisplay: [model],
      modelSearch: '',
      setModelSearch: noop,
      showApiKeyFields: true,
      localModelApiKeys: {},
      setLocalModelApiKeys: noop,
      onModelApiKeyChange: noop,
      onModelApiKeyBlur: noop,
      onOpenParameters: noop,
    }),
  );

const renderHeader = (compact: boolean) =>
  renderToStaticMarkup(
    createElement(ProviderHeader, {
      provider: {
        ...provider,
        displayName: 'A Provider Name Far Too Long For One Line',
      },
      isConnecting: false,
      isGloballyInitializing: false,
      resolvedIconSrc: '/provider-icon.svg',
      onRefresh: noop,
      compact,
    }),
  );

const renderConnection = (compact: boolean) =>
  renderToStaticMarkup(
    createElement(ProviderConnectionSection, {
      provider,
      localUrl: provider.api_base_url,
      setLocalUrl: noop,
      onUrlChange: noop,
      showApiKeyFields: true,
      localDefaultApiKey: '',
      setLocalDefaultApiKey: noop,
      onDefaultApiKeyChange: noop,
      onDefaultApiKeyBlur: noop,
      compact,
    }),
  );

beforeEach(() => {
  state.locale = 'en';
  vi.resetAllMocks();
});

describe('phone provider detail layout', () => {
  it('keeps the model name in full and wraps unbroken ids in the compact row', () => {
    const html = renderList(true);
    expect(html).toContain('Qwen4-35B-A3B');
    // The name button wraps over any number of lines; no clamp cuts the tail.
    expect(html).toMatch(
      /class="[^"]*whitespace-normal break-words[^"]*" title="Qwen4-35B-A3B"/,
    );
    expect(html).not.toContain('line-clamp-2');
  });

  it('lays the compact row out flat: wrapped name beside actions, no card inside the card', () => {
    const html = renderList(true);
    expect(html).toContain('flex-1 flex-wrap');
    // Flat row - the section card is the only decorated surface here. Scope
    // the check to the row itself: the add-model dialog's inputs own borders.
    const row = html.match(/class="[^"]*group\/item[^"]*"/)?.[0] ?? '';
    expect(row).toContain('min-h-14');
    expect(row).not.toContain('border-slate');
    expect(row).not.toContain('bg-white');
    expect(row).not.toContain('shadow-[');
  });

  it('keeps the desktop row truncating the name as before', () => {
    const html = renderList(false);
    expect(html).toMatch(
      /class="[^"]*\btruncate\b[^"]*" title="Qwen4-35B-A3B"/,
    );
  });

  it('wraps the compact toolbar instead of clipping it, and owns no scroll box', () => {
    const html = renderList(true);
    // Title, pagination and page info share a wrapping row; search and filters
    // follow as full-width rows below.
    expect(html).toContain('flex-wrap');
    expect(html).not.toContain('flex-nowrap');
    // One natural scroll: the list contributes no scroll area of its own.
    expect(html).not.toContain('overflow-y-auto');
    expect(html).toContain('overflow-visible');
    // No disabled pagination row for a single page.
    expect(html).not.toContain(translate('en', 'provider.models.previousPage'));
  });

  it('wraps the provider name in the compact header and drops its card dressing', () => {
    const html = renderHeader(true);
    expect(html).toContain('break-words');
    expect(html).not.toMatch(/class="[^"]*\btruncate\b/);
    expect(html).not.toContain('shadow-[');
    expect(html).not.toContain('bg-white');
  });

  it('wraps the visible endpoint URL in the compact connection section', () => {
    const html = renderConnection(true);
    expect(html).toMatch(/class="[^"]*whitespace-normal break-words[^"]*"/);
    expect(html).not.toContain('leading-[2.75rem]');
    // The field grows with the wrapped URL instead of clipping at a fixed row.
    expect(html).toContain('min-h-12');
  });

  it('keeps the desktop connection field a single truncating line', () => {
    const html = renderConnection(false);
    expect(html).toMatch(/class="[^"]*\btruncate\b[^"]*"/);
  });
});
