import { BaseStreamingStrategy } from './base-streaming-strategy';
import type { ThinkingToken } from './types';
import type { ThinkingStartEvent } from '../../types/stream-events';

export class DeepSeekReasoningStrategy extends BaseStreamingStrategy {
  constructor() {
    super([{ open: '<reasoning>', close: '</reasoning>' }, { open: '<think>', close: '</think>' }]);
  }

  /** Structured reasoning channel; inline tags in `content` are scanned separately. */
  protected extractThinkingContent(token: ThinkingToken): string {
    return typeof token.reasoning_content === 'string' ? token.reasoning_content : '';
  }

  protected getThinkingMode(): ThinkingStartEvent['mode'] {
    return 'deepseek';
  }
}
