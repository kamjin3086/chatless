import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Message } from '@/types/chat';
import { VersionedAssistantGroup } from '../VersionedAssistantGroup';

// #214: the group is controlled by ChatMessageList so a virtualized unmount cannot
// silently drop the user's pick. These tests exercise the real selection logic: the pick
// goes in as a prop, the rendered leaf and switcher label come out, with ChatMessage
// mocked as a leaf so the wiring (not the markdown pipeline) is what is under test.

const received = vi.hoisted(() => vi.fn());
const selected = vi.hoisted(() => vi.fn());
vi.stubGlobal('React', React);
vi.mock('../ChatMessage', () => ({
  ChatMessage: (props: Record<string, unknown>) => {
    received(props);
    return createElement(
      'div',
      { 'data-leaf': String(props.id) },
      String(props.content),
    );
  },
}));

function make(id: string, versionIndex: number, content: string): Message {
  return {
    id,
    conversation_id: 'conv-1',
    role: 'assistant',
    content,
    created_at: versionIndex,
    updated_at: versionIndex,
    status: 'sent',
    version_group_id: 'group-a',
    version_index: versionIndex,
    segments: [{ kind: 'text', text: content }],
  };
}

const v0 = make('m-0', 0, 'ABORTED-VERSION');
const v1 = make('m-1', 1, 'SENT-VERSION');
const versions = [v0, v1];

function render(props: Record<string, unknown> = {}) {
  received.mockClear();
  selected.mockClear();
  const html = renderToStaticMarkup(
    createElement(VersionedAssistantGroup, {
      versions,
      onEditMessage: vi.fn(),
      onSelectVersion: selected,
      chatId: 'chat-1',
      ...props,
    }),
  );
  const leaf = received.mock.calls.at(-1)?.[0] as {
    id: string;
    content: string;
    versionControls?: {
      current: number;
      total: number;
      onPrev: () => void;
      onNext: () => void;
    };
  };
  return { html, leaf };
}

function pick(overrides: Record<string, unknown> = {}) {
  return { chatId: 'chat-1', latestId: 'm-1', selectedId: 'm-0', ...overrides };
}

it('shows the newest version by default', () => {
  const { leaf } = render();
  expect(leaf.id).toBe('m-1');
  expect(leaf.content).toBe('SENT-VERSION');
  expect(leaf.versionControls?.current).toBe(2);
  expect(leaf.versionControls?.total).toBe(2);
});

it('renders the list-selected older version, body included', () => {
  const { leaf } = render({ versionPick: pick() });
  expect(leaf.id).toBe('m-0');
  expect(leaf.content).toBe('ABORTED-VERSION');
  expect(leaf.versionControls?.current).toBe(1);
});

it('ignores a pick made in another chat', () => {
  const { leaf } = render({ versionPick: pick({ chatId: 'chat-2' }) });
  expect(leaf.id).toBe('m-1');
});

it('returns to the newest version once a retry appends a version', () => {
  const v2 = make('m-2', 2, 'NEWEST-VERSION');
  const { leaf } = render({
    versions: [v0, v1, v2],
    versionPick: pick(),
  });
  expect(leaf.id).toBe('m-2');
  expect(leaf.versionControls?.current).toBe(3);
  expect(leaf.versionControls?.total).toBe(3);
});

it('falls back to the newest version when the selected id is gone', () => {
  const { leaf } = render({ versionPick: pick({ selectedId: 'deleted' }) });
  expect(leaf.id).toBe('m-1');
});

it('labels by displayed position when version_index has gaps', () => {
  const gapped = [
    make('m-0', 0, 'ABORTED-VERSION'),
    make('m-7', 7, 'SENT-VERSION'),
  ];
  const newest = render({ versions: gapped });
  expect(newest.leaf.id).toBe('m-7');
  expect(newest.leaf.versionControls?.current).toBe(2);
  expect(newest.leaf.versionControls?.total).toBe(2);

  const oldest = render({
    versions: gapped,
    versionPick: pick({ latestId: 'm-7', selectedId: 'm-0' }),
  });
  expect(oldest.leaf.versionControls?.current).toBe(1);
});

it('reports a switch to an older version upward instead of keeping local state', () => {
  const { leaf } = render();
  leaf.versionControls?.onPrev();
  expect(selected).toHaveBeenCalledWith('m-0');
});

it('reports a switch to a newer version upward', () => {
  const { leaf } = render({ versionPick: pick() });
  leaf.versionControls?.onNext();
  expect(selected).toHaveBeenCalledWith('m-1');
});

it('clamps at both ends so no pick leaves the group', () => {
  const oldest = render({ versionPick: pick() });
  oldest.leaf.versionControls?.onPrev();
  expect(selected).not.toHaveBeenCalled();

  const newest = render();
  newest.leaf.versionControls?.onNext();
  expect(selected).not.toHaveBeenCalled();
});

it('renders identically across repeated renders of unchanged props', () => {
  const first = render({ versionPick: pick() });
  const second = render({ versionPick: pick() });
  expect(second.html).toBe(first.html);
  expect(second.leaf.id).toBe(first.leaf.id);
});
