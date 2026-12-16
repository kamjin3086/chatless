import { describe, expect, it } from 'vitest';
import { toGeminiContent, toOpenAIMessage } from '../messageMapping';

/**
 * #288 fixtures: one tiny real image per signature the composer can produce.
 * Conversations saved before the fix hold the bare base64 payload (the composer
 * stripped the `data:` prefix before storing); fresh ones hold the full data URL.
 */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==';
const GIF_BASE64 =
  'R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
const WEBP_BASE64 = 'UklGRg8AAABXRUJQVlA4IAMAAACdASo=';
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;

describe('provider message mapping', () => {
  it('keeps Gemini assistant role and tool-call text', () => {
    expect(toGeminiContent({ role: 'assistant', content: 'answer' })).toEqual({
      role: 'model',
      parts: [{ text: 'answer' }],
    });
    expect(
      toGeminiContent({
        role: 'assistant',
        content: 'Checking.',
        tool_calls: [
          {
            id: 'a',
            type: 'function',
            function: { name: 'fs__read', arguments: '{"path":"a"}' },
            providerData: { thoughtSignature: 'signed' },
          },
        ],
      }),
    ).toEqual({
      role: 'model',
      parts: [
        { text: 'Checking.' },
        {
          functionCall: { name: 'fs__read', args: { path: 'a' } },
          thoughtSignature: 'signed',
        },
      ],
    });
  });

  it.each(['plain text', 'null', '[1,2]', 'false'])(
    'wraps non-object Gemini tool output: %s',
    (content) => {
      const result = toGeminiContent({
        role: 'tool',
        name: 'fs__read',
        content,
      });
      expect((result.parts[0].functionResponse as any).response).toHaveProperty(
        'result',
      );
    },
  );

  it('preserves images in both protocols', () => {
    const message = {
      role: 'user',
      content: 'describe',
      images: ['data:image/png;base64,YQ=='],
    };
    expect(toGeminiContent(message).parts[1]).toEqual({
      inlineData: { mimeType: 'image/png', data: 'YQ==' },
    });
    expect((toOpenAIMessage(message).content as any[])[1].image_url.url).toBe(
      message.images[0],
    );
  });

  it('wraps a legacy bare payload at the OpenAI boundary with the sniffed mime', () => {
    const wrap = (image: string) =>
      (
        toOpenAIMessage({
          role: 'user',
          content: 'look',
          images: [image],
        }).content as any[]
      )[1].image_url.url;

    expect(wrap(PNG_BASE64)).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(wrap(JPEG_BASE64)).toBe(`data:image/jpeg;base64,${JPEG_BASE64}`);
    expect(wrap(GIF_BASE64)).toBe(`data:image/gif;base64,${GIF_BASE64}`);
    expect(wrap(WEBP_BASE64)).toBe(`data:image/webp;base64,${WEBP_BASE64}`);
  });

  it('keeps a fresh data URL and an http(s) URL byte-for-byte', () => {
    const wrap = (image: string) =>
      (
        toOpenAIMessage({
          role: 'user',
          content: 'look',
          images: [image],
        }).content as any[]
      )[1].image_url.url;

    expect(wrap(PNG_DATA_URL)).toBe(PNG_DATA_URL);
    const remote = 'https://example.test/cat.png';
    expect(wrap(remote)).toBe(remote);
  });

  it('keeps attachment order across mixed shapes', () => {
    const content = toOpenAIMessage({
      role: 'user',
      content: 'look',
      images: [PNG_DATA_URL, JPEG_BASE64, 'https://example.test/cat.png'],
    }).content as any[];
    expect(
      content
        .filter((part) => part.type === 'image_url')
        .map((part) => part.image_url.url),
    ).toEqual([
      PNG_DATA_URL,
      `data:image/jpeg;base64,${JPEG_BASE64}`,
      'https://example.test/cat.png',
    ]);
  });

  it('leaves a text-only message a plain string', () => {
    expect(toOpenAIMessage({ role: 'user', content: 'hello' }).content).toBe(
      'hello',
    );
  });

  it('passes through a payload it cannot recognize instead of guessing', () => {
    const unknown = Buffer.from('not-an-image').toString('base64url');
    const mapped = toOpenAIMessage({
      role: 'user',
      content: 'look',
      images: [unknown],
    });
    expect((mapped.content as any[])[1].image_url.url).toBe(unknown);
  });

  it('detects from a bounded header, not the whole payload', () => {
    // The first 64 characters are a real PNG signature; the tail is not decodable
    // base64 at all. A detector that decoded the whole string would throw here and
    // miss the image - the wire only needs the magic bytes, however large the
    // payload is.
    const corrupted = `${PNG_BASE64.slice(0, 64)}${'!'.repeat(64)}`;
    const mapped = toOpenAIMessage({
      role: 'user',
      content: 'look',
      images: [corrupted],
    });
    expect((mapped.content as any[])[1].image_url.url).toBe(
      `data:image/png;base64,${corrupted}`,
    );
  });

  it('derives Gemini inlineData from a legacy bare payload', () => {
    expect(
      toGeminiContent({
        role: 'user',
        content: 'look',
        images: [WEBP_BASE64],
      }).parts[1],
    ).toEqual({
      inlineData: { mimeType: 'image/webp', data: WEBP_BASE64 },
    });
  });

  it('still rejects an http(s) URL for Gemini - inlineData cannot carry one', () => {
    expect(() =>
      toGeminiContent({
        role: 'user',
        content: 'look',
        images: ['https://example.test/cat.png'],
      }),
    ).toThrow();
  });

  it('replays reasoning at message level without overwriting tool protocol fields', () => {
    const result = toOpenAIMessage({
      role: 'assistant',
      content: '',
      providerData: { reasoning_content: 'reasoning' },
      tool_calls: [
        {
          id: 'actual',
          type: 'function',
          function: { name: 'fs__read', arguments: '{}' },
          providerData: { id: 'wrong', reasoning_content: 'reasoning' },
        },
      ],
    });
    expect(result.reasoning_content).toBe('reasoning');
    expect(result.tool_calls).toEqual([
      {
        id: 'actual',
        type: 'function',
        function: { name: 'fs__read', arguments: '{}' },
      },
    ]);
  });
});
