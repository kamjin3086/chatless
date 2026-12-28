/**
 * A stream that ended without the endpoint ever confirming completion.
 *
 * `finish_reason` or `[DONE]` are completion markers; a transport close
 * without either means the connection dropped mid-answer (proxy timeout,
 * server crash, idle kill). The runner retries transient remote disconnects
 * at the current uncommitted model step, so this travels as a typed error the
 * runner can recognize: a silent completion would let a partial draft -
 * including a half-delivered tool call - commit as the final answer.
 *
 * Code-based so it survives a bundled/proxied copy of this module; the
 * message is never the discriminator.
 */
export class StreamTruncatedError extends Error {
  readonly code = 'STREAM_TRUNCATED';

  constructor(detail: string) {
    super(`Stream ended before a completion marker: ${detail}`);
    this.name = 'StreamTruncatedError';
  }
}

export function isStreamTruncated(
  error: unknown,
): error is StreamTruncatedError {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof StreamTruncatedError) return true;
  return (error as { code?: unknown }).code === 'STREAM_TRUNCATED';
}
