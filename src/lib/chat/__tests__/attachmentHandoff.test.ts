import { describe, expect, it, vi } from 'vitest';
import {
  createAttachmentHandoff,
  sendFileDraft,
  type FileDraft,
} from '../attachmentHandoff';

const image: FileDraft = {
  text: 'question',
  images: [
    { name: 'photo', dataUrl: 'data:image/jpeg;base64,abc', fileSize: 3 },
  ],
  document: null,
};
const document: FileDraft = {
  text: '',
  images: [],
  document: {
    name: 'notes.txt',
    content: 'note',
    fullContent: 'note',
    summary: '',
    fileSize: 4,
    bytes: new Uint8Array(4),
  },
};

describe.each([image, document])('one-shot attachment delivery', (draft) => {
  it('restores the exact submitted payload only in the owning conversation after an early failure', async () => {
    const files = createAttachmentHandoff<FileDraft>();
    const detach = vi.fn();
    await expect(
      sendFileDraft(files, draft, detach, async (callbacks) => {
        expect(detach).not.toHaveBeenCalled();
        callbacks.onAttachmentStored?.('new');
        expect(detach).toHaveBeenCalledExactlyOnceWith('new');
        expect(files.read('new')).toBeNull();
        throw new Error('rejected');
      }),
    ).rejects.toThrow('rejected');
    expect(files.read('new')).toMatchObject(draft);
    expect(files.read('other')).toBeNull();
  });
  it('does not restore an accepted payload on a subsequent error', async () => {
    const files = createAttachmentHandoff<FileDraft>();
    await expect(
      sendFileDraft(files, draft, vi.fn(), async (callbacks) => {
        callbacks.onAttachmentStored?.('chat');
        callbacks.onAttachmentAccepted?.('chat');
        throw new Error('late error');
      }),
    ).rejects.toThrow('late error');
    expect(files.read('chat')).toBeNull();
  });
  it('does not consume a rejected preflight or overwrite a newer submission', async () => {
    const files = createAttachmentHandoff<FileDraft>();
    const detach = vi.fn();
    await sendFileDraft(files, draft, detach, () => {});
    expect(detach).not.toHaveBeenCalled();
    await sendFileDraft(files, draft, detach, async (callbacks) => {
      callbacks.onAttachmentStored?.('chat');
      await sendFileDraft(files, { ...draft, text: 'newer' }, detach, (next) =>
        next.onAttachmentStored?.('chat'),
      );
    });
    expect(files.read('chat')?.text).toBe('newer');
  });
});
