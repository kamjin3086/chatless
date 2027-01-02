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

  it('shows one localized short status on the collapsed row, never the raw diagnostic', () => {
    locale = 'en';
    const diagnostic =
      'request failed: GET https://api.example.com/v1/thing timed out after 30s';
    const html = render({ status: 'error', errorMessage: diagnostic });
    expect(html).toContain('data-tool-preview');
    // Collapsed row: single short localized status, no raw URL/stack, no red.
    expect(html).toMatch(/data-tool-error[^>]*>Failed<\/span>/);
    const collapsedRow = html.slice(
      0,
      html.indexOf('overflow-hidden transition-all'),
    );
    expect(collapsedRow).toContain('data-tool-error');
    expect(collapsedRow).not.toContain('https://api.example.com');
    expect(collapsedRow).not.toContain('request failed');
    expect(collapsedRow).toMatch(
      /shrink-0 text-slate-400 dark:text-slate-500[^>]*role="img"/,
    );
    locale = 'zh';
    expect(render({ status: 'error', errorMessage: diagnostic })).toMatch(
      /data-tool-error[^>]*>执行失败<\/span>/,
    );
  });

  it('keeps the full error inspectable in the expandable detail section, wrapped', () => {
    locale = 'en';
    const diagnostic =
      'fetch failed for https://api.example.com\nCaused by: ECONNREFUSED';
    const html = render({ status: 'error', errorMessage: diagnostic });
    // The detail region ships with the card (hidden until expanded) and must
    // carry the full, untruncated diagnostic with wrapping styles.
    expect(html).toContain(diagnostic);
    expect(html).toContain('whitespace-pre-wrap');
  });

  it('makes the collapsed row a keyboard-reachable expand button without nesting roles', () => {
    locale = 'en';
    const html = render({
      status: 'error',
      errorMessage: 'boom',
      args: { command: 'ls' },
    });
    expect(html).toContain('role="button"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-expanded="false"');
    // A pending-approval row carries real buttons; it must not claim role=button.
    const auth = render({ status: 'pending_auth' });
    expect(auth).not.toContain('role="button"');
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

describe('ToolCallCard not-executed', () => {
  const raw = '[[calling knowledge__search with query: 卡布奇诺]]';
  const legacy =
    '未执行：模型把工具调用写成了文字，应用没有执行。\n\n' +
    raw +
    '\n\n开启该服务的「原生API」，或换一个支持工具调用的模型。';

  it.each(['zh', 'en'] as const)(
    'shows only the localized non-execution summary on the collapsed %s row',
    (loc) => {
      locale = loc;
      const html = render({
        server: 'knowledge',
        tool: 'search',
        status: 'error',
        errorMessage: legacy,
      });
      const collapsedRow = html.slice(
        0,
        html.indexOf('overflow-hidden transition-all'),
      );
      expect(collapsedRow).toContain('data-tool-error');
      expect(collapsedRow).not.toContain(raw);
      expect(collapsedRow).not.toContain('原生API');
      expect(collapsedRow).not.toContain('模型把工具调用写成了文字');
    },
  );

  it('collapses the raw text behind protocol details and drops the legacy remedy', () => {
    locale = 'en';
    const html = render({
      server: 'knowledge',
      tool: 'search',
      status: 'error',
      errorMessage: legacy,
    });
    expect(html).toContain('<details');
    expect(html).toContain('View protocol details');
    expect(html).toContain(raw);
    expect(html).not.toContain('原生API');
    expect(html).not.toContain('换一个支持工具调用的模型');
  });
});
