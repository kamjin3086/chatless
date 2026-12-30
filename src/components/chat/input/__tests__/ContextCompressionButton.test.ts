import type { Message } from '@/types/chat';
import React, { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

// The suite renders without a DOM (repo harness: node environment, no testing
// library), so interaction is pinned at the seams: the ring renders as a
// popover trigger that never compacts on its own, and the popover's action
// area - a pure props component - is driven directly through its element tree.
const state = vi.hoisted(() => ({
  messages: [] as Message[],
  request: vi.fn(),
  entries: {} as Record<string, { kind: string }>,
  // The hook owns the shared availability decision (block, meter, used,
  // budget); the test drives what the ring must render from it.
  block: 'window-unknown' as string | null,
  meter: { label: '—', tone: 'normal' },
  used: 0,
  budget: undefined as number | undefined,
}));

vi.mock('@/store/chatStore', () => ({
  useChatStore: (
    select: (snapshot: {
      currentConversationId: string;
      conversations: Array<{ id: string; messages: Message[] }>;
    }) => unknown,
  ) =>
    select({
      currentConversationId: 'c1',
      conversations: [{ id: 'c1', messages: state.messages }],
    }),
}));
vi.mock('@/components/chat/useManualCompact', () => ({
  useManualCompact: () => ({
    pending: false,
    queued: false,
    busy: false,
    result: null,
    request: state.request,
    block: state.block,
    meter: state.meter,
    used: state.used,
    budget: state.budget,
  }),
}));
vi.mock('@/lib/mcp/agentLoop/runProgress', () => ({
  useRunProgress: (
    select: (snapshot: {
      entries: Record<string, { kind: string }>;
    }) => unknown,
  ) => select({ entries: state.entries }),
}));
vi.mock('@/i18n/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import {
  ContextCompressionButton,
  ContextCompressionPopover,
} from '../ContextCompressionButton';

const message = (index: number): Message => ({
  id: `m${index}`,
  conversation_id: 'c1',
  role: index % 2 ? 'assistant' : 'user',
  content: `message ${index}`,
  created_at: index,
  updated_at: index,
  status: 'sent',
});

beforeEach(() => {
  vi.stubGlobal('React', React);
  state.messages = Array.from({ length: 9 }, (_, i) => message(i));
  state.request.mockClear();
  state.entries = {};
  state.block = 'window-unknown';
  state.meter = { label: '—', tone: 'normal' };
  state.used = 0;
  state.budget = undefined;
});

function renderRing(
  props: Partial<Parameters<typeof ContextCompressionButton>[0]> = {},
) {
  return renderToStaticMarkup(
    createElement(ContextCompressionButton, {
      conversationId: 'c1',
      providerName: 'Local',
      modelId: 'm',
      ...props,
    }),
  );
}

describe('context ring', () => {
  it('renders as a popover trigger and never compacts on its own', () => {
    const html = renderRing();
    expect(html).toContain('data-context-compression');
    expect(html).toContain('aria-haspopup="true"');
    expect(html).toContain('aria-expanded="false"');
    // The tap only opens the popover: rendering alone must not compact, and no
    // dialog is mounted before a click.
    expect(state.request).not.toHaveBeenCalled();
    expect(html).not.toContain('role="dialog"');
  });

  it('keeps the normal tone and explains the blocked reason via aria', () => {
    // The hook reports no resolved window during server render: the ring stays
    // normal-tone but its description carries the block reason.
    const html = renderRing();
    expect(html).toContain('data-context-tone="normal"');
    // The ring is never gate-disabled itself; only the popover action is.
    expect(html).not.toContain('aria-disabled');
    expect(html).toContain('stroke-dasharray');
    expect(html).toContain(
      'aria-description="chatComposer.contextWindowUnknown"',
    );
    expect(html).not.toContain('text-red');
    expect(html).not.toContain('text-amber');
  });

  it('explains a blocked reason from the shared snapshot', () => {
    // The ring must not re-derive availability: the hook's block decision is
    // the single source, here a usage-too-low head.
    state.block = 'usage-too-low';
    state.meter = { label: '3%', tone: 'normal' };
    const html = renderRing();
    expect(html).toContain('chatComposer.compressBlockedTooLow');
    expect(html).toContain('data-context-percent="3%"');
  });

  it('renders the shared meter and budget on the ring', () => {
    state.block = null;
    state.meter = { label: '42%', tone: 'warning' };
    state.used = 49500;
    state.budget = 118000;
    const html = renderRing();
    expect(html).toContain('data-context-percent="42%"');
    // The ring itself is never gate-disabled; the sr-only label carries the
    // shared meter for screen readers.
    expect(html).toContain('>42%<');
  });

  it('follows the composer disable flag', () => {
    const html = renderRing({ disabled: true });
    expect(html).toContain('disabled=""');
  });

  it('shows the busy ring for a conversation-scoped compaction entry', () => {
    // The manual path keys its busy marker under the conversation id
    // (compactConversationNow); the ring must subscribe to that key, or the
    // popover never shows the busy state during a manual compaction.
    state.entries = { c1: { kind: 'compacting' } };
    const html = renderRing();
    expect(html).toContain('animate-spin');
    expect(html).not.toContain('stroke-dasharray');
  });

  it('ignores a compaction entry keyed to another conversation', () => {
    // A manual entry lives in the conversation key space; it can never be
    // mistaken for a run entry, and a foreign conversation stays invisible.
    state.entries = { 'other-conversation': { kind: 'compacting' } };
    const html = renderRing();
    expect(html).not.toContain('animate-spin');
    expect(html).toContain('stroke-dasharray');
  });

  it('shows the busy ring for a run compaction on one of its own messages', () => {
    // In-run compaction keys under the assistant message id; the ring tracks
    // it through the conversation's message list. The two key spaces stay
    // distinct: AgentRunNotice reads message ids, the ring reads the
    // conversation id plus its own message ids.
    state.entries = { m3: { kind: 'compacting' } };
    const html = renderRing();
    expect(html).toContain('animate-spin');
    expect(html).not.toContain('stroke-dasharray');
  });
});

// Walk a rendered element tree (the component is called directly, no DOM) and
// collect the nodes and text a screen reader would see.
type Element = { type: unknown; props: Record<string, unknown> };

function walk(node: unknown, visit: (element: Element) => void) {
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return;
  const element = node as Element;
  visit(element);
  walk(element.props?.children, visit);
}

function textsOf(node: unknown): string[] {
  const out: string[] = [];
  walk(node, (element) => {
    const children = element.props?.children;
    // Text children arrive as a string or a mixed array (icon + label).
    if (typeof children === 'string') out.push(children);
    else if (Array.isArray(children))
      children.forEach((child) => {
        if (typeof child === 'string') out.push(child);
      });
    if (typeof element.props?.['aria-label'] === 'string')
      out.push(element.props['aria-label']);
  });
  return out;
}

function findButton(node: unknown): Element | undefined {
  let found: Element | undefined;
  walk(node, (element) => {
    if (!found && element.type === 'button') found = element;
  });
  return found;
}

function popoverProps(
  overrides: Partial<Parameters<typeof ContextCompressionPopover>[0]> = {},
) {
  return {
    lines: ['line'],
    sessionTokensText: null,
    busy: false,
    queued: false,
    block: null,
    percent: '1%',
    result: null,
    onCompact: vi.fn(),
    ...overrides,
  };
}

describe('context compression popover', () => {
  it('disables the compress action with the reason when blocked', () => {
    const rendered = ContextCompressionPopover(
      popoverProps({ block: 'usage-too-low' }),
    );
    const button = findButton(rendered);
    expect(button?.props.disabled).toBe(true);
    expect(textsOf(rendered).join(' ')).toContain(
      'chatComposer.compressBlockedTooLow',
    );
  });

  it('enables the action and compacts when available', () => {
    const props = popoverProps({ block: null });
    const rendered = ContextCompressionPopover(props);
    const button = findButton(rendered);
    expect(button?.props.disabled).toBe(false);
    (button?.props.onClick as () => void)();
    expect(props.onCompact).toHaveBeenCalledTimes(1);
  });

  it('shows the busy state without a second action', () => {
    const props = popoverProps({ busy: true, block: null });
    const rendered = ContextCompressionPopover(props);
    const button = findButton(rendered);
    expect(button?.props.disabled).toBe(true);
    expect(textsOf(rendered).join(' ')).toContain('agentProgress.compacting');
  });

  it('says so when a run is active and the request queues', () => {
    const props = popoverProps({ queued: true, block: null });
    const rendered = ContextCompressionPopover(props);
    expect(textsOf(rendered).join(' ')).toContain('agentProgress.queued');
    const button = findButton(rendered);
    expect(button?.props.disabled).toBe(false);
    (button?.props.onClick as () => void)();
    expect(props.onCompact).toHaveBeenCalledTimes(1);
  });

  it('reports the compaction result in the popover', () => {
    const rendered = ContextCompressionPopover(
      popoverProps({ result: { status: 'compacted', coveredMessages: 2 } }),
    );
    expect(textsOf(rendered).join(' ')).toContain(
      'compressionSettings.compacted',
    );
  });
});
