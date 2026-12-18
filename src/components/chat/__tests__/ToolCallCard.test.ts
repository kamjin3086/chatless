import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { ToolCallCard } from '../ToolCallCard';

let locale: Locale = 'zh';
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: Locale }) => Locale) =>
    select({ locale }),
}));
vi.mock('@/store/chatStore', () => ({ useChatStore: {} }));

afterEach(() => {
  locale = 'zh';
});

function render(props: Partial<ComponentProps<typeof ToolCallCard>>) {
  return renderToStaticMarkup(
    createElement(ToolCallCard, {
      server: 'shell_executor',
      tool: 'execute',
      status: 'success',
      ...props,
    }),
  );
}

describe('ToolCallCard localization', () => {
  it('renders titles, status, timing, and detail headings in the interface locale', () => {
    const props = {
      args: { command: 'ls ~/资料' },
      resultPreview: '{"content":[{"type":"text","text":"报告.md"}]}',
      duration: 1.42,
    };
    const zh = render(props);
    expect(zh).toContain('>运行</span>');
    expect(zh).toContain('aria-label="执行成功"');
    expect(zh).toContain('title="用时 1.4 秒"');
    expect(zh).toContain('>参数</div>');
    expect(zh).toContain('>结果</div>');

    locale = 'en';
    const en = render(props);
    expect(en).toContain('>Run</span>');
    expect(en).toContain('aria-label="Succeeded"');
    expect(en).toContain('title="Elapsed: 1.4s"');
    expect(en).toContain('>Arguments</div>');
    expect(en).toContain('>Result</div>');
    for (const html of [zh, en]) {
      expect(html).toContain('&quot;command&quot;: &quot;ls ~/资料&quot;');
      expect(html).toContain('>报告.md</pre>');
    }
  });

  it.each([
    ['running', 'Running'],
    ['pending_auth', 'Awaiting approval'],
    ['stopped', 'Stopped'],
    ['error', 'Failed'],
  ] as const)(
    'labels the %s icon without adding elapsed time',
    (status, label) => {
      locale = 'en';
      const html = render({ status });
      expect(html).toContain(`title="${label}" aria-label="${label}"`);
      expect(html).not.toContain('Elapsed:');
    },
  );

  it('localizes the execution warning and hint label without replacing the raw diagnostic or schema hint', () => {
    locale = 'en';
    const html = render({
      status: 'error',
      errorMessage: 'EXECUTION_UNKNOWN: 服务未响应 $&',
      schemaHint: '{"path":"路径"}',
    });
    expect(html).toContain('The app will not retry automatically.');
    expect(html).toContain('>Error</div>');
    expect(html).toContain('EXECUTION_UNKNOWN: 服务未响应 $&amp;</div>');
    expect(html).toContain('>Hint: </span>{&quot;path&quot;:&quot;路径&quot;}');
  });

  it('translates the card-generated rejection and default error', () => {
    locale = 'en';
    expect(render({ status: 'error', errorMessage: '用户拒绝' })).toContain(
      'User rejected the call',
    );
    expect(render({ status: 'error' })).toContain('Unknown error');
    expect(
      render({ status: 'error', errorMessage: '工具返回：用户拒绝' }),
    ).toContain('工具返回：用户拒绝');
  });

  // The app writes these two denial strings itself when the user rejects a call
  // (ToolExecutionPipeline serverGate / filesystem gate). The card localizes the
  // display only; the stored message and the model-facing payload never change.
  it('localizes the app-generated tool-call denial without touching the stored text', () => {
    const denial = '用户拒绝授权此工具调用';
    locale = 'zh';
    expect(render({ status: 'error', errorMessage: denial })).toContain(
      '>用户拒绝授权此工具调用</div>',
    );
    locale = 'en';
    const en = render({ status: 'error', errorMessage: denial });
    expect(en).toContain('User denied authorization for this tool call');
    expect(en).not.toContain(denial);
  });

  it('localizes the filesystem denial and keeps the operation and path verbatim', () => {
    const fsDenial =
      '用户拒绝授权此文件系统操作（read）：/资料/报告 草稿\nv2.md';
    locale = 'zh';
    expect(
      render({ server: 'filesystem', status: 'error', errorMessage: fsDenial }),
    ).toContain(fsDenial);
    locale = 'en';
    const en = render({
      server: 'filesystem',
      status: 'error',
      errorMessage: fsDenial,
    });
    expect(en).toContain(
      'User denied authorization for this filesystem operation (read): /资料/报告 草稿\nv2.md',
    );
    expect(en).not.toContain('用户拒绝授权此文件系统操作');
  });

  it('leaves raw diagnostics that merely contain the denial wording untranslated', () => {
    locale = 'en';
    // Similar substring, extra text: not the exact app-generated string.
    expect(
      render({
        status: 'error',
        errorMessage: '工具返回：用户拒绝授权此工具调用',
      }),
    ).toContain('工具返回：用户拒绝授权此工具调用');
    expect(
      render({
        status: 'error',
        errorMessage: '用户拒绝授权此工具调用（重试）',
      }),
    ).toContain('用户拒绝授权此工具调用（重试）');
    // Filesystem denial on a non-filesystem server stays raw.
    expect(
      render({
        server: 'shell_executor',
        status: 'error',
        errorMessage: '用户拒绝授权此文件系统操作（read）：/x',
      }),
    ).toContain('用户拒绝授权此文件系统操作（read）：/x');
    // An operation outside read/write/create/delete stays raw.
    expect(
      render({
        server: 'fs',
        status: 'error',
        errorMessage: '用户拒绝授权此文件系统操作（exec）：/x',
      }),
    ).toContain('用户拒绝授权此文件系统操作（exec）：/x');
  });

  it("keeps $& and $' in the denial path as literal text", () => {
    const fsDenial = `用户拒绝授权此文件系统操作（write）：/tmp/$&$'x.md`;
    locale = 'zh';
    expect(
      render({ server: 'filesystem', status: 'error', errorMessage: fsDenial }),
    ).toContain(`/tmp/$&amp;$&#x27;x.md`);
    locale = 'en';
    const en = render({
      server: 'fs',
      status: 'error',
      errorMessage: fsDenial,
    });
    expect(en).toContain('/tmp/$&amp;$&#x27;x.md');
    expect(en).not.toContain('{path}');
  });
});
