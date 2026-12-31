import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ToasterProps } from 'sonner';
import { expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { toast, Toaster } from '../sonner';

const state = vi.hoisted(() => ({ locale: 'zh' as Locale }));
const renderSonner = vi.fn<(props: ToasterProps) => void>();
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (value: typeof state) => Locale) => select(state),
}));
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});
vi.mock('sonner', async (importOriginal) => {
  const sonner = await importOriginal<typeof import('sonner')>();
  return {
    ...sonner,
    Toaster: (props: ToasterProps) => {
      renderSonner(props);
      return createElement(sonner.Toaster, props);
    },
  };
});

it('enables four-direction swipe-to-dismiss and does not render the corner close button', () => {
  renderToStaticMarkup(createElement(Toaster));

  const props = renderSonner.mock.calls.at(-1)?.[0];
  if (!props) throw new Error('Toaster was not rendered');

  // Android 上左/右滑关闭是主诉修复；纵向手势保留以不回归现有交互。
  expect(props.swipeDirections).toEqual(['top', 'bottom', 'left', 'right']);
  // 内置 closeButton 偏移贴在左上角边框外，视觉突兀，已移除；
  // 长错误详情仍有自己的“关闭”按钮，其余可用滑动/外部点击/ESC 关闭。
  expect(props.closeButton).toBeFalsy();
});

it('follows the app html.dark class instead of an unmounted next-themes provider', () => {
  const source = readFileSync(path.resolve(__dirname, '../sonner.tsx'), 'utf8');
  // 应用没有挂载 NextThemesProvider，useTheme() 永远拿不到主题，
  // 会让 Sonner 退回按系统配色渲染，导致提示框文字与实色背景对比错误。
  expect(source).not.toMatch(/import[^\n]*next-themes/);
  expect(source).toContain("classList.contains('dark')");
  expect(source).toContain('MutationObserver');
});

it.each([
  [
    'en',
    'Notifications',
    'Show details',
    'Copy error details',
    'Copy',
    'Copied',
    'Close',
  ],
  ['zh', '通知', '展开详情', '复制错误信息', '复制', '已复制', '关闭'],
] as const)(
  'localizes Sonner error controls and announcements in %s without changing the error history',
  (locale, notifications, show, copyError, copy, copied, close) => {
    state.locale = locale;
    const toaster = renderToStaticMarkup(createElement(Toaster));
    expect(toaster).toContain(`aria-label="${notifications} alt+T"`);

    const message = '请求失败 (E_CONNECTION)';
    const diagnostic = 'raw  error <from provider>\n连接中断 E_CONNECTION';
    const action = { label: 'Provider action', onClick: vi.fn() };
    const id = toast.error(message, { description: diagnostic, action });
    const entry = toast.raw.getHistory().at(-1);
    if (!entry || !('description' in entry))
      throw new Error('Missing error toast');
    expect(entry).toMatchObject({ id, type: 'error', title: message, action });
    const { description } = entry;
    const render = () =>
      renderToStaticMarkup(
        typeof description === 'function' ? description() : description,
      );
    const collapsed = render();
    expect(collapsed).toContain(`>${show}</button>`);
    expect(collapsed).toContain(
      'raw error &lt;from provider&gt; 连接中断 E_CONNECTION',
    );

    vi.mocked(useState).mockReturnValueOnce([true, vi.fn()]);
    const expanded = render();
    expect(expanded).toContain(
      `title="${copyError}" aria-label="${copyError}"`,
    );
    expect(expanded).toContain(`>${copy}</span>`);
    expect(expanded).toContain(`title="${close}" aria-label="${close}"`);
    expect(expanded).toContain(`>${close}</span>`);
    expect(expanded).toContain(
      'raw  error &lt;from provider&gt;\n连接中断 E_CONNECTION',
    );

    vi.mocked(useState)
      .mockReturnValueOnce([true, vi.fn()])
      .mockReturnValueOnce([true, vi.fn()]);
    const copiedState = render();
    expect(copiedState).toContain(`title="${copied}" aria-label="${copied}"`);
    expect(copiedState).toContain(`>${copied}</span>`);
    expect(toast.raw.getHistory().at(-1)).toBe(entry);
  },
);
