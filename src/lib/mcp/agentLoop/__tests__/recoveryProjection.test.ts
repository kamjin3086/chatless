import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@/lib/llm/types';
import { OpenAICompatibleProvider } from '@/lib/llm/providers/OpenAICompatibleProvider';
import { projectRecoveryHistory } from '../recoveryProjection';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.fetch }));
vi.mock('@/lib/sse-client', () => ({
  SSEClient: class {
    startConnection = mocks.connect;
    stopConnection = vi.fn();
  },
}));

beforeEach(() => vi.resetAllMocks());

const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
const REMOTE = 'https://example.test/photo.jpg';

function makeProvider() {
  const provider = new OpenAICompatibleProvider(
    'https://example.test/v1',
    undefined,
    'fixture',
  );
  vi.spyOn(provider as any, 'getApiKey').mockResolvedValue('fixture');
  return provider;
}

describe('projectRecoveryHistory', () => {
  it('omits historical images and adds one leading English system notice', () => {
    const input: Message[] = [
      { role: 'user', content: 'Look at this.', images: [PHOTO] },
      { role: 'assistant', content: 'I see a photo.' },
    ];
    const out = projectRecoveryHistory(input);
    expect(out).not.toBeNull();
    expect(out).toHaveLength(3);
    expect(out![0].role).toBe('system');
    expect(out![0].content).toMatch(/images are not available/i);
    expect(out!.slice(1)).toEqual([
      { role: 'user', content: 'Look at this.' },
      { role: 'assistant', content: 'I see a photo.' },
    ]);
    expect(JSON.stringify(out)).not.toContain(PHOTO);
  });

  it('merges the notice into an existing leading system message', () => {
    const out = projectRecoveryHistory([
      { role: 'system', content: 'Be helpful.' },
      { role: 'user', content: 'Hi.', images: [REMOTE] },
    ]);
    expect(out).toHaveLength(2);
    expect(out![0].role).toBe('system');
    expect(out![0].content).toContain('Be helpful.');
    expect(out![0].content).toMatch(/images are not available/i);
    expect(out![1]).toEqual({ role: 'user', content: 'Hi.' });
  });

  it('does not mutate the input', () => {
    const input: Message[] = [
      { role: 'user', content: 'Look.', images: [PHOTO] },
    ];
    const snapshot = JSON.stringify(input);
    projectRecoveryHistory(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('refuses opaque raw and providerData rather than replaying private state', () => {
    const out = projectRecoveryHistory([
      {
        role: 'assistant',
        content: 'done',
        raw: { images: [PHOTO] },
        providerData: { reasoning_content: 'hidden' },
      } as Message,
    ]);
    // Opaque provider state is not provably safe to replay: refuse.
    expect(out).toBeNull();
  });

  it('keeps a well-formed assistant/tool exchange intact', () => {
    const out = projectRecoveryHistory([
      { role: 'user', content: 'What time is it?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'clock', arguments: '{}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', name: 'clock', content: '10:00' },
    ]);
    expect(out).not.toBeNull();
    expect(out![1]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'call-1',
          type: 'function',
          function: { name: 'clock', arguments: '{}' },
        },
      ],
    });
    expect(out![2]).toEqual({
      role: 'tool',
      tool_call_id: 'call-1',
      name: 'clock',
      content: '10:00',
    });
  });

  it.each([
    ['orphan tool result', [{ role: 'tool', tool_call_id: 'x', content: 'r' }]],
    [
      'unanswered tool call',
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'x',
              type: 'function',
              function: { name: 'f', arguments: '{}' },
            },
          ],
        },
      ],
    ],
    [
      'tool result after an intervening user turn',
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'x',
              type: 'function',
              function: { name: 'f', arguments: '{}' },
            },
          ],
        },
        { role: 'user', content: 'waiting' },
        { role: 'tool', tool_call_id: 'x', content: 'r' },
      ],
    ],
    [
      'duplicate tool result',
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'x',
              type: 'function',
              function: { name: 'f', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'x', content: 'r' },
        { role: 'tool', tool_call_id: 'x', content: 'r' },
      ],
    ],
  ])('returns null for broken pairing: %s', (_label, input) => {
    expect(projectRecoveryHistory(input as Message[])).toBeNull();
  });

  it('returns null when a tool call carries opaque providerData', () => {
    expect(
      projectRecoveryHistory([
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'x',
              type: 'function',
              function: { name: 'f', arguments: '{}' },
              providerData: { thoughtSignature: 'opaque' },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'x', content: 'r' },
      ]),
    ).toBeNull();
  });

  it('returns null when content embeds media bytes', () => {
    expect(
      projectRecoveryHistory([{ role: 'user', content: `![photo](${PHOTO})` }]),
    ).toBeNull();
  });

  it('returns null for unknown roles and non-string content', () => {
    expect(
      projectRecoveryHistory([
        { role: 'banana', content: 'x' } as unknown as Message,
      ]),
    ).toBeNull();
    expect(
      projectRecoveryHistory([
        { role: 'user', content: 42 } as unknown as Message,
      ]),
    ).toBeNull();
  });

  it.each([
    PHOTO,
    REMOTE,
    '{"type":"image_url","url":"https://example.test/media/123"}',
  ])('rejects media in tool arguments or duplicated in text: %s', (value) => {
    const image: Message = {
      role: 'user',
      content: 'photo',
      images: [PHOTO, REMOTE],
    };
    expect(
      projectRecoveryHistory([image, { role: 'assistant', content: value }]),
    ).toBeNull();
    expect(
      projectRecoveryHistory([
        image,
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'a',
              type: 'function',
              function: { name: 'test', arguments: JSON.stringify({ value }) },
            },
          ],
        },
        { role: 'tool', tool_call_id: 'a', content: 'ok' },
      ]),
    ).toBeNull();
  });

  it('serializes through the OpenAI-compatible provider with no image bytes', async () => {
    const input: Message[] = [
      { role: 'system', content: 'Be helpful.' },
      { role: 'user', content: 'Look at this.', images: [PHOTO, REMOTE] },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'describe', arguments: '{"source":"text"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call-1', content: 'text only' },
      { role: 'assistant', content: 'Text answer.' },
    ];
    const projected = projectRecoveryHistory(input);
    expect(projected).not.toBeNull();

    mocks.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
        }) + '\n',
        { headers: { 'content-type': 'application/x-ndjson' } },
      ),
    );
    const provider = makeProvider();
    await provider.chatStream('test', projected!, {
      onEvent: vi.fn(),
      onComplete: vi.fn(),
    });

    const body = mocks.fetch.mock.calls[0][1].body as {
      messages: Record<string, unknown>[];
    };
    const wire = JSON.stringify(body);
    expect(wire).not.toContain(PHOTO);
    expect(wire).not.toContain(REMOTE);
    expect(wire).not.toContain('image_url');
    expect(wire).not.toContain('providerData');
    expect(wire).not.toContain('raw');
    expect(body.messages[0]).toMatchObject({ role: 'system' });
    expect(body.messages[0].content).toMatch(/images are not available/i);
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: 'Look at this.',
    });
    expect(body.messages[2]).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'call-1',
          type: 'function',
          function: { name: 'describe', arguments: '{"source":"text"}' },
        },
      ],
    });
    expect(body.messages[3]).toEqual({
      role: 'tool',
      content: 'text only',
      tool_call_id: 'call-1',
    });
  });
});
