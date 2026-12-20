/**
 * Conversation draft isolation (#214), in three layers:
 *
 * 1. `useConversationDraft` - the store is the source of truth for the box
 *    text, so switching conversations shows the destination's own draft (or
 *    blank) and no text moves between conversations. Reproduced on Android
 *    (KEEP216) and desktop alike: type a draft in conversation A, open a
 *    brand-new conversation B, and A's text used to silently appear in B.
 * 2. `useStreamStartDraftClear` - the clear a stream start triggers fires
 *    exactly once, for the stream's own conversation; neither a mount nor a
 *    dependency re-run may replay it onto a draft typed since.
 * 3. ChatInput's post-send clear - a behavior test for the setter captured
 *    at send time, plus a source gate for the conversation it clears:
 *    vitest runs with environment node and the tree has no jsdom or
 *    component harness, so the handler cannot be driven here. The gate is
 *    scoped to the post-await block and written against the mutation it
 *    catches - reverting the captured-id fix puts a store re-read back and
 *    turns it red (same reasoning as composerHeightStaysStill.test.ts).
 *
 * Both hooks run through one deterministic effect scheduler (cells, deps,
 * dirty flag): no DOM, no new test dependency. Every store module the hooks
 * touch is mocked; the hooks' own logic runs for real. The stream tests use
 * the real `shouldClearPhotoDraft` guard, a pure function.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AndroidPhotoDraftSnapshot } from '@/lib/android/androidPhotoSend';
import { useConversationDraft } from '../useConversationDraft';
import { useStreamStartDraftClear } from '../useStreamStartDraftClear';

const harness = vi.hoisted(() => ({
  cells: [] as Array<{
    value?: unknown;
    deps?: unknown[];
    cleanup?: () => void;
  }>,
  cursor: 0,
  dirty: false,
  pending: [] as Array<() => void>,
  /** The chat store state the draft hook sees; swapped per test. */
  chat: {} as Record<string, any>,
}));

vi.mock('react', () => {
  function cell(index: number) {
    return (harness.cells[index] ??= {});
  }
  function recomputed(index: number, deps: unknown[]): boolean {
    const current = cell(index);
    if (
      current.deps &&
      !deps.some((dep, i) => !Object.is(dep, current.deps?.[i]))
    ) {
      return false;
    }
    current.deps = deps;
    return true;
  }
  return {
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      const state = (harness.cells[index] ??= {
        value:
          typeof initial === 'function'
            ? (initial as () => unknown)()
            : initial,
      });
      return [
        state.value,
        (next: unknown) => {
          const value =
            typeof next === 'function'
              ? (next as (prev: unknown) => unknown)(state.value)
              : next;
          if (Object.is(state.value, value)) return;
          state.value = value;
          harness.dirty = true;
        },
      ];
    },
    useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) {
        harness.pending.push(() => {
          current.cleanup?.();
          current.cleanup = effect();
        });
      }
    },
    useCallback: (fn: unknown, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) current.value = fn;
      return current.value;
    },
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (!('value' in current)) current.value = { current: initial };
      return current.value;
    },
  };
});

vi.mock('@/store/chatStore', () => ({
  useChatStore: Object.assign(
    (selector: (state: Record<string, any>) => unknown) =>
      selector(harness.chat),
    { getState: () => harness.chat },
  ),
}));

/**
 * A chat-store stand-in whose draft writes land in a real record (the hook
 * reads drafts back through `getState`) and are also logged, so a test can
 * assert what was written under which conversation id.
 */
function makeChat(
  options: {
    drafts?: Record<string, string>;
    conversations?: Array<{ id: string; messages: unknown[] }>;
  } = {},
) {
  const drafts: Record<string, string> = { ...(options.drafts ?? {}) };
  const writes: Array<[string, string]> = [];
  return {
    inputDrafts: drafts,
    conversations: options.conversations ?? [],
    writes,
    setInputDraft: (id: string, value: string) => {
      writes.push([id, value]);
      drafts[id] = value;
    },
    clearInputDraft: (id: string) => {
      delete drafts[id];
    },
  };
}

type Chat = ReturnType<typeof makeChat>;

function mountChat(chat: Chat) {
  harness.chat = chat;
  return chat;
}

/**
 * Render the draft hook and flush effects until quiescent. Effects may
 * schedule state updates, exactly like React, so one render is not
 * necessarily one pass.
 */
function renderDraft(conversationId: string | null | undefined) {
  let view!: ReturnType<typeof useConversationDraft>;
  do {
    harness.dirty = false;
    harness.cursor = 0;
    view = useConversationDraft(conversationId);
    for (const run of harness.pending.splice(0)) run();
  } while (harness.dirty);
  return view;
}

/**
 * Render the draft hook exactly once and return the view WITHOUT flushing
 * passive effects: the state a render would see the moment the conversation
 * changes, before React has had a chance to commit an update.
 */
function renderOnce(conversationId: string | null | undefined) {
  harness.cursor = 0;
  return useConversationDraft(conversationId);
}

function renderStream(opts: {
  counter: number;
  lastStreamConvId?: string | null;
  currentConvId?: string | null;
  android?: boolean;
  androidPhotoSnapshot?: AndroidPhotoDraftSnapshot | null;
  onClear: (convId: string) => void;
}) {
  do {
    harness.dirty = false;
    harness.cursor = 0;
    useStreamStartDraftClear({
      streamStartCounter: opts.counter,
      lastStreamConvId: opts.lastStreamConvId ?? null,
      currentConvId: opts.currentConvId ?? null,
      android: opts.android ?? false,
      androidPhotoSnapshot: opts.androidPhotoSnapshot ?? null,
      onClear: opts.onClear,
    });
    for (const run of harness.pending.splice(0)) run();
  } while (harness.dirty);
}

/** A photo snapshot that must be kept, not cleared. */
const heldPhoto: AndroidPhotoDraftSnapshot = {
  photo: { dataUrl: 'data:image/png;base64,AAA' },
  textRevision: {},
};

/**
 * The `if (effectiveLoading) { ... }` block in ChatInput that clears the
 * composer after the send await resolves.
 */
function postSendClearBlock(source: string): string {
  const anchor = 'if (effectiveLoading) {';
  const start = source.indexOf(anchor);
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start + anchor.length - 1; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0)
      return source.slice(start, i + 1);
  }
  throw new Error('post-send clear block: unbalanced braces');
}

beforeEach(() => {
  harness.cells = [];
  harness.cursor = 0;
  harness.dirty = false;
  harness.pending = [];
});

describe('conversation draft isolation (#214)', () => {
  it('shows a brand-new conversation blank instead of inheriting the previous draft', () => {
    const chat = mountChat(
      makeChat({
        conversations: [
          { id: 'A', messages: [{ role: 'user', content: 'hi' }] },
          { id: 'B', messages: [] },
        ],
      }),
    );
    let view = renderDraft('A');
    view.setText('KEEP216');
    view = renderDraft('A');
    expect(view.text).toBe('KEEP216');

    // The regression: a fresh, message-less conversation must start blank.
    view = renderDraft('B');
    expect(view.text).toBe('');
    expect(
      chat.writes.some(
        ([id, value]) => id === 'B' && value.includes('KEEP216'),
      ),
    ).toBe(false);
    // A keeps its unsent text.
    expect(chat.inputDrafts['A']).toBe('KEEP216');
  });

  it('restores the destination draft and never lets the outgoing text overwrite it', () => {
    const chat = mountChat(
      makeChat({ drafts: { A: 'AAA draft', B: 'BBB draft' } }),
    );
    let view = renderDraft('A');
    expect(view.text).toBe('AAA draft');

    view = renderDraft('B');
    expect(view.text).toBe('BBB draft');
    // The regression: the stale commit wrote A's text under B's id.
    expect(chat.inputDrafts['B']).toBe('BBB draft');

    view = renderDraft('A');
    expect(view.text).toBe('AAA draft');
  });

  it('keeps each conversation text separate across a full round trip', () => {
    const chat = mountChat(
      makeChat({
        conversations: [
          { id: 'A', messages: [{ role: 'user', content: 'hi' }] },
          { id: 'B', messages: [] },
        ],
      }),
    );
    let view = renderDraft('A');
    view.setText('draft in A');
    view = renderDraft('A');

    view = renderDraft('B');
    // The regression: 'draft in A' was carried into fresh B.
    expect(view.text).toBe('');
    view.setText('draft in B');
    view = renderDraft('B');

    view = renderDraft('A');
    expect(view.text).toBe('draft in A');
    view = renderDraft('B');
    expect(view.text).toBe('draft in B');
  });

  it('does not resurrect a cleared draft', () => {
    const chat = mountChat(makeChat());
    let view = renderDraft('A');
    view.setText('sent away');
    view = renderDraft('A');

    // The send / stream-start path clears the store entry and empties the box.
    chat.clearInputDraft('A');
    view.setText('');
    view = renderDraft('A');
    // The regression: the stale commit wrote the sent text back.
    expect(String(chat.inputDrafts['A'] ?? '').trim()).toBe('');
  });

  it('never moves one conversation text into another across rapid switches', () => {
    const chat = mountChat(
      makeChat({
        conversations: [
          { id: 'A', messages: [{ role: 'user', content: 'hi' }] },
          { id: 'B', messages: [] },
          { id: 'C', messages: [] },
        ],
      }),
    );
    let view = renderDraft('A');
    view.setText('only in A');
    view = renderDraft('A');

    view = renderDraft('B');
    // The regression: 'only in A' was carried into B, then into C.
    expect(view.text).toBe('');
    view = renderDraft('C');
    expect(view.text).toBe('');

    expect(String(chat.inputDrafts['B'] ?? '')).not.toContain('only in A');
    expect(String(chat.inputDrafts['C'] ?? '')).not.toContain('only in A');

    view = renderDraft('A');
    expect(view.text).toBe('only in A');
  });

  it('writes nothing while there is no conversation', () => {
    const chat = mountChat(makeChat());
    const view = renderDraft(undefined);
    view.setText('orphan text');
    renderDraft(undefined);
    expect(chat.writes).toHaveLength(0);
  });

  it('shows the conversation own stored draft on load, empty string included', () => {
    mountChat(makeChat({ drafts: { B: 'stored text', E: '' } }));
    expect(renderDraft('B').text).toBe('stored text');
    // A stored empty draft restores as blank, not as the previous text.
    expect(renderDraft('E').text).toBe('');
  });

  it('shows the destination own draft on the first render after a switch, before any effect runs', () => {
    mountChat(
      makeChat({
        drafts: { B: 'B stored draft' },
        conversations: [
          { id: 'A', messages: [{ role: 'user', content: 'hi' }] },
          { id: 'B', messages: [] },
        ],
      }),
    );
    let view = renderDraft('A');
    view.setText('A draft');

    // The moment the conversation flips to B, before passive effects can run:
    // the box must already show B's own text, never A's. A render that reads
    // the box text in this window must not see the outgoing conversation.
    view = renderOnce('B');
    expect(view.text).toBe('B stored draft');

    // A fresh conversation with no stored draft starts blank on its first render.
    view = renderOnce('C');
    expect(view.text).toBe('');
  });

  it('shows the stored draft on the very first mount render', () => {
    mountChat(makeChat({ drafts: { B: 'B stored draft' } }));
    // No prior render at all: the first render already carries B's own draft.
    expect(renderOnce('B').text).toBe('B stored draft');
  });

  it('persists a programmatically filled draft under the current conversation', () => {
    const chat = mountChat(makeChat());
    // Failure-refill / photo-handoff style programmatic fill.
    const view = renderDraft('A');
    view.setText('refilled text');
    renderDraft('A');
    expect(chat.inputDrafts['A']).toBe('refilled text');
  });
});

describe('stream-start draft clearing (#214)', () => {
  it('clears the composer once when a stream starts for the conversation on screen', () => {
    const cleared: string[] = [];
    const onClear = (id: string) => {
      cleared.push(id);
    };
    renderStream({ counter: 0, currentConvId: 'A', onClear });
    renderStream({
      counter: 1,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      onClear,
    });
    expect(cleared).toEqual(['A']);
  });

  it('does not replay a stream event that already happened before mount', () => {
    const cleared: string[] = [];
    // The store still holds the last send from before this composer existed.
    renderStream({
      counter: 5,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      onClear: (id) => {
        cleared.push(id);
      },
    });
    expect(cleared).toEqual([]);
  });

  it('keeps a draft typed after a send when the user switches A -> B -> A', () => {
    const cleared: string[] = [];
    const onClear = (id: string) => {
      cleared.push(id);
    };
    renderStream({ counter: 0, currentConvId: 'A', onClear });
    // Send in A: the stream starts and clears A's composer, once.
    renderStream({
      counter: 1,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      onClear,
    });
    expect(cleared).toEqual(['A']);
    // Switch to B and back to A: neither re-run may clear again - the user
    // has typed a new draft in A since the send.
    renderStream({
      counter: 1,
      lastStreamConvId: 'A',
      currentConvId: 'B',
      onClear,
    });
    renderStream({
      counter: 1,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      onClear,
    });
    expect(cleared).toEqual(['A']);
    // A genuinely new stream event still clears.
    renderStream({
      counter: 2,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      onClear,
    });
    expect(cleared).toEqual(['A', 'A']);
  });

  it('never clears a stream that belongs to another conversation', () => {
    const cleared: string[] = [];
    const onClear = (id: string) => {
      cleared.push(id);
    };
    renderStream({ counter: 0, currentConvId: 'A', onClear });
    renderStream({
      counter: 1,
      lastStreamConvId: 'A',
      currentConvId: 'B',
      onClear,
    });
    expect(cleared).toEqual([]);
  });

  it('keeps the android photo guard: a held photo draft survives the stream start', () => {
    const cleared: string[] = [];
    const onClear = (id: string) => {
      cleared.push(id);
    };
    renderStream({
      counter: 0,
      android: true,
      androidPhotoSnapshot: heldPhoto,
      currentConvId: 'A',
      onClear,
    });
    renderStream({
      counter: 1,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      android: true,
      androidPhotoSnapshot: heldPhoto,
      onClear,
    });
    // The photo is still held: the stream start must not clear it.
    expect(cleared).toEqual([]);
    // Once the photo is gone, the next event clears as usual.
    renderStream({
      counter: 2,
      lastStreamConvId: 'A',
      currentConvId: 'A',
      android: true,
      androidPhotoSnapshot: null,
      onClear,
    });
    expect(cleared).toEqual(['A']);
  });
});

describe('post-send draft clear (#214)', () => {
  it('a setter captured on A, invoked after B is selected, leaves B intact', () => {
    const chat = mountChat(makeChat());
    // The send starts on A; handleSend captures this setter for the await.
    const viewA = renderDraft('A');
    viewA.setText('draft in A');
    renderDraft('A');
    // While the send is in flight the user selects B and types there.
    const viewB = renderDraft('B');
    viewB.setText('draft in B');
    renderDraft('B');

    // The send resolves late: the deferred setter, still bound to A, empties
    // the box it was captured for.
    viewA.setText('');
    renderDraft('A');

    expect(chat.inputDrafts['A']).toBe('');
    // B was written once - its own typing - and never by the deferred clear.
    expect(chat.inputDrafts['B']).toBe('draft in B');
    expect(chat.writes.filter(([id]) => id === 'B')).toEqual([
      ['B', 'draft in B'],
    ]);
  });

  it('handleSend clears the captured conversation, not the one selected at resolve time', () => {
    // Source gate: environment is node with no jsdom or component harness,
    // so the handler cannot be driven here. Scoped to the post-await block
    // and written against the mutation it catches: reverting the captured-id
    // fix puts a store re-read back into the block and turns this red.
    const source = readFileSync(
      path.resolve(__dirname, '../ChatInput.tsx'),
      'utf8',
    );
    const block = postSendClearBlock(source);
    expect(block).toContain('clearInputDraft(currentConvId)');
    expect(block).not.toContain('getState()');
  });
});
