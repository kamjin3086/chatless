import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleProvider } from '../OpenAICompatibleProvider';
import { StandardThinkingStrategy } from '../thinking/standard-thinking-strategy';
import {
  CLOCK_BODY,
  CLOCK_REASONING,
  CLOCK_REASONING_CHUNK_LENGTHS,
  CLOCK_CONTENT_CHUNK_LENGTHS,
  clockFrames,
  clockFramesOneCharContent,
  clockFramesSingleFrame,
  clockFramesWithContentSplit,
} from './clockFrames';

/**
 * Textual tool-call markup in model content is prose for the provider: the
 * whole body must reach the content owner intact, as content tokens, with
 * no parsed `tool_call` event and no reasoning leaking into the answer.
 */

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.fetch }));

const CANONICAL_USE_MCP_TOOL_BODY =
  '<use_mcp_tool>\n<server_name>script</server_name>\n<tool_name>run</tool_name>\n<arguments>{"source": "clock.now()"}</arguments>\n</use_mcp_tool>';

const delta = (value: unknown, finish_reason: string | null = null) =>
  JSON.stringify({ choices: [{ delta: value, finish_reason }] });

function makeProvider() {
  const provider = new OpenAICompatibleProvider(
    'https://example.test/v1',
    undefined,
    'fixture',
  );
  vi.spyOn(provider as any, 'getApiKey').mockResolvedValue('fixture');
  return provider;
}

function sseBody(frames: string[]) {
  return frames.map((frame) => `data: ${frame}`).join('\n\n') + '\n\n';
}

async function runProvider(frames: string[]) {
  mocks.fetch.mockResolvedValue(
    new Response(sseBody(frames), {
      headers: { 'content-type': 'text/event-stream' },
    }),
  );
  const events: any[] = [];
  const onError = vi.fn();
  const onComplete = vi.fn();
  await makeProvider().chatStream('test', [{ role: 'user', content: 'hi' }], {
    onEvent: (event) => events.push(event),
    onError,
    onComplete,
  });
  return { events, onError, onComplete };
}

const joined = (events: any[], type: string) =>
  events
    .filter((event) => event.type === type)
    .map((event) => event.content)
    .join('');

function expectClockDelivery(events: any[], onError: any, onComplete: any) {
  expect(onError).not.toHaveBeenCalled();
  expect(onComplete).toHaveBeenCalledOnce();
  expect(joined(events, 'content_token')).toBe(CLOCK_BODY);
  expect(joined(events, 'content_token')).toHaveLength(103);
  expect(joined(events, 'thinking_token')).toBe(CLOCK_REASONING);
  expect(joined(events, 'thinking_token')).toHaveLength(47);
  expect(events.some((event) => event.type === 'tool_call')).toBe(false);
  expect(joined(events, 'content_token')).not.toContain('clock check');
  expect(JSON.stringify(events)).not.toContain('<think>');
}

beforeEach(() => vi.resetAllMocks());

describe('clock fixture', () => {
  it('pins the 103-character body and 47-character reasoning', () => {
    expect(CLOCK_BODY).toHaveLength(103);
    expect(CLOCK_REASONING).toHaveLength(47);
    expect(CLOCK_REASONING_CHUNK_LENGTHS.reduce((a, b) => a + b, 0)).toBe(47);
    expect(CLOCK_CONTENT_CHUNK_LENGTHS.reduce((a, b) => a + b, 0)).toBe(103);
    const frames = clockFrames();
    expect(frames.at(-1)).toBe('[DONE]');
    expect(frames.at(-2)).toBe(delta({}, 'stop'));
    expect(JSON.parse(frames[0]).choices[0].delta).toEqual({
      role: 'assistant',
      content: '',
    });
  });
});

describe('OpenAI-compatible provider clock replay', () => {
  it('delivers the whole observed stream intact, with no parsed text call', async () => {
    const { events, onError, onComplete } = await runProvider(clockFrames());
    expectClockDelivery(events, onError, onComplete);
  });

  it('preserves UTF-8 when the HTTP stream splits every byte, including CJK and emoji', async () => {
    const content =
      '开始🕰' + CLOCK_BODY.replace('clock.now()', '"时间"') + '完成';
    const bytes = new TextEncoder().encode(
      sseBody([delta({ content }), delta({}, 'stop'), '[DONE]']),
    );
    mocks.fetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
            controller.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    const { events, onError } = await runProvider([]);
    expect(onError).not.toHaveBeenCalled();
    expect(joined(events, 'content_token')).toBe(content);
  });

  it.each(['tool', 'user', 'system'])(
    'fails closed on a non-assistant %s delta before its body can run',
    async (role) => {
      const { events, onError, onComplete } = await runProvider([
        delta({ role }),
        delta({ content: CLOCK_BODY }),
        delta({}, 'stop'),
        '[DONE]',
      ]);
      expect(onError).toHaveBeenCalledOnce();
      expect(onComplete).not.toHaveBeenCalled();
      expect(joined(events, 'content_token')).toBe('');
    },
  );

  it('delivers a single-frame body intact', async () => {
    const { events, onError, onComplete } = await runProvider(
      clockFramesSingleFrame(),
    );
    expectClockDelivery(events, onError, onComplete);
  });

  it('delivers one-character content chunks intact', async () => {
    const { events, onError, onComplete } = await runProvider(
      clockFramesOneCharContent(),
    );
    expectClockDelivery(events, onError, onComplete);
  });

  it.each(Array.from({ length: CLOCK_BODY.length + 1 }, (_, split) => split))(
    'delivers the body intact split at %i',
    async (split) => {
      const { events, onError, onComplete } = await runProvider(
        clockFramesWithContentSplit(split),
      );
      expectClockDelivery(events, onError, onComplete);
    },
  );
});

describe('OpenAI-compatible provider canonical use_mcp_tool replay', () => {
  const canonicalFrames = (contentPieces: string[]) => [
    delta({ role: 'assistant', content: '' }),
    delta({ content: contentPieces[0] }),
    ...contentPieces.slice(1).map((piece) => delta({ content: piece })),
    delta({}, 'stop'),
    '[DONE]',
  ];

  it.each([
    ['single frame', [CANONICAL_USE_MCP_TOOL_BODY]],
    [
      'split inside the opening tag',
      [
        '<use_mcp_to',
        'ol>\n<server_name>script</server_name>\n<tool_name>run</tool_name>\n<arguments>{"source": "clock.now()"}</arguments>\n</use_mcp_tool>',
      ],
    ],
    [
      'split inside the closing tag',
      [
        '<use_mcp_tool>\n<server_name>script</server_name>\n<tool_name>run</tool_name>\n<arguments>{"source": "clock.now()"}</arguments>\n</use_mcp_',
        'tool>',
      ],
    ],
    ['one-character chunks', [...CANONICAL_USE_MCP_TOOL_BODY]],
  ])('delivers %s intact with no parsed text call', async (_label, pieces) => {
    const { events, onError, onComplete } = await runProvider(
      canonicalFrames(pieces),
    );
    expect(onError).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledOnce();
    expect(joined(events, 'content_token')).toBe(CANONICAL_USE_MCP_TOOL_BODY);
    expect(events.some((event) => event.type === 'tool_call')).toBe(false);
  });
});

describe('standard thinking clock replay', () => {
  function runStrategy(contentPieces: string[]) {
    const strategy = new StandardThinkingStrategy();
    strategy.reset();
    const events: any[] = [];
    const reasoningPieces: string[] = [];
    let offset = 0;
    for (const length of CLOCK_REASONING_CHUNK_LENGTHS) {
      reasoningPieces.push(CLOCK_REASONING.slice(offset, offset + length));
      offset += length;
    }
    for (const piece of reasoningPieces) {
      events.push(
        ...strategy.processToken({ reasoning_content: piece }).events,
      );
    }
    for (const piece of contentPieces) {
      events.push(...strategy.processToken({ content: piece }).events);
    }
    events.push(...strategy.processToken({ done: true }).events);
    return events;
  }

  it('delivers one-character content chunks intact with no tool_call', () => {
    const events = runStrategy([...CLOCK_BODY]);
    expect(joined(events, 'content_token')).toBe(CLOCK_BODY);
    expect(joined(events, 'thinking_token')).toBe(CLOCK_REASONING);
    expect(events.some((event) => event.type === 'tool_call')).toBe(false);
  });

  it.each(Array.from({ length: CLOCK_BODY.length + 1 }, (_, split) => split))(
    'delivers the body intact split at %i',
    (split) => {
      const events = runStrategy([
        CLOCK_BODY.slice(0, split),
        CLOCK_BODY.slice(split),
      ]);
      expect(joined(events, 'content_token')).toBe(CLOCK_BODY);
      expect(joined(events, 'thinking_token')).toBe(CLOCK_REASONING);
      expect(events.some((event) => event.type === 'tool_call')).toBe(false);
    },
  );
});
