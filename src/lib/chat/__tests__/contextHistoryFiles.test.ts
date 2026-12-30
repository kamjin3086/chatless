import { describe, expect, it } from 'vitest';
import type { Message } from '@/types/chat';

import {
  buildContextHistoryFiles,
  extractMessageToolFiles,
} from '../contextHistoryFiles';

const base = {
  conversation_id: 'c1',
  created_at: 0,
  updated_at: 0,
} as const;

function message(
  id: string,
  role: Message['role'],
  extra: Partial<Message> = {},
): Message {
  return { id, role, content: `text of ${id}`, ...base, ...extra } as Message;
}

function card(
  id: string,
  args: Record<string, unknown>,
): NonNullable<Message['segments']> {
  return [
    {
      kind: 'toolCard',
      id,
      server: 'fs',
      tool: 'read',
      args,
      status: 'success',
      messageId: 'a1',
    },
  ];
}

describe('extractMessageToolFiles', () => {
  it('collects path files from tool card args in call order', () => {
    const msg = message('a1', 'assistant', {
      segments: [
        ...card('c1', { path: 'src/one.ts' }),
        ...card('c2', { path: 'src/two.ts' }),
      ] as Message['segments'],
    });
    expect(extractMessageToolFiles(msg)).toEqual(['src/one.ts', 'src/two.ts']);
  });

  it('dedupes repeated files across cards of one message', () => {
    const msg = message('a1', 'assistant', {
      segments: [
        ...card('c1', { path: 'src/one.ts' }),
        ...card('c2', { path: 'src/one.ts' }),
      ] as Message['segments'],
    });
    expect(extractMessageToolFiles(msg)).toEqual(['src/one.ts']);
  });

  it('falls back to the view model when segments are absent', () => {
    const msg = message('a1', 'assistant', {
      segments_vm: {
        items: [
          {
            kind: 'toolCard',
            id: 'c1',
            server: 'fs',
            tool: 'read',
            status: 'success',
            args: { path: 'src/vm.ts' },
          },
        ],
        flags: { isThinking: false, isComplete: true, hasToolCalls: true },
      },
    });
    expect(extractMessageToolFiles(msg)).toEqual(['src/vm.ts']);
  });

  it('ignores non-tool segments and messages without cards', () => {
    const withText = message('a1', 'assistant', {
      segments: [{ kind: 'text', text: 'plain' }],
    });
    expect(extractMessageToolFiles(withText)).toEqual([]);
    expect(extractMessageToolFiles(message('a2', 'user'))).toEqual([]);
  });
});

describe('buildContextHistoryFiles', () => {
  it('stays index-aligned with the user/assistant latest-version projection', () => {
    const messages: Message[] = [
      message('u1', 'user'),
      message('a1', 'assistant', {
        segments: card('c1', { path: 'src/one.ts' }),
      }),
      message('s1', 'system' as Message['role']),
      message('u2', 'user', { segments: card('c2', { path: 'src/two.ts' }) }),
    ];
    const files = buildContextHistoryFiles(messages);
    // The history projection skips non user/assistant roles, so the sidecar
    // skips them too: one entry per projected history message.
    expect(files).toEqual([[], ['src/one.ts'], ['src/two.ts']]);
  });

  it('reads files from the latest version of a version group only', () => {
    const messages: Message[] = [
      message('u1', 'user'),
      message('a-old', 'assistant', {
        version_group_id: 'g1',
        version_index: 0,
        segments: card('c1', { path: 'src/old.ts' }),
      }),
      message('a-new', 'assistant', {
        version_group_id: 'g1',
        version_index: 1,
        segments: card('c2', { path: 'src/new.ts' }),
      }),
    ];
    const files = buildContextHistoryFiles(messages);
    expect(files).toEqual([[], ['src/new.ts']]);
  });

  it('returns an empty list for an empty conversation', () => {
    expect(buildContextHistoryFiles([])).toEqual([]);
  });
});
