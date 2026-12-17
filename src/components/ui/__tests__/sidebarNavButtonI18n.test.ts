/**
 * The sidebar nav button's dev badge must switch language with the locale, while
 * the caller-supplied label (already translated by the sidebar) stays verbatim and
 * keeps its accessible name.
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { SidebarNavButton } from '../SidebarNavButton';

const localeState = vi.hoisted(() => ({ locale: 'zh' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (store: { locale: Locale }) => unknown) =>
    select(localeState),
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/chat' }));
// The tooltip content lives in a portal; render it inline so the markup is testable.
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => children,
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: ({ children }: { children: React.ReactNode }) => children,
}));

vi.stubGlobal('React', React);

const NavIcon = (props: React.SVGProps<SVGSVGElement>) =>
  createElement('svg', props);

it.each([
  { locale: 'en' as Locale, badge: '(dev)', absent: '(开发)' },
  { locale: 'zh' as Locale, badge: '(开发)', absent: '(dev)' },
])('renders the dev badge in $locale', ({ locale, badge, absent }) => {
  localeState.locale = locale;
  const html = renderToStaticMarkup(
    createElement(SidebarNavButton, {
      href: '/dev-tools',
      label: '聊天',
      icon: NavIcon,
      dev: true,
    }),
  );
  expect(html).toContain(badge);
  expect(html).not.toContain(absent);
  // The caller-supplied label is preserved, including as the accessible name.
  expect(html).toContain('聊天');
  expect(html).toContain('aria-label="聊天"');
});

it('omits the dev badge for non-dev entries in both locales', () => {
  for (const locale of ['en', 'zh'] as Locale[]) {
    localeState.locale = locale;
    const html = renderToStaticMarkup(
      createElement(SidebarNavButton, {
        href: '/chat',
        label: '聊天',
        icon: NavIcon,
      }),
    );
    expect(html).not.toContain('(开发)');
    expect(html).not.toContain('(dev)');
  }
});
