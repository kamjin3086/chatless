import type { ConversationEvent } from './ConversationEventLog';
import { outputState } from './taskLedger';

export const RESULT_INLINE_LIMIT = 16000;
export const MIN_RESULT_BUDGET = 512;
export const READ_RESULT_MESSAGE =
  'The full tool result was saved. Use tool_result__read for more of it.';

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Slice by index without splitting a surrogate pair.
 *
 * Cutting a pair leaves a lone surrogate in the string.  Once serialized into a
 * request body that becomes a `\udXXX` escape the provider cannot encode, and
 * real endpoints reject the whole request with HTTP 400 ("chat template
 * rejected the request").  Emoji in file names and tool output are common far
 * below the preview boundary, so every slice that feeds the model must be
 * pair-aware.
 */
export function safeSlice(text: string, start: number, end?: number): string {
  let from = Math.max(0, Math.floor(start));
  let to = Math.min(text.length, Math.floor(end ?? text.length));
  if (from > 0 && from < text.length && isLowSurrogate(text.charCodeAt(from)))
    from -= 1;
  if (to > 0 && to < text.length && isLowSurrogate(text.charCodeAt(to)))
    to -= 1;
  if (to < from) return '';
  return text.slice(from, to);
}

// Measure the actual envelope, not just the unescaped text. The event store
// serializes once; the model request serializes the message content again.
function fit<T>(
  size: number,
  limit: number,
  build: (n: number) => T,
  wire: boolean,
): T {
  const fits = (value: T) => {
    const json = JSON.stringify(value, null, wire ? 2 : 0);
    return (wire ? JSON.stringify(json) : json).length <= limit;
  };
  const whole = build(size);
  if (fits(whole)) return whole;
  let low = 0,
    high = size;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(build(mid))) low = mid;
    else high = mid;
  }
  return build(low);
}

type Page = {
  ok: true;
  attachmentId: string;
  offset: number;
  text: string;
  nextOffset?: number;
  complete: boolean;
};
export function fitResultPage(page: Page, wireLimit?: number) {
  return fit(
    page.text.length,
    wireLimit ?? RESULT_INLINE_LIMIT,
    (n) => {
      if (n === page.text.length) return page;
      const text = safeSlice(page.text, 0, n);
      return {
        ...page,
        text,
        complete: false,
        nextOffset: page.offset + text.length,
      };
    },
    wireLimit !== undefined,
  );
}

export function resultForModel(
  event: Extract<ConversationEvent, { type: 'tool_call_output' }>,
  limit: number,
) {
  const raw = event.output;
  if (!raw || typeof raw !== 'object') return raw;
  const value = raw as Record<string, unknown>;
  if (
    event.server === 'tool_result' &&
    event.tool === 'read' &&
    value.ok === true &&
    typeof value.text === 'string' &&
    typeof value.offset === 'number' &&
    typeof value.complete === 'boolean' &&
    typeof value.attachmentId === 'string'
  )
    return fitResultPage(raw as Page, limit);
  // Older envelopes used ok:true for the file write, even on execution errors.
  if (
    !value.truncated ||
    typeof value.attachmentId !== 'string' ||
    typeof value.preview !== 'string' ||
    value.message !== READ_RESULT_MESSAGE
  )
    return raw;
  const preview = value.preview;
  const envelope = {
    stored: true,
    truncated: true,
    resultStatus: outputState(event),
    attachmentId: value.attachmentId,
    totalChars: value.totalChars,
    message: READ_RESULT_MESSAGE,
  };
  return fit(
    preview.length,
    limit,
    (n) => {
      if (n === preview.length) return { ...envelope, preview };
      if (!n) return envelope;
      const half = Math.floor(n / 2);
      return {
        ...envelope,
        preview:
          safeSlice(preview, 0, half) +
          '\n[…]\n' +
          safeSlice(preview, preview.length - half),
      };
    },
    true,
  );
}
