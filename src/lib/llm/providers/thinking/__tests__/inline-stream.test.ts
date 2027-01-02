import { DeepSeekReasoningStrategy } from '../deepseek-reasoning-strategy';
import { OllamaThinkingStrategy } from '../ollama-thinking-strategy';
import { StandardThinkingStrategy } from '../standard-thinking-strategy';
import type { ThinkingModeStrategy, ThinkingToken } from '../types';
import type { StreamEvent } from '../../../types/stream-events';

type Strategy = ThinkingModeStrategy;

const run = (strategy: Strategy, tokens: ThinkingToken[]): StreamEvent[] =>
  tokens.flatMap((token) => strategy.processToken(token).events);

const thinkingText = (events: StreamEvent[]): string =>
  events
    .filter((e) => e.type === 'thinking_token')
    .map((e) => e.content)
    .join('');

const contentText = (events: StreamEvent[]): string =>
  events
    .filter((e) => e.type === 'content_token')
    .map((e) => e.content)
    .join('');

const eventTypes = (events: StreamEvent[]): string[] =>
  events.map((e) => e.type);

const expectNoMarkupLeak = (events: StreamEvent[]): void => {
  for (const event of events) {
    if (event.type === 'content_token' || event.type === 'thinking_token') {
      expect(event.content).not.toContain('<think>');
      expect(event.content).not.toContain('</think>');
    }
  }
};

const chunked = (chunks: string[], doneAfter = true): ThinkingToken[] => [
  ...chunks.map((content) => ({ content, done: false })),
  ...(doneAfter ? [{ done: true }] : []),
];

const strategies: Array<[string, () => Strategy]> = [
  ['StandardThinkingStrategy', () => new StandardThinkingStrategy()],
  ['OllamaThinkingStrategy', () => new OllamaThinkingStrategy()],
];

describe.each(strategies)('inline <think> separation: %s', (_name, create) => {
  it('separates before<think>reason</think>after in one delta', () => {
    const events = run(create(), chunked(['before<think>reason</think>after']));
    expect(thinkingText(events)).toBe('reason');
    expect(contentText(events)).toBe('beforeafter');
    expect(eventTypes(events)).toContain('thinking_start');
    expect(eventTypes(events)).toContain('thinking_end');
    expectNoMarkupLeak(events);
  });

  it('keeps an answer chunk before the first <think> as content', () => {
    const events = run(create(), chunked(['answer ', '<think>reason</think>']));
    expect(contentText(events)).toBe('answer ');
    expect(thinkingText(events)).toBe('reason');
    expectNoMarkupLeak(events);
  });

  const input = 'before<think>reason</think>after<think>more</think>end';
  for (let split = 0; split <= input.length; split += 1) {
    it(`handles two pairs split at ${split}`, () => {
      const events = run(
        create(),
        chunked([input.slice(0, split), input.slice(split)]),
      );
      expect(thinkingText(events)).toBe('reasonmore');
      expect(contentText(events)).toBe('beforeafterend');
      expectNoMarkupLeak(events);
    });
  }

  it('handles two pairs one character at a time', () => {
    const events = run(create(), chunked(input.split('')));
    expect(thinkingText(events)).toBe('reasonmore');
    expect(contentText(events)).toBe('beforeafterend');
    expectNoMarkupLeak(events);
  });

  it('streams an open tag as thinking until done', () => {
    const strategy = create();
    const open = run(strategy, [{ content: '<think>reason', done: false }]);
    expect(thinkingText(open)).toBe('reason');
    expect(contentText(open)).toBe('');
    expect(eventTypes(open)).not.toContain('thinking_end');

    const done = run(strategy, [{ done: true }]);
    expect(eventTypes(done)).toContain('thinking_end');
    expect(eventTypes(done)).toContain('stream_complete');
  });

  it('treats a trailing partial opener as literal content on done', () => {
    const events = run(create(), chunked(['hello <th']));
    expect(contentText(events)).toBe('hello <th');
    expect(thinkingText(events)).toBe('');
  });

  it('treats a partial opener followed by other text as literal content', () => {
    const events = run(create(), chunked(['<th', 'is just text']));
    expect(contentText(events)).toBe('<this just text');
    expect(thinkingText(events)).toBe('');
  });

  it('repeated done does not duplicate thinking_end or content', () => {
    const strategy = create();
    const streamed = run(strategy, [
      { content: '<think>reason</think>after', done: false },
    ]);
    expect(eventTypes(streamed)).toContain('thinking_end');
    const firstDone = run(strategy, [{ done: true }]);
    const secondDone = run(strategy, [{ done: true }]);
    expect(eventTypes(firstDone)).toEqual(['stream_complete']);
    expect(eventTypes(secondDone)).toEqual(['stream_complete']);
  });

  it('reset drops held partial tags and open-tag state', () => {
    const strategy = create();
    run(strategy, [
      { content: '<th', done: false },
      { content: '<think>held', done: false },
    ]);
    strategy.reset();
    const events = run(strategy, chunked(['ink>not thinking']));
    expect(contentText(events)).toBe('ink>not thinking');
    expect(thinkingText(events)).toBe('');
  });
});

describe('DeepSeekReasoningStrategy', () => {
  it('mixes reasoning_content with <reasoning> and <think> tags', () => {
    const events = run(new DeepSeekReasoningStrategy(), [
      { reasoning_content: 'structured', done: false },
      { content: 'pre<rea', done: false },
      {
        content: 'soning>tagged</reasoning>mid<think>alt</think>post',
        done: false,
      },
      { done: true },
    ]);
    expect(thinkingText(events)).toBe('structuredtaggedalt');
    expect(contentText(events)).toBe('premidpost');
    expectNoMarkupLeak(events);
  });
});

describe('structured reasoning channels', () => {
  it('StandardThinkingStrategy mixes reasoning_content with inline tags', () => {
    const events = run(new StandardThinkingStrategy(), [
      {
        reasoning_content: 'structured',
        content: 'pre<think>inline</think>post',
        done: false,
      },
      { done: true },
    ]);
    expect(thinkingText(events)).toBe('structuredinline');
    expect(contentText(events)).toBe('prepost');
    expectNoMarkupLeak(events);
  });

  it('OllamaThinkingStrategy preserves native thinking', () => {
    const events = run(new OllamaThinkingStrategy(), [
      { thinking: 'native', done: false },
      { done: true },
    ]);
    expect(thinkingText(events)).toBe('native');
    expect(contentText(events)).toBe('');
  });

  it('OllamaThinkingStrategy mixes native thinking with inline tags', () => {
    const events = run(new OllamaThinkingStrategy(), [
      {
        thinking: 'native',
        content: 'pre<think>inline</think>post',
        done: false,
      },
      { done: true },
    ]);
    expect(thinkingText(events)).toBe('nativeinline');
    expect(contentText(events)).toBe('prepost');
    expectNoMarkupLeak(events);
  });
});
