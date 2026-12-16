import type { LlmMessage } from './BaseProvider';

/**
 * Identify common image formats in older conversations. Detection is
 * bounded to the first 16 base64 characters (12 bytes) - enough for RIFF/WEBP -
 * so a megabyte-scale payload is never decoded just to identify it.
 */
function sniffImageMime(base64: string): string | null {
  let head: string;
  try {
    head = atob(base64.slice(0, 16));
  } catch {
    // Shorter than a signature, or not base64 at all.
    return null;
  }
  const byte = (index: number) => head.charCodeAt(index);
  if (byte(0) === 0x89 && byte(1) === 0x50 && byte(2) === 0x4e && byte(3) === 0x47) {
    return 'image/png'; // 89 50 4E 47
  }
  if (byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff) {
    return 'image/jpeg'; // FF D8 FF
  }
  if (byte(0) === 0x47 && byte(1) === 0x49 && byte(2) === 0x46 && byte(3) === 0x38) {
    return 'image/gif'; // GIF8
  }
  if (
    byte(0) === 0x52 &&
    byte(1) === 0x49 &&
    byte(2) === 0x46 &&
    byte(3) === 0x46 &&
    byte(8) === 0x57 &&
    byte(9) === 0x45 &&
    byte(10) === 0x42 &&
    byte(11) === 0x50
  ) {
    return 'image/webp'; // RIFF .... WEBP
  }
  return null;
}

/**
 * One stored image reference as a wire URL: a data URL or an http(s) URL stays
 * as it is; a legacy bare base64 payload is wrapped once, here, with the mime
 * sniffed from its magic bytes. Anything unrecognized passes through untouched -
 * guessing a mime for it would only move the server-side rejection.
 */
export function toWireImage(image: string): string {
  if (/^data:/i.test(image) || /^https?:\/\//i.test(image)) return image;
  const mime = sniffImageMime(image);
  return mime ? `data:${mime};base64,${image}` : image;
}

/** Preserve provider-specific fields when replaying an assistant/tool turn. */
export function toOpenAIMessage(message: LlmMessage): Record<string, unknown> {
  const source = message as LlmMessage & { providerData?: Record<string, unknown>; raw?: unknown };
  const raw = source.raw && typeof source.raw === 'object' ? source.raw as Record<string, unknown> : {};
  const mapped: Record<string, unknown> = { role: message.role, content: message.content };
  if (message.images?.length) {
    mapped.content = [
      { type: 'text', text: message.content },
      ...message.images.map((url) => ({ type: 'image_url', image_url: { url: toWireImage(url) } })),
    ];
  }
  for (const key of ['reasoning_content', 'reasoning', 'thought_signature', 'thoughtSignature']) {
    const value = source.providerData?.[key] ?? raw[key];
    if (value !== undefined) mapped[key] = value;
  }
  if (message.role === 'tool') {
    if (message.tool_call_id) mapped.tool_call_id = message.tool_call_id;
    if (message.name) mapped.name = message.name;
  }
  if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    mapped.tool_calls = message.tool_calls.map((call) => ({
      id: call.id,
      type: call.type,
      function: { ...call.function },
    }));
  }
  return mapped;
}

/** Map display roles and tool results to Gemini's content/part protocol. */
export function toGeminiContent(message: LlmMessage): { role: string; parts: Record<string, unknown>[] } {
  if (message.role === 'tool') {
    let value: unknown = message.content;
    try { value = JSON.parse(message.content); } catch { /* Plain text tool output. */ }
    const response = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : { result: value };
    return { role: 'user', parts: [{ functionResponse: { name: message.name, response } }] };
  }
  const parts: Record<string, unknown>[] = message.content ? [{ text: message.content }] : [];
  for (const image of message.images || []) {
    const match = /^data:([^;]+);base64,(.+)$/s.exec(toWireImage(image));
    if (!match) throw new Error('Gemini image input must be a base64 data URL');
    parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
  }
  for (const call of message.tool_calls || []) {
    const signature = (call.providerData as Record<string, unknown> | undefined)?.thoughtSignature;
    parts.push({
      functionCall: { name: call.function.name, args: JSON.parse(call.function.arguments) },
      ...(signature ? { thoughtSignature: signature } : {}),
    });
  }
  return { role: message.role === 'assistant' ? 'model' : 'user', parts };
}
