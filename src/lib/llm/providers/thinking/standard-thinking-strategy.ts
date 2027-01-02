import { BaseStreamingStrategy } from './base-streaming-strategy';
import type { ThinkingToken } from './types';
import type { ThinkingStartEvent } from '../../types/stream-events';

export class StandardThinkingStrategy extends BaseStreamingStrategy {
  /** Structured reasoning channel; inline tags in `content` are scanned separately. */
  protected extractThinkingContent(token: ThinkingToken): string {
    return typeof token.reasoning_content === 'string' ? token.reasoning_content : '';
  }

  protected getThinkingMode(): ThinkingStartEvent['mode'] {
    return undefined;
  }
}
