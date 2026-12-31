import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OllamaProvider } from '../OllamaProvider';

// A local HTTP server answers /api/chat in Ollama's wire format. Only the Tauri
// request wrapper is replaced, with plain fetch.
vi.mock('@/lib/request', () => ({
  tauriFetch: (url: string, init: any) =>
    fetch(url, {
      method: init.method,
      headers: init.headers,
      body: JSON.stringify(init.body),
    }),
}));

let server: Server | undefined;
afterEach(() => server?.close());

async function run(
  messages: { thinking?: string; content: string }[],
  last = '',
) {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    for (const m of messages)
      res.write(
        JSON.stringify({ message: { role: 'assistant', ...m }, done: false }) +
          '\n',
      );
    res.end(
      JSON.stringify({
        message: { role: 'assistant', content: last },
        done: true,
        done_reason: 'stop',
      }) + '\n',
    );
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const events: any[] = [];
  const onComplete = vi.fn();
  const onError = vi.fn();
  await new OllamaProvider(`http://127.0.0.1:${port}`).chatStream(
    'm',
    [{ role: 'user', content: 'hi' }],
    { onEvent: (e) => events.push(e), onComplete, onError },
  );
  const text = (type: string) =>
    events
      .filter((e) => e.type === type)
      .map((e) => e.content)
      .join('');
  if (process.env.SHOW)
    console.info({
      events: events.map((e) => e.type),
      completed: onComplete.mock.calls.length > 0,
      errors: onError.mock.calls.length,
    });
  expect(onError).not.toHaveBeenCalled();
  expect(onComplete).toHaveBeenCalled();
  return { answer: text('content_token'), thinking: text('thinking_token') };
}

describe('Ollama NDJSON stream', () => {
  it('delivers the answer', async () => {
    const { answer } = await run([
      { content: 'Hello' },
      { content: ' there.' },
    ]);
    expect(answer).toBe('Hello there.');
  });

  it('delivers native thinking apart from the answer', async () => {
    const result = await run([
      { thinking: 'Greet them.', content: '' },
      { content: 'Hello there.' },
    ]);
    expect(result).toEqual({ answer: 'Hello there.', thinking: 'Greet them.' });
  });

  it('keeps text carried by the final done line', async () => {
    const { answer } = await run([{ content: 'Hello' }], ' there.');
    expect(answer).toBe('Hello there.');
  });
});
