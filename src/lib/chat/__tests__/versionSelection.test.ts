import { describe, expect, it } from 'vitest';
import type { Message } from '@/types/chat';
import {
  recordVersionPick,
  resolveVersionedIndex,
  type VersionPick,
  type VersionPickState,
} from '../versionSelection';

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

const v0 = make('m-0', 0, 'first answer');
const v1 = make('m-1', 1, 'second answer');

function pick(overrides: Partial<VersionPick> = {}): VersionPick {
  return { chatId: 'chat-1', latestId: 'm-1', selectedId: 'm-0', ...overrides };
}

describe('resolveVersionedIndex', () => {
  it('defaults to the newest version when no pick applies', () => {
    expect(resolveVersionedIndex([v0, v1], undefined, 'chat-1')).toBe(1);
  });

  it('returns -1 for an empty group', () => {
    expect(resolveVersionedIndex([], undefined, 'chat-1')).toBe(-1);
  });

  it('honours a pick whose chat, newest id and selected id all match', () => {
    expect(resolveVersionedIndex([v0, v1], pick(), 'chat-1')).toBe(0);
  });

  it('ignores a pick made in another chat', () => {
    expect(
      resolveVersionedIndex([v0, v1], pick({ chatId: 'chat-2' }), 'chat-1'),
    ).toBe(1);
  });

  it('returns to the newest version once a retry appends a version', () => {
    const v2 = make('m-2', 2, 'third answer');
    // The pick was recorded while m-1 was newest; the retry appended m-2.
    expect(resolveVersionedIndex([v0, v1, v2], pick(), 'chat-1')).toBe(2);
  });

  it('falls back to the newest when the picked id is no longer in the group', () => {
    expect(
      resolveVersionedIndex(
        [v0, v1],
        pick({ selectedId: 'deleted' }),
        'chat-1',
      ),
    ).toBe(1);
  });

  it('resolves displayed positions, so gaps in version_index cannot shift the pick', () => {
    const gapped = [
      make('a-0', 0, 'x'),
      make('a-7', 7, 'y'),
      make('a-9', 9, 'z'),
    ];
    const mid = pick({ latestId: 'a-9', selectedId: 'a-7' });
    expect(resolveVersionedIndex(gapped, mid, 'chat-1')).toBe(1);
  });

  it('resolves the same index for repeated renders of unchanged inputs', () => {
    const first = resolveVersionedIndex([v0, v1], pick(), 'chat-1');
    const second = resolveVersionedIndex([v0, v1], pick(), 'chat-1');
    expect(second).toBe(first);
  });
});

describe('recordVersionPick', () => {
  it('records one sparse pick per switched group', () => {
    const next = recordVersionPick(
      { chatId: 'chat-1', picks: {} },
      'chat-1',
      'group-a',
      'm-1',
      'm-0',
    );
    expect(next).toEqual({
      chatId: 'chat-1',
      picks: {
        'group-a': { chatId: 'chat-1', latestId: 'm-1', selectedId: 'm-0' },
      },
    });
  });

  it('keeps earlier picks of the same chat', () => {
    const seeded: VersionPickState = {
      chatId: 'chat-1',
      picks: { 'group-a': pick() },
    };
    const next = recordVersionPick(seeded, 'chat-1', 'group-b', 'm-9', 'm-8');
    expect(next.picks['group-a']).toBe(seeded.picks['group-a']);
    expect(next.picks['group-b']).toEqual({
      chatId: 'chat-1',
      latestId: 'm-9',
      selectedId: 'm-8',
    });
  });

  it("drops the previous chat's picks instead of carrying them over", () => {
    const seeded: VersionPickState = {
      chatId: 'chat-1',
      picks: { 'group-a': pick() },
    };
    const next = recordVersionPick(seeded, 'chat-2', 'group-b', 'm-9', 'm-8');
    expect(next.chatId).toBe('chat-2');
    expect(next.picks['group-a']).toBeUndefined();
  });
});
