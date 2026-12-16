/**
 * #288: the composer used to strip the `data:` prefix before storing an attached
 * image, so chat completions received a bare base64 string as `image_url.url`
 * (which the server rejects), Gemini threw on every stored image, and the
 * Responses provider dropped images entirely.
 *
 * These tests drive each provider's real request body through the same transport
 * seam as `requestBodyExcludesAppOptions.test.ts` and assert the wire shape for
 * the three shapes an image reference can hold: a fresh data URL, a legacy bare
 * base64 payload, and an http(s) URL. The transport is mocked - nothing leaves
 * the test - but the body asserted is the one the provider handed it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleAIProvider } from '../GoogleAIProvider';
import { OllamaProvider } from '../OllamaProvider';
import { OpenAICompatibleProvider } from '../OpenAICompatibleProvider';
import { OpenAIProvider } from '../OpenAIProvider';
import { OpenAIResponsesProvider } from '../OpenAIResponsesProvider';

const mocks = vi.hoisted(() => ({
  tauriFetch: vi.fn(),
  browserFetch: vi.fn(),
}));
vi.mock('@/lib/request', () => ({ tauriFetch: mocks.tauriFetch }));
// Pin the browser transport, as in requestBodyExcludesAppOptions.test.ts: it
// takes the same body the Tauri path takes, and `fetch` is observable below.
vi.mock('@/lib/provider/browser-fallback-utils', () => ({
  shouldUseBrowserRequest: async () => true,
}));

/** Small fixtures for wire encoding, not image decoding. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;

function rejected(): Response {
  return new Response(JSON.stringify({ error: 'stopped by the test' }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
}

/** The body the provider handed to its transport, whichever transport it used. */
async function bodyFor(make: () => any, images: string[], role = 'user') {
  const provider = make();
  vi.spyOn(provider, 'getApiKey').mockResolvedValue('fixture');
  await provider
    .chatStream(
      'fixture-model',
      [{ role, content: 'look', images }],
      { onEvent: () => {}, onError: () => {} },
      {},
    )
    .catch(() => {});

  const call =
    mocks.tauriFetch.mock.calls[0] ?? mocks.browserFetch.mock.calls[0];
  if (!call) throw new Error('the provider sent no request');
  const sent = call[1].body;
  return typeof sent === 'string' ? JSON.parse(sent) : sent;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tauriFetch.mockResolvedValue(rejected());
  mocks.browserFetch.mockResolvedValue(rejected());
  vi.stubGlobal('fetch', mocks.browserFetch);
});

describe.each([
  [
    'OpenAI-compatible',
    () => new OpenAICompatibleProvider('https://example.test/v1'),
  ],
  ['OpenAI', () => new OpenAIProvider('https://example.test/v1')],
])('%s chat-completions image wire', (_name, make) => {
  it('wraps a legacy bare payload and keeps a data URL, in order', async () => {
    const body = await bodyFor(make, [PNG_BASE64, PNG_DATA_URL]);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'look' },
      {
        type: 'image_url',
        image_url: { url: `data:image/png;base64,${PNG_BASE64}` },
      },
      { type: 'image_url', image_url: { url: PNG_DATA_URL } },
    ]);
  });

  it('keeps an http(s) image URL as-is', async () => {
    const body = await bodyFor(make, ['https://example.test/cat.png']);
    expect(body.messages[0].content[1].image_url.url).toBe(
      'https://example.test/cat.png',
    );
  });

  it('sends a text-only turn as a plain string', async () => {
    const body = await bodyFor(make, []);
    expect(body.messages[0].content).toBe('look');
  });
});

describe('OpenAI Responses input_image wire', () => {
  it('carries a user image as input_image with a string image_url', async () => {
    const body = await bodyFor(
      () => new OpenAIResponsesProvider('https://example.test/v1'),
      [PNG_BASE64],
    );
    const parts = body.input[0].content;
    expect(parts[0]).toEqual({ type: 'input_text', text: 'look' });
    // The Responses protocol spells the URL as a string - the chat-completions
    // `{ url }` object is not accepted here.
    expect(parts[1]).toEqual({
      type: 'input_image',
      image_url: `data:image/png;base64,${PNG_BASE64}`,
    });
    expect(typeof parts[1].image_url).toBe('string');
  });

  it('does not replay assistant images as user input', async () => {
    const body = await bodyFor(
      () => new OpenAIResponsesProvider('https://example.test/v1'),
      [PNG_DATA_URL],
      'assistant',
    );
    expect(body.input[0].content).toEqual([
      { type: 'input_text', text: 'look' },
    ]);
  });

  it('keeps a text-only turn as a single input_text part', async () => {
    const body = await bodyFor(
      () => new OpenAIResponsesProvider('https://example.test/v1'),
      [],
    );
    expect(body.input[0].content).toEqual([
      { type: 'input_text', text: 'look' },
    ]);
  });
});

describe('Ollama base64 image wire', () => {
  it('strips the data URL prefix a fresh composer stores', async () => {
    const body = await bodyFor(
      () => new OllamaProvider('http://localhost:11434'),
      [PNG_DATA_URL],
    );
    // Ollama's `images` field is bare base64; the prefix is not part of it.
    expect(body.messages[0].images).toEqual([PNG_BASE64]);
  });

  it('passes a legacy bare payload through untouched', async () => {
    const body = await bodyFor(
      () => new OllamaProvider('http://localhost:11434'),
      [PNG_BASE64],
    );
    expect(body.messages[0].images).toEqual([PNG_BASE64]);
  });
});

describe('Google AI inlineData image wire', () => {
  it('carries a legacy bare payload as inlineData with the sniffed mime', async () => {
    const body = await bodyFor(
      () => new GoogleAIProvider('https://example.test/v1beta', 'fixture'),
      [JPEG_BASE64],
    );
    expect(body.contents[0].parts).toEqual([
      { text: 'look' },
      { inlineData: { mimeType: 'image/jpeg', data: JPEG_BASE64 } },
    ]);
  });

  it('keeps the data URL path', async () => {
    const body = await bodyFor(
      () => new GoogleAIProvider('https://example.test/v1beta', 'fixture'),
      [PNG_DATA_URL],
    );
    expect(body.contents[0].parts[1]).toEqual({
      inlineData: { mimeType: 'image/png', data: PNG_BASE64 },
    });
  });
});
