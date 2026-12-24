import { describe, expect, it } from 'vitest';
import {
  pinConversationBottom,
  positionConversationAtBottom,
  type ScrollBottomTarget,
} from '../conversationScroll';

function fakeTarget(opts: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): ScrollBottomTarget & { calls: number[] } {
  const calls: number[] = [];
  return {
    ...opts,
    scrollTo: (o: { top: number }) => calls.push(o.top),
    calls,
  };
}

describe('pinConversationBottom', () => {
  it('pins to the true bottom of the scroll range, not a viewport bias', () => {
    const target = fakeTarget({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    const pinned = pinConversationBottom(target, () => {});
    expect(pinned).toBe(true);
    expect(target.calls).toEqual([500]);
  });

  it('does nothing when the container already sits at the bottom', () => {
    const target = fakeTarget({
      scrollTop: 500,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    expect(pinConversationBottom(target, () => {})).toBe(true);
    expect(target.calls).toEqual([]);
  });

  it('reports not-ready when there is no scroll container to pin', () => {
    // A silent skip here would mark the conversation anchored and never retry.
    expect(pinConversationBottom(null, () => {})).toBe(false);
  });

  it('keeps retrying while virtualized heights still settle', () => {
    const target = fakeTarget({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    const retries: Array<() => void> = [];
    expect(pinConversationBottom(target, (fn) => retries.push(fn))).toBe(true);
    // Heights grew; the scheduled retry pins again against the new range.
    target.scrollHeight = 1400;
    retries[0]();
    expect(target.calls).toEqual([500, 900]);
    // Once the pin lands, the chain stops scheduling retries.
    target.scrollTop = 900;
    retries[1]();
    expect(target.calls).toEqual([500, 900]);
    expect(retries).toHaveLength(2);
  });
});

describe('positionConversationAtBottom', () => {
  it('anchors on the last message of the conversation', () => {
    const target = fakeTarget({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    const seen: string[] = [];
    const positioned = positionConversationAtBottom({
      messageIds: ['m1', 'm2', 'm3'],
      scrollToMessage: (id) => seen.push(id),
      getTarget: () => target,
      onRetry: () => {},
    });
    expect(positioned).toBe(true);
    expect(seen).toEqual(['m3']);
    expect(target.calls).toEqual([500]);
  });

  it('reports not-ready for an empty conversation', () => {
    const positioned = positionConversationAtBottom({
      messageIds: [],
      scrollToMessage: null,
      getTarget: () => null,
      onRetry: () => {},
    });
    expect(positioned).toBe(false);
  });

  it('reports not-ready when the scroll container has not mounted yet', () => {
    const positioned = positionConversationAtBottom({
      messageIds: ['m1'],
      scrollToMessage: null,
      getTarget: () => null,
      onRetry: () => {},
    });
    expect(positioned).toBe(false);
  });

  it('still pins when the list has not registered its scroll handler', () => {
    const target = fakeTarget({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    const positioned = positionConversationAtBottom({
      messageIds: ['m1'],
      scrollToMessage: null,
      getTarget: () => target,
      onRetry: () => {},
    });
    expect(positioned).toBe(true);
    expect(target.calls).toEqual([500]);
  });
});
