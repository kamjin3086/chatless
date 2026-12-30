import { translate } from '@/i18n';
import { formatSendError } from '@/lib/chat/showSendErrorToast';
import { useLocaleStore } from '@/store/localeStore';

export type TurnErrorDescription = {
  /** The readable headline shown as the message body. */
  summary: string;
  /** The actionable line that goes with the headline; `null` when the body is
   *  the original text itself, which needs no second line. */
  detail: string | null;
  /** The untouched original, kept behind a disclosure; `null` when the summary
   *  is already the human-readable text itself. */
  raw: string | null;
};

/** A bare technical code: nothing but code characters, no prose a user could read. */
const BARE_CODE = /^[A-Z0-9_.\-:\s]+$/;

// An errored body is not always an error string: when a stream dies after
// producing output, the orchestrator persists the partial answer with
// status 'error' (src/lib/chat/stream/StreamOrchestrator.ts). Only map text
// that really looks like an error - short text, or a match in its leading
// characters - so a half-written answer about rate limits or domain names
// survives instead of being replaced by a canned line.
const SHORT_ERROR_MAX = 400;
const ERROR_HEAD_CHARS = 120;

/**
 * Map a raw turn error with the same classifier the send-failure toast uses
 * (`formatSendError`), so the message card and the toast cannot disagree about
 * one failure.
 *
 * What that classifier cannot express stays here: a bare technical code gets the
 * generic failure line with the code kept as `raw`; text it does not recognize
 * passes through as-is (the provider's own prose beats a generic line); and
 * `raw` stays the untouched original whenever a classified line replaces it.
 */
export function describeTurnError(raw: string): TurnErrorDescription {
  const text = String(raw ?? '');
  const trimmed = text.trim();
  // The locale the same way the toast module reads it.
  const { locale } = useLocaleStore.getState();

  if (!trimmed) {
    return {
      summary: translate(locale, 'chatSendError.generic.title'),
      detail: translate(locale, 'chatSendError.generic.description'),
      raw: null,
    };
  }
  // A status mentioned in an explanation is not itself the transport error.
  // Preserve prose even when the stream stopped before the short-body cutoff.
  if (
    /\b(?:HTTP\s+)?[45]\d\d\s*(?:means?\b|indicates?\b|refers to\b|表示|代表|意味着|是指)/i.test(
      trimmed,
    )
  ) {
    return { summary: text, detail: null, raw: null };
  }

  // A long body maps only when its first characters already look like an
  // error; otherwise it is a partial answer and passes through intact.
  if (
    trimmed.length > SHORT_ERROR_MAX &&
    !formatSendError(trimmed.slice(0, ERROR_HEAD_CHARS), locale).recognized
  ) {
    return { summary: text, detail: null, raw: null };
  }

  const info = formatSendError(text, locale);
  // Only fall back to the generic headline for an unknown technical code.
  if (!info.recognized && !BARE_CODE.test(trimmed))
    return { summary: text, detail: null, raw: null };
  return { summary: info.title, detail: info.description, raw: text };
}
