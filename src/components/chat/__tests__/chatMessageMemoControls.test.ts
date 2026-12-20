import { expect, it } from 'vitest';
import type { ComponentProps } from 'react';
import { ChatMessage, chatMessagePropsEqual } from '../ChatMessage';

// #214: the memo comparator used to ignore versionControls, so a group whose version count
// changed (a retry appending a version) could keep rendering the old switcher ("1/2" for a
// 3-version group) while everything else looked equal.

type Props = ComponentProps<typeof ChatMessage>;

function base(overrides: Partial<Props> = {}): Props {
  return {
    id: 'm-1',
    content: 'answer',
    role: 'assistant',
    timestamp: '2026-12-19T00:00:00.000Z',
    status: 'sent',
    ...overrides,
  };
}

function controls(current: number, total: number) {
  return { current, total, onPrev: () => {}, onNext: () => {} };
}

// Fresh closures on every call: a harmless rerender must not churn the memo, so callback
// identity is not compared - only the switcher counts are.
it('treats identical versioned props as equal, ignoring callback identity', () => {
  const prev = base({ versionControls: controls(2, 2) });
  const next = base({ versionControls: controls(2, 2) });
  expect(chatMessagePropsEqual(prev, next)).toBe(true);
});

// #214: the fix for a retry closure retained across selection hydration is a stable
// dispatcher (useStableRetryDispatch), not closure comparison here: comparing inline
// callbacks would churn every message on every parent render (per-token rerenders
// while streaming). This pins that the comparator keeps ignoring callback identity.
it('ignores a replaced retry callback so streaming does not churn messages', () => {
  const prev = base({ onRetry: () => {} });
  const next = base({ onRetry: () => {} });
  expect(chatMessagePropsEqual(prev, next)).toBe(true);
});

it('re-renders when the group grows and the switcher count changes', () => {
  const prev = base({ versionControls: controls(1, 2) });
  const next = base({ versionControls: controls(1, 3) });
  expect(chatMessagePropsEqual(prev, next)).toBe(false);
});

it('re-renders when the selected position changes', () => {
  const prev = base({ versionControls: controls(1, 2) });
  const next = base({ versionControls: controls(2, 2) });
  expect(chatMessagePropsEqual(prev, next)).toBe(false);
});

it('keeps unversioned messages memo-stable', () => {
  expect(chatMessagePropsEqual(base(), base())).toBe(true);
});
