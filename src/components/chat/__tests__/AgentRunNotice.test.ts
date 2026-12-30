import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi, afterEach } from 'vitest';
import { RunNoticeContent } from '../AgentRunNotice';
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (s: { locale: string }) => unknown) =>
    select({ locale: 'en' }),
}));

afterEach(() => vi.unstubAllGlobals());
it('offers retry and cancellation during recovery, continuation only on pause', () => {
  vi.stubGlobal('React', React);
  const render = (
    progress: React.ComponentProps<typeof RunNoticeContent>['progress'],
  ) =>
    renderToStaticMarkup(
      createElement(RunNoticeContent, {
        id: 'm',
        progress,
        onContinue: vi.fn(),
      }),
    );
  const retry = render({
    kind: 'retry',
    until: Date.now() + 5000,
    attempt: 2,
    max: 4,
  });
  expect(retry).toContain('Reconnecting to the model');
  expect(retry).toContain('Reconnect now');
  expect(retry).toContain('(2/4)');
  expect(retry).toContain('Stop');
  const paused = render({ kind: 'paused', reason: 'rounds' });
  expect(paused).toContain('Tool round limit reached');
  expect(paused).toContain('>Continue<');
  expect(paused).not.toContain('Reconnect now');
});
