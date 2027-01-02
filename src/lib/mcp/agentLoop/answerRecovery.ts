import type { Message } from '@/lib/llm/types';
import type { StreamEvent } from '@/lib/llm/types/stream-events';
import { extractThinkAndRegular } from '@/lib/markdown/splitThinkTags';

const INSTRUCTION =
  'For this response only, give the user a final answer in their language using only the information already available. Do not call tools or output tool markup. If you cannot verify a current fact or lack a capability, say so plainly and suggest a specific next step. Do not guess or claim an action succeeded.';

/** Request-local only: never add a synthetic user turn or split a tool exchange. */
export function answerOnlyMessages(messages: Message[]): Message[] {
  const first = messages[0];
  return first?.role === 'system'
    ? [
        { ...first, content: `${first.content}\n\n${INSTRUCTION}` },
        ...messages.slice(1),
      ]
    : [{ role: 'system', content: INSTRUCTION }, ...messages];
}

/** Per-step counters only. Never log arbitrary provider strings or model output. */
export class StepOutput {
  private finish = 'complete';
  private providerChars: number | undefined;
  private duplicates = 0;

  noteProviderContent(length: number) {
    this.providerChars = (this.providerChars ?? 0) + length;
  }

  noteDuplicate() {
    this.duplicates++;
  }

  private thinkingChars = 0;
  private contentChars = 0;
  private tools = 0;
  private unreadable = 0;

  noteFinish(reason: string) {
    this.finish = [
      'stop',
      'end_turn',
      'tool_calls',
      'function_call',
      'length',
      'content_filter',
    ].includes(reason)
      ? reason
      : 'other';
  }

  acceptsCalls() {
    return [
      'complete',
      'stop',
      'end_turn',
      'tool_calls',
      'function_call',
    ].includes(this.finish);
  }

  receive(event: StreamEvent) {
    if (event.type === 'thinking_token')
      this.thinkingChars += event.content.length;
    if (event.type === 'content_token')
      this.contentChars += event.content.length;
  }

  parsed(event: StreamEvent) {
    if (event.type !== 'tool_call') return;
    if (event.notExecuted) this.unreadable++;
    else this.tools++;
  }

  inspect(
    content: string,
    round: number,
    recovery: boolean,
    dispatchedCalls: number,
  ) {
    // The orchestrator keeps raw inline <think> text, not just the visible answer.
    const inline = /<think>/i.test(content)
      ? extractThinkAndRegular(content)
      : undefined;
    const answerChars = (inline?.regularContent ?? content.trim()).length;
    const thinkingChars =
      this.thinkingChars + (inline?.thinkingContent.length ?? 0);
    const hasCall = this.tools + this.unreadable > 0;
    const thinkingOnly = !answerChars && !hasCall && thinkingChars > 0;
    console.debug('[AgentLoopRunner] step output', {
      round,
      recovery,
      finish: this.finish,
      thinkingChars,
      contentChars: this.contentChars,
      answerChars,
      providerChars: this.providerChars,
      parsedCalls: this.tools + this.duplicates,
      deduplicatedCalls: this.duplicates,
      dispatchedCalls,
      unreadableCalls: this.unreadable,
    });
    return {
      hasAnswer: answerChars > 0,
      hasCall,
      canRecover:
        thinkingOnly && ['complete', 'stop', 'end_turn'].includes(this.finish),
    };
  }
}
