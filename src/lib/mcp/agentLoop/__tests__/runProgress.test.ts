import { afterEach, expect, it, vi } from 'vitest';
import {
  isRetryableDisconnect,
  waitForRetry,
  retryNow,
  useRunProgress,
  requestCompact,
  takeCompactRequest,
} from '../runProgress';

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  'SSE_NETWORK_INTERRUPTED',
  'SSE transport ended before the provider completed the response',
  'socket hang up',
  'ECONNRESET',
  'ECONNABORTED',
  'Connection closed before message completed',
  'EventSource connection timeout',
  'TypeError: terminated',
  'network error',
  'fetch failed',
  'Failed to fetch',
  'HTTP 502',
  '503 Service Unavailable',
  'gateway timeout 504',
  'premature EOF',
  'connection lost',
  'network connection was lost',
  'stream interrupted',
  'Stream ended before a completion marker: response content',
])('retries transient %s', (message) => {
  expect(isRetryableDisconnect(new Error(message))).toBe(true);
});
it.each([
  'aborted',
  'AbortError: fetch failed',
  'HTTP 401',
  'HTTP 429',
  'error sending request for url (https://provider.invalid/v1)',
  'invalid peer certificate',
  'invalid API key',
  'invalid request',
  'context length exceeded',
  'tool execution timeout',
  'permission denied',
  'HTTP 403 connection lost',
])('rejects %s', (message) => {
  expect(isRetryableDisconnect(new Error(message))).toBe(false);
});
it('waits without blocking stop and releases only the requested attempt', async () => {
  vi.useFakeTimers();
  const ctrl = new AbortController();
  const first = waitForRetry('a', 1, 4, 5000, ctrl.signal);
  const second = waitForRetry('b', 1, 4, 5000, ctrl.signal);
  const current = () => useRunProgress.getState().entries;
  await vi.advanceTimersByTimeAsync(4999);
  expect(current().a?.kind).toBe('retry');
  retryNow('a');
  await first;
  expect(current().a).toBeUndefined();
  expect(current().b).toBeDefined();
  ctrl.abort();
  await second;
  expect(current().b).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
it('consumes manual compression once, only in its conversation', () => {
  requestCompact('a');
  expect(takeCompactRequest('b')).toBe(false);
  expect(takeCompactRequest('a')).toBe(true);
  expect(takeCompactRequest('a')).toBe(false);
});
