/**
 * The card an unreadable look-alike call becomes (#166, part of #161).
 *
 * On the prompt track the parser suppresses markup from the first call marker on.
 * When it also fails to read a call out of that text, suppressing it silently
 * would make the model's attempt disappear - the user sees an answer that stops
 * and no reason. This state says what happened and the one thing to change; the
 * card uses the existing `error` status, so the UI keeps one vocabulary.
 *
 * Pure, so the segment test can assert it the way `toolCardTiming.test.ts` asserts the
 * timing rules: no store, no handler.
 */

/**
 * Stable first line of a not-executed card's stored message. The card parses it
 * (see `parseNotExecutedError`) to show a localized non-execution summary with
 * the raw text collapsed, instead of rendering the stored message verbatim.
 */
export const NOT_EXECUTED_MARKER = 'chatless:not-executed';

export interface NotExecutedCardState {
  /** Best effort from the markup (`knowledge__search`); neutral when it names none. */
  server: string;
  tool: string;
  /** The model's own text, kept verbatim for the collapsed protocol details. */
  rawText: string;
  /**
   * The stored message: the marker, then the raw text. No summary and no
   * remedy here - the card localizes the summary at render time, so a card
   * stored in one locale reads correctly in another and never advises a
   * protocol the caller may already have requested.
   */
  errorMessage: string;
}

export function notExecutedCardState(rawText: string): NotExecutedCardState {
  const text = String(rawText || '');
  const named = /([A-Za-z][\w.-]*)__([\w.-]+)/.exec(text);
  return {
    server: named ? named[1] : '未知服务',
    tool: named ? named[2] : '工具调用',
    rawText: text,
    errorMessage: `${NOT_EXECUTED_MARKER}\n\n${text}`,
  };
}
