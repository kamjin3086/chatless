import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * #214: memoized messages ignore callback identity, so a retry button mounted
 * before the model selection hydrates keeps a stale onRetry closure. This
 * returns one stable function that dispatches to the latest committed handler
 * (ref refreshed in a layout effect) and forwards its result.
 */
export function useStableRetryDispatch<Result>(
  onRetryMessage: ((messageId: string) => Result) | undefined,
): (messageId: string) => Result | undefined {
  const latestHandler = useRef(onRetryMessage);
  useLayoutEffect(() => {
    latestHandler.current = onRetryMessage;
  });
  return useCallback(
    (messageId: string) => latestHandler.current?.(messageId),
    [],
  );
}
