/**
 * WebSearchAdapter search failures: safe categories, elapsed time, and no
 * query/key/body leakage. fetch/download behaviour is pinned unchanged.
 * All native calls are mocked; no live endpoint is touched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyWebSearchInvokeError,
  classifyWebSearchResult,
  WebSearchError,
} from '../searchError';

const probes = vi.hoisted(() => ({
  offline: false,
  networkReady: true,
  invoke: vi.fn(),
  recordCall: vi.fn(),
  isDuplicateCall: vi.fn(() => false),
  getRecentResult: vi.fn<() => unknown>(() => null),
  store: {
    mode: 'smart' as string,
    initialized: true,
    provider: 'duckduckgo' as string,
    apiKeyGoogle: '',
    cseIdGoogle: '',
    apiKeyBing: '',
    apiKeyOllama: '',
    apiKeyTavily: '',
    apiKeyBrave: '',
    searxngBaseUrl: '',
    getConversationProvider: () => undefined,
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: probes.invoke }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  exists: vi.fn(),
}));
vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn(async () => '/data'),
  join: vi.fn(async (...parts: string[]) => parts.join('/')),
  dirname: vi.fn(async (p: string) => p.split('/').slice(0, -1).join('/')),
}));
vi.mock('@/lib/mcp/nativeTools/webSearch', () => ({
  WEB_SEARCH_SERVER_NAME: 'web',
}));
vi.mock('@/lib/mcp/callHistory', () => ({
  mcpCallHistory: {
    isDuplicateCall: probes.isDuplicateCall,
    getRecentResult: probes.getRecentResult,
    recordCall: probes.recordCall,
  },
}));
vi.mock('@/store/webSearchStore', () => ({
  useWebSearchStore: { getState: () => probes.store },
}));
vi.mock('@/store/networkPreferences', () => ({
  useNetworkPreferences: {
    getState: () => ({
      initialized: probes.networkReady,
      offline: probes.offline,
    }),
  },
}));

import { WebSearchAdapter } from '@/lib/mcp/pipeline/adapters/WebSearchAdapter';

const QUERY_SENTINEL = 'SECRET-QUERY-sentinel';
const KEY_SENTINEL = 'SECRET-KEY-sentinel';
const BODY_SENTINEL = 'SECRET-BODY-sentinel';

function invocation(args: Record<string, unknown>, tool = 'search') {
  return {
    server: 'web',
    tool,
    args,
    conversationId: 'conv-x',
    id: 'call-1',
  } as never;
}

beforeEach(() => {
  probes.invoke.mockReset();
  probes.recordCall.mockReset();
  probes.isDuplicateCall.mockReset().mockReturnValue(false);
  probes.getRecentResult.mockReset().mockReturnValue(null);
  probes.networkReady = true;
  probes.store.provider = 'duckduckgo';
  probes.store.apiKeyBing = '';
  probes.store.mode = 'smart';
  probes.store.initialized = true;
  probes.offline = false;
});

async function expectWebSearchError(
  promise: Promise<unknown>,
  category: string,
): Promise<Error> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(
    `WEB_SEARCH_${category.toUpperCase()}`,
  );
  expect((error as Error).message).toContain('elapsedMs=');
  expect((error as Error).message).not.toContain(QUERY_SENTINEL);
  expect((error as Error).message).not.toContain(KEY_SENTINEL);
  expect((error as Error).message).not.toContain(BODY_SENTINEL);
  return error as Error;
}

describe('WebSearchAdapter search failures', () => {
  it('refuses a missing query without invoking, as invalid_input', async () => {
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: '  ' })),
      'invalid_input',
    );
    expect(probes.invoke).not.toHaveBeenCalled();
  });

  it('refuses a missing credential without invoking', async () => {
    probes.store.provider = 'bing';
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'credentials',
    );
    expect(
      (
        await expectWebSearchError(
          new WebSearchAdapter().execute(invocation({ query: 'x' })),
          'credentials',
        )
      ).message,
    ).toContain('WEB_SEARCH_CREDENTIALS_MISSING');
    expect(probes.invoke).not.toHaveBeenCalled();
  });

  it('returns a successful result array unchanged and records it', async () => {
    const hits = [
      { snippet: 's', source_title: 't', url: 'https://example.test/' },
    ];
    probes.invoke.mockResolvedValue(hits);
    await expect(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
    ).resolves.toEqual(hits);
    expect(probes.invoke).toHaveBeenCalledWith('native_web_search', {
      request: expect.objectContaining({
        provider: 'duckduckgo',
        query: QUERY_SENTINEL,
      }),
    });
    expect(probes.recordCall).toHaveBeenCalledWith(
      'web',
      'search',
      expect.anything(),
      true,
      hits,
    );
  });

  it('keeps a successful empty result as a success, not a failure', async () => {
    probes.invoke.mockResolvedValue([]);
    await expect(
      new WebSearchAdapter().execute(invocation({ query: 'no hits' })),
    ).resolves.toEqual([]);
    expect(probes.recordCall).toHaveBeenCalledWith(
      'web',
      'search',
      expect.anything(),
      true,
      [],
    );
  });

  it('rejects a non-array native result as malformed_response', async () => {
    probes.invoke.mockResolvedValue({ results: BODY_SENTINEL });
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'malformed_response',
    );
    expect(probes.recordCall).not.toHaveBeenCalledWith(
      expect.anything(),
      'search',
      expect.anything(),
      true,
      expect.anything(),
    );
  });

  it('rejects result entries without a string url as malformed_response', async () => {
    probes.invoke.mockResolvedValue([{ snippet: 's', source_title: 't' }]);
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: 'q' })),
      'malformed_response',
    );
  });

  it('classifies a string 429 as rate_limited without leaking sentinels', async () => {
    probes.invoke.mockRejectedValue(
      `duckduckgo search failed (HTTP 429): ${BODY_SENTINEL} query=${QUERY_SENTINEL} key=${KEY_SENTINEL}`,
    );
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'rate_limited',
    );
  });

  it('classifies a 5xx Error object as upstream_unavailable', async () => {
    probes.invoke.mockRejectedValue(
      new Error(`tavily HTTP error: status 503 ${BODY_SENTINEL}`),
    );
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'upstream_unavailable',
    );
  });

  it('classifies timeout and cancellation separately', async () => {
    probes.invoke.mockRejectedValueOnce(
      new Error(`request timed out ${QUERY_SENTINEL}`),
    );
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'timeout',
    );
    probes.invoke.mockRejectedValueOnce(
      new DOMException('aborted', 'AbortError'),
    );
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'cancelled',
    );
  });

  it('classifies invalid JSON as malformed_response and anything else as unknown', async () => {
    probes.invoke.mockRejectedValueOnce(
      `brave returned invalid JSON: ${BODY_SENTINEL}`,
    );
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'malformed_response',
    );
    probes.invoke.mockRejectedValueOnce(new Error(`boom ${KEY_SENTINEL}`));
    await expectWebSearchError(
      new WebSearchAdapter().execute(invocation({ query: QUERY_SENTINEL })),
      'unknown',
    );
  });

  it('leaves fetch results unvalidated', async () => {
    const fetched = { title: 'T', content: 'body', links: [] };
    probes.invoke.mockResolvedValue(fetched);
    await expect(
      new WebSearchAdapter().execute(
        invocation({ url: 'https://example.test/' }, 'fetch'),
      ),
    ).resolves.toEqual(fetched);
    expect(probes.invoke).toHaveBeenCalledWith(
      'native_web_fetch',
      expect.anything(),
    );
  });
});

describe('WebSearchAdapter mode gate', () => {
  it('rejects search and fetch before cache/invoke when mode is off', async () => {
    probes.store.mode = 'off';
    probes.isDuplicateCall.mockReturnValueOnce(true);
    probes.getRecentResult.mockReturnValueOnce([
      { url: 'https://cached.test/' },
    ]);
    await expect(
      new WebSearchAdapter().execute(invocation({ query: 'q' })),
    ).rejects.toThrow('WEB_SEARCH_DISABLED');
    await expect(
      new WebSearchAdapter().execute(
        invocation({ url: 'https://example.test/' }, 'fetch'),
      ),
    ).rejects.toThrow('WEB_SEARCH_DISABLED');
    expect(probes.invoke).not.toHaveBeenCalled();
    expect(probes.getRecentResult).not.toHaveBeenCalled();
  });

  it('waits for network policy and rejects missing credentials before cache', async () => {
    probes.networkReady = false;
    const adapter = new WebSearchAdapter();
    await expect(adapter.execute(invocation({ query: 'q' }))).rejects.toThrow(
      'WEB_SEARCH_DISABLED',
    );
    probes.networkReady = true;
    probes.store.provider = 'bing';
    await expect(adapter.execute(invocation({ query: 'q' }))).rejects.toThrow(
      'WEB_SEARCH_CREDENTIALS_MISSING',
    );
    expect(probes.isDuplicateCall).not.toHaveBeenCalled();
    expect(probes.invoke).not.toHaveBeenCalled();
  });
  it('rejects when unhydrated or offline', async () => {
    probes.store.initialized = false;
    await expect(
      new WebSearchAdapter().execute(invocation({ query: 'q' })),
    ).rejects.toThrow('WEB_SEARCH_DISABLED');
    probes.store.initialized = true;
    probes.offline = true;
    await expect(
      new WebSearchAdapter().execute(invocation({ query: 'q' })),
    ).rejects.toThrow('WEB_SEARCH_OFFLINE');
    expect(probes.invoke).not.toHaveBeenCalled();
  });

  it('keeps missing-credential classification when mode is on but provider unconfigured', async () => {
    probes.store.provider = 'bing';
    await expect(
      new WebSearchAdapter().execute(invocation({ query: 'q' })),
    ).rejects.toThrow('WEB_SEARCH_CREDENTIALS_MISSING');
    await expect(
      new WebSearchAdapter().execute(
        invocation({ url: 'https://example.test/' }, 'fetch'),
      ),
    ).rejects.toThrow('WEB_SEARCH_CREDENTIALS_MISSING');
  });
});

describe('searchError helpers', () => {
  it('does not infer failure from the duration, URL, body or arbitrary provider id', () => {
    const error = classifyWebSearchInvokeError(
      'request failed https://host/429?query=timeout',
      KEY_SENTINEL,
      30042,
    );
    expect(error.category).toBe('unknown');
    expect(error.message).not.toContain(KEY_SENTINEL);
    expect(
      classifyWebSearchInvokeError(
        'SearXNG search failed (HTTP 503): cancelled',
        'searxng',
        347,
      ).category,
    ).toBe('upstream_unavailable');
  });

  it('classifies bare 429/5xx and invalid JSON', () => {
    expect(
      classifyWebSearchInvokeError('HTTP 429', 'duckduckgo', 3),
    ).toBeInstanceOf(WebSearchError);
    expect(
      classifyWebSearchInvokeError('HTTP 429', 'duckduckgo', 3).category,
    ).toBe('rate_limited');
    expect(classifyWebSearchInvokeError('HTTP 500', 'bing', 3).category).toBe(
      'upstream_unavailable',
    );
    expect(
      classifyWebSearchInvokeError('invalid JSON', 'brave', 3).category,
    ).toBe('malformed_response');
    expect(
      classifyWebSearchInvokeError(
        'Unsupported search provider: x',
        'duckduckgo',
        3,
      ).category,
    ).toBe('invalid_input');
  });

  it('accepts empty and well-formed results, rejects malformed ones', () => {
    expect(classifyWebSearchResult([], 'duckduckgo', 1)).toEqual({
      ok: true,
      results: [],
    });
    expect(
      classifyWebSearchResult(
        [{ url: 'https://example.test/' }],
        'duckduckgo',
        1,
      ).ok,
    ).toBe(true);
    expect(classifyWebSearchResult(null, 'duckduckgo', 1).ok).toBe(false);
    expect(classifyWebSearchResult([null], 'duckduckgo', 1).ok).toBe(false);
  });
});
