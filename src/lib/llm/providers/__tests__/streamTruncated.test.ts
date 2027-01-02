import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleProvider } from '../OpenAICompatibleProvider';

/**
 * A stream that ends without the endpoint ever confirming completion must not
 * be reported as a successful answer: the run would commit a partial draft
 * (and a half-delivered tool call) instead of letting the runner retry the
 * step. Endpoints that do confirm completion - `finish_reason` without
 * `[DONE]`, or `[DONE]` alone - keep completing normally.
 */

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.fetch }));
vi.mock('@/lib/sse-client', () => ({
  SSEClient: class {
    startConnection = mocks.connect;
    stopConnection = vi.fn();
  },
}));

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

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

async function runStream(
  contentType: string,
  body: string,
  cb: Record<string, unknown> = {},
) {
  mocks.fetch.mockResolvedValue(
    new Response(body, { headers: { 'content-type': contentType } }),
  );
  const provider = makeProvider();
  const onEvent = vi.fn(),
    onError = vi.fn(),
    onComplete = vi.fn();
  await provider.chatStream('test', [], {
    onEvent,
    onError,
    onComplete,
    ...cb,
  });
  return { onEvent, onError, onComplete };
}

describe('OpenAI-compatible premature stream end', () => {
  it.each(['application/x-ndjson', 'text/event-stream'])(
    'reports the endpoint finish reason without the frame (%s)',
    async (type) => {
      const onFinishReason = vi.fn();
      const frame = delta({ reasoning_content: 'private' }, 'stop');
      await runStream(
        type,
        type === 'text/event-stream' ? sseBody([frame]) : frame + '\n',
        { onFinishReason },
      );
      expect(onFinishReason).toHaveBeenCalledWith('stop');
    },
  );
  it.each(['application/x-ndjson', 'text/event-stream'])(
    'fails a stream that ends after content with no completion marker (%s)',
    async (contentType) => {
      const frames = [delta({ content: 'part1' }), delta({ content: 'part2' })];
      const body =
        contentType === 'text/event-stream'
          ? sseBody(frames)
          : frames.join('\n') + '\n';
      const { onEvent, onError, onComplete } = await runStream(
        contentType,
        body,
      );
      expect(onError).toHaveBeenCalledOnce();
      expect((onError.mock.calls[0][0] as any).code).toBe('STREAM_TRUNCATED');
      expect(onComplete).not.toHaveBeenCalled();
      // The partial output was still delivered before the connection ended.
      expect(onEvent).toHaveBeenCalled();
    },
  );

  it('still completes an endpoint that confirms with finish_reason and no [DONE]', async () => {
    // Legitimate no-DONE endpoint: `finish_reason` is a completion marker.
    const body = delta({ content: 'hi' }) + '\n' + delta({}, 'stop') + '\n';
    const { onError, onComplete } = await runStream(
      'application/x-ndjson',
      body,
    );
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it('tags EOF with pending tool calls as a truncated stream', async () => {
    const body =
      delta({
        tool_calls: [
          {
            index: 0,
            id: 'a',
            function: { name: 'fs__write', arguments: '{"path":' },
          },
        ],
      }) + '\n';
    const { onError, onComplete } = await runStream(
      'application/x-ndjson',
      body,
    );
    expect(onError).toHaveBeenCalledOnce();
    expect((onError.mock.calls[0][0] as any).code).toBe('STREAM_TRUNCATED');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('does not swallow an error raised while delivering events', async () => {
    // A consumer callback that throws used to be caught by the per-line
    // "ignore parse error" catch: the stream continued and completed as if
    // nothing happened.
    const body = delta({ content: 'hi' }) + '\n' + delta({}, 'stop') + '\n';
    mocks.fetch.mockResolvedValue(
      new Response(body, {
        headers: { 'content-type': 'application/x-ndjson' },
      }),
    );
    const provider = makeProvider();
    const onError = vi.fn(),
      onComplete = vi.fn();
    await provider.chatStream('test', [], {
      onEvent: () => {
        throw new Error('consumer exploded');
      },
      onError,
      onComplete,
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(String(onError.mock.calls[0][0].message)).toContain(
      'consumer exploded',
    );
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('keeps an empty stream a completion, not a truncation', async () => {
    // The runner owns empty-answer semantics; an empty body stays a
    // completion so the existing empty-step guard remains the discriminator.
    const { onError, onComplete } = await runStream('application/x-ndjson', '');
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps the turn-boundary cut a completion', async () => {
    // The client cancels the upstream reader at the model's own end-of-turn
    // token; that cancel is deliberate and must not read as a truncation.
    const body =
      delta({ content: 'answer<|im_end|>\n<|im_start|>user\nsecret' }) + '\n';
    const { onEvent, onError, onComplete } = await runStream(
      'application/x-ndjson',
      body,
    );
    expect(onComplete).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(JSON.stringify(onEvent.mock.calls)).not.toContain('secret');
  });

  it('tags a fallback SSE transport close without a completion marker', async () => {
    mocks.fetch.mockRejectedValue(new Error('no tauri transport'));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('no browser transport')),
    );
    mocks.connect.mockImplementation(async (_config, cb) => {
      cb.onData(delta({ content: 'part' }));
      cb.onClose();
    });
    const provider = makeProvider();
    const onEvent = vi.fn(),
      onError = vi.fn(),
      onComplete = vi.fn();
    await provider.chatStream('test', [], {
      onEvent,
      onError,
      onComplete,
    } as any);
    expect(onError).toHaveBeenCalledOnce();
    expect((onError.mock.calls[0][0] as any).code).toBe('STREAM_TRUNCATED');
    expect(onComplete).not.toHaveBeenCalled();
  });
});
