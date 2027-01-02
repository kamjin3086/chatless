import { createStreamEvent, type StreamEvent } from '@/lib/llm/types/stream-events';
import { decodeTextCall, type ToolCatalog } from './decodeTextCall';
import { type Span, ToolSpans } from './toolSpans';

function canonicalKey(value: unknown): string {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}

/** The sole executable text decoder. One instance per prompt-track response. */
export class ToolChannelParser {
  private readonly spans = new ToolSpans();
  private readonly seen = new Set<string>();
  private finished = false;
  duplicates = 0;

  constructor(private readonly catalog: ToolCatalog = []) {}

  rewriteEvents(events: StreamEvent[]): StreamEvent[] {
    const out: StreamEvent[] = [];
    for (const event of events) {
      if (event.type === 'stream_complete') {
        if (this.finished) continue;
        this.finished = true;
        for (const span of this.spans.finish()) this.emit(span, out);
        out.push(event);
      } else if (event.type === 'content_token') {
        if (this.finished) continue;
        for (const span of this.spans.push(event.content)) this.emit(span, out);
      } else {
        if (event.type === 'thinking_start' || event.type === 'thinking_token') {
          for (const span of this.spans.interrupt()) this.emit(span, out);
        }
        out.push(event);
      }
    }
    return out;
  }

  private emit(span: Span, out: StreamEvent[]) {
    if (span.kind === 'text') {
      out.push(createStreamEvent.contentToken(span.text));
      return;
    }
    const calls = span.kind === 'call' ? decodeTextCall(span.text, this.catalog) : [];
    if (!calls.length) {
      out.push(createStreamEvent.toolCall(span.text, undefined, undefined, true));
      return;
    }
    for (const { server, tool, args = {} } of calls) {
      const key = canonicalKey([server, tool, args]);
      if (this.seen.has(key)) {
        this.duplicates++;
        continue;
      }
      this.seen.add(key);
      out.push(createStreamEvent.toolCall(span.text, {
        serverName: server, toolName: tool, arguments: JSON.stringify(args),
      }));
    }
  }
}
