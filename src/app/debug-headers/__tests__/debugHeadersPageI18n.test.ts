/**
 * The debug-headers page is shipped, so every piece of visible copy has to switch
 * language with the locale. This covers the copy rendered on mount - the title, the
 * URL placeholder, both test buttons and the usage instructions; the conditional
 * result heading and error labels localize the same way but only render during or
 * after a request. The request modules are mocked so the test never reaches the
 * network, and the page must not issue a request on render.
 */
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import DebugHeadersPage from '../page';

const localeState = vi.hoisted(() => ({ locale: 'zh' as Locale }));
const requestMocks = vi.hoisted(() => ({
  debugFetch: vi.fn(async () => {
    throw new Error('network offline');
  }),
  tauriFetch: vi.fn(async () => {
    throw new Error('tauri offline');
  }),
}));

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (store: { locale: Locale }) => unknown) =>
    select(localeState),
}));
vi.mock('@/lib/utils/debug-headers', () => ({
  debugFetch: requestMocks.debugFetch,
  extractHeadersFromResponse: vi.fn(() => ({
    responseHeaders: {},
    environment: 'development',
    timestamp: '2026-01-01T00:00:00.000Z',
  })),
}));
vi.mock('@/lib/request', () => ({
  tauriFetch: requestMocks.tauriFetch,
}));

vi.stubGlobal('React', React);

function renderPage() {
  return renderToStaticMarkup(createElement(DebugHeadersPage));
}

describe('debug-headers page localization', () => {
  it('renders every visible label in Chinese', () => {
    localeState.locale = 'zh';
    const html = renderPage();
    expect(html).toContain('HTTP 头部调试工具');
    expect(html).toContain('输入要测试的URL');
    expect(html).toContain('测试原生Fetch');
    expect(html).toContain('测试TauriFetch');
    expect(html).toContain('使用说明');
    expect(html).toContain('1. 输入要测试的URL（默认是Ollama的tags接口）');
    expect(html).toContain(
      '2. 点击&quot;测试原生Fetch&quot;使用浏览器原生fetch',
    );
    expect(html).toContain(
      '3. 点击&quot;测试TauriFetch&quot;使用Tauri的HTTP插件',
    );
    expect(html).toContain('4. 查看控制台输出的详细头部信息');
    expect(html).toContain('5. 对比开发环境和生产环境的差异');
    expect(html).not.toContain('HTTP Header Debug');
    expect(html).not.toContain('Enter the URL to test');
    expect(html).not.toContain('Instructions');
  });

  it('renders every visible label in English', () => {
    localeState.locale = 'en';
    const html = renderPage();
    expect(html).toContain('HTTP Header Debug Tool');
    expect(html).toContain('Enter the URL to test');
    expect(html).toContain('Test Native Fetch');
    expect(html).toContain('Test TauriFetch');
    expect(html).toContain('Instructions');
    expect(html).toContain(
      '1. Enter the URL to test (defaults to the Ollama tags endpoint)',
    );
    expect(html).toContain(
      '2. Click &quot;Test Native Fetch&quot; to use the native browser fetch',
    );
    expect(html).toContain(
      '3. Click &quot;Test TauriFetch&quot; to use the Tauri HTTP plugin',
    );
    expect(html).toContain(
      '4. Check the console output for detailed header information',
    );
    expect(html).toContain(
      '5. Compare the differences between the development and production environments',
    );
    expect(html).not.toContain('HTTP 头部调试工具');
    expect(html).not.toContain('输入要测试的URL');
    expect(html).not.toContain('测试原生Fetch');
    expect(html).not.toContain('测试TauriFetch');
    expect(html).not.toContain('使用说明');
  });

  it('does not issue a request on render', () => {
    requestMocks.debugFetch.mockClear();
    requestMocks.tauriFetch.mockClear();
    renderPage();
    expect(requestMocks.debugFetch).not.toHaveBeenCalled();
    expect(requestMocks.tauriFetch).not.toHaveBeenCalled();
  });
});
