import { describe, expect, it, vi } from 'vitest';
import { formatSendError } from '@/lib/chat/showSendErrorToast';
import { describeTurnError } from '../turnErrorText';

// describeTurnError reads the locale from the store the way the toast module
// does; pin it so the equivalence assertions below are deterministic.
const view = vi.hoisted(() => ({ locale: 'en' as 'en' | 'zh' }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: { getState: () => ({ locale: view.locale }) },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn() } }));

describe('describeTurnError', () => {
  it.each(['en', 'zh'] as const)(
    'says what the send-failure toast says for the same text in %s',
    (locale) => {
      view.locale = locale;
      const samples = [
        'HTTP 401: invalid credentials',
        'HTTP 404 Not Found',
        'HTTP 429: too many requests',
        'HTTP 502 Bad Gateway',
        'SSE_NETWORK_INTERRUPTED: connection interrupted or timed out',
        'fetch failed',
        'ECONNRESET while streaming',
        'getaddrinfo ENOTFOUND api.example.com',
        '网络连接中断',
        'HTTP 400 Bad Request: {"error":{"message":"content policy reason"}}',
      ];
      for (const text of samples) {
        const described = describeTurnError(text);
        // The card line is the toast line: one classifier, one headline.
        expect(described.summary).toBe(formatSendError(text, locale).title);
        // ...and so is the actionable line that goes with it.
        expect(described.detail).toBe(
          formatSendError(text, locale).description,
        );
        // The untouched original survives behind the disclosure.
        expect(described.raw).toBe(text);
      }
    },
  );

  it('lets a provider human-readable message through untouched', () => {
    view.locale = 'en';
    const text = 'The request was rejected by the content policy.';
    expect(describeTurnError(text)).toEqual({
      summary: text,
      detail: null,
      raw: null,
    });
  });

  it('never shows a bare technical code as the body', () => {
    view.locale = 'en';
    expect(describeTurnError('SSE_TRANSPORT_BROKEN')).toEqual({
      summary: 'Could not send message',
      detail: 'Check this provider’s configuration.',
      raw: 'SSE_TRANSPORT_BROKEN',
    });
    expect(describeTurnError('')).toEqual({
      summary: 'Could not send message',
      detail: 'Check this provider’s configuration.',
      raw: null,
    });
    view.locale = 'zh';
    expect(describeTurnError('SSE_TRANSPORT_BROKEN').summary).toBe('发送失败');
  });

  it('keeps a long partial answer intact even when it mentions an error code', () => {
    view.locale = 'en';
    // A half-written answer about rate limits: the "429" mention sits well
    // past the leading characters, so the body is an answer, not an error.
    const answer =
      'I was explaining how the rate limit works and how a well-behaved client reacts when the server pushes back. '
        .repeat(6)
        .concat(
          'When the server replies with HTTP 429, the client should back off and retry later, because hammering the endpoint only makes the wait longer.',
        );
    expect(answer.length).toBeGreaterThan(400);
    expect(answer.indexOf('429')).toBeGreaterThan(120);
    expect(describeTurnError(answer)).toEqual({
      summary: answer,
      detail: null,
      raw: null,
    });
  });

  it('still replaces the short transport string from the bug report', () => {
    view.locale = 'en';
    const raw = 'SSE_NETWORK_INTERRUPTED: connection interrupted or timed out';
    expect(describeTurnError(raw)).toEqual({
      summary: 'Could not reach the model service',
      detail:
        'Check whether the service is running and verify its address and port.',
      raw,
    });
  });

  it('maps a long error whose match sits in its leading characters', () => {
    view.locale = 'en';
    const raw = `HTTP 429 Too Many Requests - ${'retry guidance'.repeat(60)}`;
    expect(raw.length).toBeGreaterThan(400);
    expect(describeTurnError(raw)).toEqual({
      summary: 'Too many requests',
      detail: 'Wait a moment and try again.',
      raw,
    });
  });

  it('matches the toast for bare transport and status codes', () => {
    view.locale = 'en';
    // A bare code the toast recognises must show the toast line, not the
    // generic last resort: the card and the toast cannot disagree.
    expect(describeTurnError('SSE_NETWORK_INTERRUPTED')).toEqual({
      summary: 'Could not reach the model service',
      detail:
        'Check whether the service is running and verify its address and port.',
      raw: 'SSE_NETWORK_INTERRUPTED',
    });
    expect(describeTurnError('HTTP 429')).toEqual({
      summary: 'Too many requests',
      detail: 'Wait a moment and try again.',
      raw: 'HTTP 429',
    });
    expect(describeTurnError('HTTP 503')).toEqual({
      summary: 'Could not reach the model service',
      detail:
        'Check whether the service is running and verify its address and port.',
      raw: 'HTTP 503',
    });
  });

  it('preserves an explanatory partial reply that mentions a status code', () => {
    view.locale = 'en';
    // A half-written answer explaining what the code means is prose, not a
    // transport error; it must survive instead of being replaced.
    const text = 'HTTP 429 means the client sent too many requests.';
    expect(describeTurnError(text)).toEqual({
      summary: text,
      detail: null,
      raw: null,
    });
  });
});
