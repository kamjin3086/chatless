import { InlineThinkingScanner, type InlineTagPair } from './content-parser';
import type { ThinkingModeStrategy, ThinkingToken, ProcessedOutput } from './types';
import type { StreamEvent, ThinkingStartEvent } from '../../types/stream-events';
import { createStreamEvent } from '../../types/stream-events';

/** Separate model channels only. Textual instructions are ordinary content here. */
export abstract class BaseStreamingStrategy implements ThinkingModeStrategy {
  private thinking = false;
  private readonly scanner: InlineThinkingScanner;

  constructor(tags: InlineTagPair[] = [{ open: '<think>', close: '</think>' }]) {
    this.scanner = new InlineThinkingScanner(tags);
  }

  protected abstract extractThinkingContent(token: ThinkingToken): string;
  protected abstract getThinkingMode(): ThinkingStartEvent['mode'];

  processToken(token: ThinkingToken): ProcessedOutput {
    const events: StreamEvent[] = [];
    const reasoning = this.extractThinkingContent(token);
    if (reasoning) events.push(...this.processThinkingStream(reasoning));
    const segments = this.scanner.feed(token.content ?? '');
    if (token.done) segments.push(...this.scanner.flush());
    for (const {kind, text} of segments) {
      events.push(...(kind === 'thinking' ? this.processThinkingStream(text) : this.processContentStream(text)));
    }
    if (token.done) events.push(...this.finalize());
    return {events, isComplete: !!token.done};
  }

  protected processThinkingStream(content: string): StreamEvent[] {
    if (!content) return [];
    const events: StreamEvent[] = [];
    if (!this.thinking) events.push(createStreamEvent.thinkingStart(this.getThinkingMode()));
    this.thinking = true;
    events.push(createStreamEvent.thinkingToken(content));
    return events;
  }

  protected processContentStream(content: string): StreamEvent[] {
    const events: StreamEvent[] = [];
    if (this.thinking) events.push(createStreamEvent.thinkingEnd());
    this.thinking = false;
    if (content) events.push(createStreamEvent.contentToken(content));
    return events;
  }

  protected finalize(): StreamEvent[] {
    return [...this.processContentStream(''), createStreamEvent.streamComplete()];
  }

  reset(): void {
    this.scanner.reset();
    this.thinking = false;
  }
}
