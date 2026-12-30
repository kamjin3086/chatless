import React, { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import { ChatMessage } from '../ChatMessage';

const view = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  running: false,
  android: false,
}));
vi.mock('../androidChatNavigation', () => ({
  useAndroidChatNavigation: () => (view.android ? {} : null),
}));

vi.mock('@/store/localeStore', () => {
  // describeTurnError reads the locale via getState(); the component uses
  // the callable subscription form. Both shapes must exist.
  const useLocaleStore = Object.assign(
    (select: (state: { locale: Locale }) => unknown) => select(view),
    { getState: () => ({ locale: view.locale }) },
  );
  return { useLocaleStore };
});
vi.mock('@/store/chatStore', () => ({
  useChatStore: (
    select: (state: {
      agentRuns: { message: { running: boolean } };
    }) => unknown,
  ) => select({ agentRuns: { message: { running: view.running } } }),
}));
const blockProps = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));
vi.mock('../AIMessageBlock', () => ({
  AIMessageBlock: (props: Record<string, unknown>) => {
    blockProps.current = props;
    return createElement('p', {}, String(props.content ?? ''));
  },
}));
vi.mock('../UserMessageBlock', () => ({ UserMessageBlock: () => null }));

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());

type MessageProps = ComponentProps<typeof ChatMessage>;

function renderMessage(
  locale: Locale,
  props: Partial<MessageProps> = {},
  running = false,
): string {
  view.locale = locale;
  view.running = running;
  return renderToStaticMarkup(
    createElement(ChatMessage, {
      id: 'message',
      role: 'assistant',
      timestamp: '2026-01-01T12:00:00.000Z',
      content: 'HTTP 429: provider diagnostic',
      status: 'error',
      onRetry: vi.fn(),
      ...props,
    }),
  );
}

describe('ChatMessage retry presentation', () => {
  it('gives phone errors and interrupted messages one visible action even without metadata', () => {
    view.android = true;
    try {
      for (const [status, action] of [
        ['error', '重试'],
        ['aborted', '继续'],
      ] as const) {
        for (const timestamp of [undefined, '2026-01-01T12:00:00.000Z']) {
          const html = renderMessage('zh', { status, timestamp });
          expect(html).toContain('>' + action + '</button>');
          expect(html.match(/aria-label="(重试生成|继续任务)"/g)).toHaveLength(
            1,
          );
        }
      }
    } finally {
      view.android = false;
    }
  });
  it.each([
    ['zh', '生成失败', '重试', '重试生成'],
    ['en', 'Generation failed', 'Retry', 'Retry generation'],
  ] as const)(
    'localizes failure and both retry controls in %s while preserving diagnostics',
    (locale, failure, retry, retryLabel) => {
      const settled = renderMessage(locale);
      expect(settled).toContain(`>${failure}</span>`);
      expect(settled).toContain(`title="${retry}" aria-label="${retryLabel}"`);
      expect(settled).toContain('HTTP 429: provider diagnostic');

      const running = renderMessage(locale, {}, true);
      expect(running).toContain(`aria-label="${retryLabel}"`);
      expect(running).toContain(`</svg>${retry}</button>`);
    },
  );

  it.each([
    ['zh', '继续', '继续任务'],
    ['en', 'Continue', 'Continue task'],
  ] as const)(
    'localizes Continue for both aborted status and legacy stop notices in %s',
    (locale, label, accessibleLabel) => {
      const expected = `title="${label}" aria-label="${accessibleLabel}"`;
      expect(
        renderMessage(locale, { status: 'aborted', content: 'Partial answer' }),
      ).toContain(expected);

      const legacy = renderMessage(locale, {
        status: 'sent',
        content: 'Partial answer\n[用户停止了生成]',
      });
      expect(legacy).toContain(expected);
      expect(legacy).toContain('[用户停止了生成]');
    },
  );
});

describe('ChatMessage error body', () => {
  it.each([
    [
      'zh',
      '模型服务访问不通',
      '请检查服务是否启动，以及地址和端口。',
      '详细信息',
    ],
    [
      'en',
      'Could not reach the model service',
      'Check whether the service is running and verify its address and port.',
      'Details',
    ],
  ] as const)(
    'maps a raw transport code to the summary and keeps the raw behind details in %s',
    (locale, summary, actionableLine, detailsLabel) => {
      const raw =
        'SSE_NETWORK_INTERRUPTED: connection interrupted or timed out';
      const html = renderMessage(locale, { content: raw });
      expect(html).toContain(summary);
      // The line that says what to do about it, not just what happened.
      expect(html).toContain(actionableLine);
      expect(html).toContain('<details');
      expect(html).toContain(detailsLabel);
      // The untouched original survives behind the disclosure.
      expect(html).toContain(raw);
    },
  );

  it('lets a provider human-readable message through without a disclosure', () => {
    const html = renderMessage('en', {
      content: 'The request was rejected by the content policy.',
    });
    expect(html).toContain('The request was rejected by the content policy.');
    expect(html).not.toContain('<details');
  });

  it('never shows a bare code as the body', () => {
    const html = renderMessage('zh', { content: 'SSE_TRANSPORT_BROKEN' });
    expect(html).toContain('>发送失败</p>');
    expect(html).toContain('<details');
    expect(html).toContain('SSE_TRANSPORT_BROKEN');
  });
});

describe('ChatMessage run outcome wiring', () => {
  it('reports an active outcome while the agent run flag is set', () => {
    // waiting_approval runs report as running; a paused run ends with the
    // persisted 'aborted' message status, covered by the fallback below.
    for (const status of ['pending', 'sending'] as const) {
      renderMessage('en', { status });
      expect(blockProps.current.runOutcome).toBe('active');
    }
    renderMessage('en', { status: 'loading' }, true);
    expect(blockProps.current.runOutcome).toBe('active');
  });

  it('derives the outcome from the persisted message status when no run is active', () => {
    // Reload path: agentRuns is empty, the durable status decides.
    renderMessage('en', { status: 'error' });
    expect(blockProps.current.runOutcome).toBe('error');

    renderMessage('en', { status: 'aborted' });
    expect(blockProps.current.runOutcome).toBe('aborted');

    renderMessage('en', { status: 'sent' });
    expect(blockProps.current.runOutcome).toBe('success');

    renderMessage('en', { status: 'loading' });
    expect(blockProps.current.runOutcome).toBe('active');
  });

  it('keeps Continue available for aborted runs', () => {
    // The existing explicit continuation entry must survive the outcome wiring.
    const html = renderMessage('en', {
      status: 'aborted',
      content: 'Partial answer',
    });
    expect(html).toContain('title="Continue" aria-label="Continue task"');
  });
});

describe('ChatMessage chatMessage localization', () => {
  it.each([
    ['zh', '复制', '复制消息', '删除', '删除消息', '收藏', '收藏消息'],
    [
      'en',
      'Copy',
      'Copy message',
      'Delete',
      'Delete message',
      'Star',
      'Star message',
    ],
  ] as const)(
    'localizes copy, delete and star action labels in %s',
    (locale, copy, copyMessage, del, deleteMessage, star, starMessage) => {
      const html = renderMessage(locale, {
        status: 'sent',
        content: 'reply',
        onStar: vi.fn(),
      });
      expect(html).toContain(`title="${copy}" aria-label="${copyMessage}"`);
      expect(html).toContain(`title="${del}" aria-label="${deleteMessage}"`);
      expect(html).toContain(`title="${star}" aria-label="${starMessage}"`);
    },
  );

  it.each([
    ['zh', '上一版本', '下一版本'],
    ['en', 'Previous version', 'Next version'],
  ] as const)(
    'localizes version switch labels in %s',
    (locale, previous, next) => {
      const html = renderMessage(locale, {
        status: 'sent',
        content: 'reply',
        versionControls: {
          current: 1,
          total: 2,
          onPrev: vi.fn(),
          onNext: vi.fn(),
        },
      });
      expect(html).toContain(`title="${previous}" aria-label="${previous}"`);
      expect(html).toContain(`title="${next}" aria-label="${next}"`);
    },
  );

  it.each([
    ['zh', '处理中...'],
    ['en', 'Processing...'],
  ] as const)('localizes the agent-loop status in %s', (locale, processing) => {
    expect(renderMessage(locale, {}, true)).toContain(processing);
  });
});
