/**
 * Safe, categorized failures for the `native_web_search` boundary.
 *
 * The Rust command returns unstructured `String` errors that can embed
 * provider error bodies, reqwest text (which may carry URLs), and other
 * response data. Only the category, provider and elapsed time cross this
 * boundary; raw error text is used to classify and then discarded, so a
 * query, URL, key or response body never reaches the pipeline, logs, or
 * the model. `fetch` and `download` do not use this module.
 */

import { listAllProviders } from './registry';

export type WebSearchFailureCategory =
  | 'credentials'
  | 'invalid_input'
  | 'timeout'
  | 'cancelled'
  | 'rate_limited'
  | 'upstream_unavailable'
  | 'malformed_response'
  | 'unknown';

export class WebSearchError extends Error {
  readonly category: WebSearchFailureCategory;
  readonly provider: string;

  constructor(
    category: WebSearchFailureCategory,
    provider: string,
    elapsedMs: number,
  ) {
    provider = listAllProviders().find((id) => id === provider) ?? 'unknown';
    super(
      `WEB_SEARCH_${category.toUpperCase()}: provider=${provider} elapsedMs=${Math.max(0, Math.round(elapsedMs))}`,
    );
    this.name = 'WebSearchError';
    this.category = category;
    this.provider = provider;
  }
}

export function elapsedSince(startMs: number): number {
  return Math.max(0, Math.round(Date.now() - startMs));
}

export function webSearchCredentialsError(
  provider: string,
  elapsedMs: number,
): WebSearchError {
  const error = new WebSearchError('credentials', provider, elapsedMs);
  error.message = `WEB_SEARCH_CREDENTIALS_MISSING: provider=${error.provider} elapsedMs=${Math.max(0, Math.round(elapsedMs))}`;
  return error;
}

export function webSearchInvalidInputError(
  field: 'query',
  provider: string,
  elapsedMs: number,
): WebSearchError {
  const error = new WebSearchError('invalid_input', provider, elapsedMs);
  error.message = `WEB_SEARCH_INVALID_INPUT: missing required argument: ${field} (provider=${error.provider}, elapsedMs=${Math.max(0, Math.round(elapsedMs))})`;
  return error;
}

function rawText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return `${error.name} ${error.message}`;
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return '';
}

function httpStatus(text: string): number | undefined {
  const labelled = /\b(?:HTTP|status)\s*[:=]?\s*([1-5]\d{2})\b/i.exec(text);
  return labelled ? Number(labelled[1]) : undefined;
}

export function classifyWebSearchInvokeError(
  error: unknown,
  provider: string,
  elapsedMs: number,
): WebSearchError {
  // Never treat URL fragments, response bodies or elapsed time as evidence.
  const text = rawText(error)
    .slice(0, 512)
    .split(/https?:\/\/|body_head=|\):/i, 1)[0];
  let category: WebSearchFailureCategory = 'unknown';
  if (error instanceof Error && error.name === 'AbortError') {
    category = 'cancelled';
  } else if (/\b(cancel(?:led)?|aborted?)\b/i.test(text)) {
    category = 'cancelled';
  } else if (/\b(timed?\s*out|timeout|deadline)\b/i.test(text)) {
    category = 'timeout';
  } else {
    const status = httpStatus(text);
    if (status === 429) category = 'rate_limited';
    else if (status !== undefined && status >= 500)
      category = 'upstream_unavailable';
    else if (status === 401 || status === 403) category = 'credentials';
    else if (
      /invalid\s+json|malformed|invalid\s+response|unexpected\s+response|deseriali[sz]|parse\s+error/i.test(
        text,
      )
    ) {
      category = 'malformed_response';
    } else if (
      /credential|api\s*key|unauthori[sz]ed|missing.*required/i.test(text)
    ) {
      category = 'credentials';
    } else if (
      /unsupported.*provider|invalid.*(provider|request|url|query)|missing.*required/i.test(
        text,
      )
    ) {
      category = 'invalid_input';
    }
  }
  return new WebSearchError(category, provider, elapsedMs);
}

export type WebSearchResultShape =
  | { ok: true; results: unknown[] }
  | { ok: false; error: WebSearchError };

/**
 * A successful native call must resolve to an array of result objects with a
 * string `url` (the Rust `WebSearchResult` shape). Anything else is malformed,
 * not a success. An empty array is a legitimate success, not an error.
 */
export function classifyWebSearchResult(
  result: unknown,
  provider: string,
  elapsedMs: number,
): WebSearchResultShape {
  if (!Array.isArray(result)) {
    return {
      ok: false,
      error: new WebSearchError('malformed_response', provider, elapsedMs),
    };
  }
  for (const entry of result) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof (entry as { url?: unknown }).url !== 'string'
    ) {
      return {
        ok: false,
        error: new WebSearchError('malformed_response', provider, elapsedMs),
      };
    }
  }
  return { ok: true, results: result };
}
