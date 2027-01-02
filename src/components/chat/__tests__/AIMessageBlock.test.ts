import React, { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { AIMessageBlock } from '../AIMessageBlock';

const view = vi.hoisted(() => ({ locale: 'zh' as Locale }));

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: Locale }) => unknown) =>
    select(view),
}));
vi.mock('@/lib/utils/fileOpener', () => ({
  FileOpener: { openDirectory: vi.fn() },
}));
vi.mock('@/lib/filesystemAllowlist/displayPathAliases', () => ({
  resolveAliasPath: ({ path }: { path: string }) => path,
}));
vi.mock('@/components/chat/MessageTextContent', () => ({
  MessageTextContent: ({ text }: { text: string }) =>
    createElement('span', null, text),
}));
// Render the text/card inputs so tests can assert what the block actually shows;
// a null mock would hide the exact text-loss regression these tests guard.
// formatDuration stays real: the fold row's duration line goes through it.
vi.mock('@/components/chat/ThinkingBar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/chat/ThinkingBar')>()),
  ThinkingBar: ({ durationSeconds }: { durationSeconds: number }) =>
    createElement('div', { 'data-thinking-bar': String(durationSeconds) }),
}));
vi.mock('@/components/chat/ToolCallGroup', () => ({
  ToolCallGroup: ({ cards }: { cards: Array<{ id: string }> }) =>
    createElement(
      'div',
      { 'data-tool-group': cards.length },
      cards.map((card) => card.id).join(','),
    ),
}));
vi.mock('@/components/ui/FoldingLoader', () => ({ default: () => null }));
vi.mock('@/components/chat/FileHistoryPopover', () => ({
  FileHistoryPopover: () => null,
}));
vi.mock('yet-another-react-lightbox', () => ({ default: () => null }));
vi.mock('yet-another-react-lightbox/plugins/zoom', () => ({
  default: () => null,
}));
vi.mock('yet-another-react-lightbox/plugins/fullscreen', () => ({
  default: () => null,
}));
vi.mock('yet-another-react-lightbox/styles.css', () => ({}));

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());

type BlockProps = ComponentProps<typeof AIMessageBlock>;

function renderBlock(locale: Locale, props: Partial<BlockProps> = {}): string {
  view.locale = locale;
  return renderToStaticMarkup(
    createElement(AIMessageBlock, {
      content: '',
      isStreaming: false,
      ...props,
    }),
  );
}

describe('AIMessageBlock chatMessage localization', () => {
  it.each([
    ['zh', '生成的图片', '查看', '下载', '复制到剪贴板'],
    ['en', 'Generated image', 'View', 'Download', 'Copy to clipboard'],
  ] as const)(
    'localizes inline image alt and action labels in %s',
    (locale, alt, viewLabel, downloadLabel, copyLabel) => {
      const html = renderBlock(locale, {
        segments: [{ kind: 'image', mimeType: 'image/png', data: 'abc' }],
      });
      expect(html).toContain(`alt="${alt}"`);
      expect(html).toContain(`title="${viewLabel}" aria-label="${viewLabel}"`);
      expect(html).toContain(
        `title="${downloadLabel}" aria-label="${downloadLabel}"`,
      );
      expect(html).toContain(`title="${copyLabel}" aria-label="${copyLabel}"`);
    },
  );

  it.each([
    ['zh', '正在识别工具调用指令…'],
    ['en', 'Detecting tool call instructions…'],
  ] as const)(
    'localizes the tool-call detecting status in %s',
    (locale, detectingLabel) => {
      const html = renderBlock(locale, {
        isStreaming: true,
        content: '<tool_call>{"type":"tool_call"}</tool_call>',
        segments: [{ kind: 'text', text: 'placeholder' }],
      });
      expect(html).toContain(detectingLabel);
    },
  );
});

describe('AIMessageBlock keeps visible text after tool cards', () => {
  const card = (id: string) =>
    ({
      kind: 'toolCard',
      id,
      server: 'android_document',
      tool: 'search',
      args: { query: 'answer' },
      status: 'success',
      messageId: 'msg-1',
    }) as const;

  it('renders a short final answer that follows a single tool card', () => {
    const answer = '根据文档，答案是42。';
    const html = renderBlock('zh', {
      segments: [
        { kind: 'think', text: '先搜索文档。' },
        { kind: 'text', text: '' },
        card('card-1'),
        { kind: 'text', text: answer },
      ],
    });
    expect(html).toContain(answer);
  });

  it('keeps whitespace-only text from splitting the card group and still renders the short answer', () => {
    const answer = '短答案：42。';
    // A completed message folds the turn process by default; the grouping under
    // test is observable while the turn is still streaming.
    const html = renderBlock('zh', {
      isStreaming: true,
      segments: [
        { kind: 'text', text: '' },
        card('card-1'),
        { kind: 'text', text: '  \n ' },
        card('card-2'),
        { kind: 'text', text: answer },
      ],
    });
    expect(html).toContain('data-tool-group="2"');
    expect(html).toContain('card-1,card-2');
    expect(html).toContain(answer);
  });

  it('folds the turn process behind a summary row once the reply completes', () => {
    const html = renderBlock('zh', {
      segments: [
        card('card-1'),
        card('card-2'),
        { kind: 'text', text: '答案是42。' },
      ],
    });
    expect(html).toContain('2 次工具调用');
    expect(html).not.toContain('data-tool-group=');
    expect(html).toContain('答案是42。');
  });

  it('keeps failed tools visible in the folded summary without hiding the answer', () => {
    const html = renderBlock('zh', {
      segments: [
        { kind: 'think', text: 'checking' },
        { ...card('search'), status: 'error', errorMessage: 'failed' },
        card('fetch'),
        { kind: 'text', text: '最终答案' },
      ],
    });
    expect(html).toContain('data-turn-process');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('最终答案');
    expect(html).not.toContain('data-tool-group=');
  });

  it('shows the failure count with a middle-dot delimiter in muted gray, not red', () => {
    const zh = renderBlock('zh', {
      segments: [
        { ...card('card-1'), status: 'error', errorMessage: 'failed' },
        card('card-2'),
        { kind: 'text', text: '答案' },
      ],
    });
    expect(zh).toMatch(/text-slate-400[^>]*>· 1 次失败</);
    expect(zh).not.toContain('text-red');
    const en = renderBlock('en', {
      segments: [
        { ...card('card-1'), status: 'error', errorMessage: 'failed' },
        card('card-2'),
        { kind: 'text', text: '答案' },
      ],
    });
    expect(en).toMatch(/text-slate-400[^>]*>· 1 failed</);
  });

  it('keeps the turn process open while the reply is still streaming', () => {
    const html = renderBlock('zh', {
      isStreaming: true,
      segments: [card('card-1'), { kind: 'text', text: '' }],
    });
    expect(html).toContain('data-tool-group="1"');
  });

  it('renders an answer that opens with a Chinese transition phrase', () => {
    const answer = '好的，文档里写的是42。';
    const html = renderBlock('zh', {
      segments: [card('card-1'), { kind: 'text', text: answer }],
    });
    expect(html).toContain(answer);
  });

  it('renders a long answer after a card exactly once', () => {
    const answer = '根据文档内容可以确认，' + '答案是42。'.repeat(15);
    const html = renderBlock('zh', {
      segments: [card('card-1'), { kind: 'text', text: answer }],
    });
    expect(html.split(answer).length - 1).toBe(1);
  });
});

describe('AIMessageBlock turn duration on the process row', () => {
  const card = (id: string) =>
    ({
      kind: 'toolCard',
      id,
      server: 'android_document',
      tool: 'search',
      args: { query: 'answer' },
      status: 'success',
      messageId: 'msg-1',
    }) as const;
  const segments = [card('card-1'), { kind: 'text' as const, text: '答案' }];
  // A 90-second turn: long enough to show, short of the 24 h plausibility cap.
  const start = 1_700_000_000_000;
  const end = start + 90_000;

  it.each([
    ['zh', '总耗时 1分30秒'],
    ['en', 'Total 1m 30s'],
  ] as const)('shows the settled total duration in %s', (locale, expected) => {
    const html = renderBlock(locale, {
      segments,
      runOutcome: 'success',
      turnStartAt: start,
      turnEndAt: end,
    });
    expect(html).toContain(expected);
  });

  it('shows the duration for a run that ended in error, too', () => {
    // An errored turn still took time; the row stays open and the total belongs
    // to it as much as to a success.
    const html = renderBlock('zh', {
      segments,
      runOutcome: 'error',
      turnStartAt: start,
      turnEndAt: end,
    });
    expect(html).toContain('总耗时 1分30秒');
  });

  it('hides the duration while the run is still active', () => {
    // The total is not final until the run settles; a half-finished turn must
    // not print a duration.
    const html = renderBlock('zh', {
      segments,
      isStreaming: true,
      turnStartAt: start,
      turnEndAt: end,
    });
    expect(html).not.toContain('总耗时');
  });

  it('hides the duration for implausible spans', () => {
    // Under a second: not a duration worth a row part.
    const short = renderBlock('zh', {
      segments,
      runOutcome: 'success',
      turnStartAt: start,
      turnEndAt: start + 500,
    });
    expect(short).not.toContain('总耗时');
    // No timestamps at all: nothing to measure, nothing shown.
    const none = renderBlock('zh', { segments, runOutcome: 'success' });
    expect(none).not.toContain('总耗时');
  });
});

describe('AIMessageBlock fold follows the authoritative run outcome', () => {
  const card = (id: string) =>
    ({
      kind: 'toolCard',
      id,
      server: 'android_document',
      tool: 'search',
      args: { query: 'answer' },
      status: 'success',
      messageId: 'msg-1',
    }) as const;
  const segments = [card('card-1'), { kind: 'text' as const, text: '答案' }];

  it('keeps the process row open on mount for error, aborted, waiting and active runs', () => {
    // Remount after reload: the persisted outcome re-opens the row so the
    // failure or pause stays visible instead of hiding behind the summary.
    for (const runOutcome of [
      'error',
      'aborted',
      'waiting',
      'active',
    ] as const) {
      const html = renderBlock('zh', { segments, runOutcome });
      expect(html).toContain('data-tool-group="1"');
    }
  });

  it('folds a confirmed success that is no longer streaming', () => {
    const html = renderBlock('zh', { segments, runOutcome: 'success' });
    expect(html).not.toContain('data-tool-group=');
    expect(html).toContain('1 次工具调用');
  });

  it('keeps streaming open even when the outcome says success', () => {
    const html = renderBlock('zh', {
      segments,
      isStreaming: true,
      runOutcome: 'success',
    });
    expect(html).toContain('data-tool-group="1"');
  });

  it.each(['error', 'success'] as const)(
    'renders one thinking bar without a second duration on %s',
    (runOutcome) => {
      const thought = {
        kind: 'think' as const,
        text: 'reasoning',
        duration: 1.9,
      };
      const html = renderBlock('zh', {
        segments: [thought, { kind: 'text', text: 'answer' }],
        runOutcome,
      });
      expect(html).not.toContain('data-turn-process');
      expect(html.match(/data-thinking-bar=/g)).toHaveLength(1);
      expect(html).toContain('data-thinking-bar="1.9"');
    },
  );

  it('retains the summary for multiple thoughts or tools', () => {
    const thought = {
      kind: 'think' as const,
      text: 'reasoning',
      duration: 1.9,
    };
    const answer = { kind: 'text' as const, text: 'answer' };
    for (const steps of [
      [thought, answer, thought],
      [thought, card('call-1')],
    ]) {
      const html = renderBlock('zh', {
        segments: [...steps, answer],
        runOutcome: 'success',
      });
      expect(html).toContain('data-turn-process');
      expect(html).not.toContain('data-thinking-bar=');
    }
  });
});
