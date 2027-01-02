import { expect, it, vi, beforeEach } from 'vitest';
import { OpenAICompatibleProvider } from '../OpenAICompatibleProvider';
import {
  probeNativeTools,
  probeEvidence,
  forgetProbe,
} from '../../nativeProbe';
import type { Message, StreamCallbacks } from '../../types';
const mocks = vi.hoisted(() => ({ fetch: vi.fn(), stream: vi.fn() }));
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.fetch }));
vi.mock('@/lib/llm', () => ({
  streamChat: mocks.stream,
  cancelStream: vi.fn(),
}));
const adapter = new OpenAICompatibleProvider(
  'https://test.invalid/v1',
  undefined,
  'custom',
);
const route = {
  host: 'test.invalid',
  adapter: 'openai-compatible' as const,
  wireModel: 'Qwen4-35B-A3B',
  assertRoute: vi.fn(),
  matches: () => true,
  sameDestination: adapter.captureDestination(),
};
const verifiedRoute = (p: string, r: typeof route) =>
  probeEvidence(p, r) === 'verified';
const testProbe = () =>
  probeNativeTools(
    'custom',
    'Qwen4-35B-A3B',
    route,
    new AbortController().signal,
  );
function response(delta: unknown[], finish = 'tool_calls') {
  const frames = [...delta, {}].map(
    (d, i) =>
      `data: ${JSON.stringify({ choices: [{ delta: d, finish_reason: i === delta.length ? finish : null }] })}\n\n`,
  );
  return new Response(frames.join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  forgetProbe('custom');
  vi.spyOn(adapter as any, 'getApiKey').mockResolvedValue('key');
  mocks.stream.mockImplementation(
    async (_: string, m: string, msg: Message[], cb: StreamCallbacks, o: any) =>
      adapter.chatStream(m, msg, cb, o),
  );
});
it('proves native tool delivery and paired receipt using only synthetic input', async () => {
  mocks.fetch
    .mockResolvedValueOnce(
      response([
        {
          tool_calls: [
            {
              index: 0,
              id: 'test-id',
              function: {
                name: 'chatless_capability_probe',
                arguments: '{"val',
              },
            },
          ],
        },
        { tool_calls: [{ index: 0, function: { arguments: 'ue":37}' } }] },
      ]),
    )
    .mockImplementationOnce(async (_, init) => {
      const body = init.body;
      expect(body.tools.map((t: any) => t.function.name)).toEqual([
        'chatless_capability_probe',
      ]);
      expect(body.tool_choice).toBe('auto');
      expect(body.messages).toHaveLength(3);
      expect(body.messages[1].tool_calls[0].id).toBe('test-id');
      expect(body.messages[2]).toMatchObject({
        role: 'tool',
        tool_call_id: 'test-id',
      });
      return response(
        [{ content: JSON.parse(body.messages[2].content).receipt }],
        'stop',
      );
    });
  expect(await testProbe()).toBe('verified');
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
  expect(verifiedRoute('custom', route)).toBe(true);
  expect(verifiedRoute('other', route)).toBe(false);
  expect(verifiedRoute('custom', { ...route, wireModel: 'different' })).toBe(
    false,
  );
  expect(verifiedRoute('custom', { ...route, matches: () => false })).toBe(
    false,
  );
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(3600001);
    expect(verifiedRoute('custom', route)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it.each([
  ['wrong', 'test-id', '{"value":37}'],
  ['chatless_capability_probe', undefined, '{"value":37}'],
  ['chatless_capability_probe', 'test-id', '{"value":38}'],
])('rejects malformed calls %s %s %s', async (name, id, args) => {
  mocks.fetch.mockResolvedValueOnce(
    response([
      { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] },
    ]),
  );
  expect(await testProbe()).toBe('partial');
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});
it.each([
  [400, 'tools are not supported', 'unsupported'],
  [401, 'tools are not supported', 'inconclusive'],
  [429, 'rate limited', 'inconclusive'],
  [400, 'bad schema', 'inconclusive'],
] as const)(
  'classifies HTTP %s %s without replay',
  async (status, detail, expected) => {
    mocks.fetch.mockResolvedValueOnce(new Response(detail, { status }));
    expect(await testProbe()).toBe(expected);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(probeEvidence('custom', route)).toBe(
      expected === 'unsupported' ? 'unsupported' : 'unverified',
    );
  },
);
it('never treats a plain stop or cancellation as negative capability evidence', async () => {
  mocks.fetch.mockResolvedValueOnce(response([{ content: 'hello' }], 'stop'));
  expect(await testProbe()).toBe('inconclusive');
  const controller = new AbortController();
  controller.abort();
  expect(
    await probeNativeTools('custom', 'model', route, controller.signal),
  ).toBe('inconclusive');
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});
