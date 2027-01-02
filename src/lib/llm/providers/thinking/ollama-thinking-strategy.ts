import { BaseStreamingStrategy } from './base-streaming-strategy';
import type { ThinkingToken } from './types';
import type { ThinkingStartEvent } from '../../types/stream-events';

export class OllamaThinkingStrategy extends BaseStreamingStrategy {
  /** Native Ollama reasoning channel; inline tags in `content` are scanned separately. */
  protected extractThinkingContent(token: ThinkingToken): string {
    return typeof token.thinking === 'string' ? token.thinking : '';
  }

  protected getThinkingMode(): ThinkingStartEvent['mode'] {
    return 'ollama';
  }
}
