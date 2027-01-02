import { expect, it, vi } from 'vitest';
import {
  createAndroidPhotoDraftHandoff,
  submitAndroidPhotoDraft,
} from '@/lib/android/androidPhotoDraftHandoff';
import { AndroidPhotoSendRejection } from '@/lib/android/androidPhotoSend';

it('retains the first photo and question in the created chat after rejection for retry', async () => {
  const handoff = createAndroidPhotoDraftHandoff();
  const photo = { dataUrl: 'data:image/jpeg;base64,YWJj' };
  const snapshot = { photo, textRevision: {} };
  const text = 'What is this?';
  const recipient = {
    providerName: 'Compatible',
    modelId: 'gpt-4o',
    route: 'openai-compatible',
  } as const;
  const clearOldComposer = vi.fn();

  await expect(
    submitAndroidPhotoDraft({
      submitted: snapshot,
      content: text,
      recipient,
      readCurrent: () => ({ snapshot, text }),
      handoff,
      acknowledge: clearOldComposer,
      send: async (_message, options) => {
        options.onAndroidPhotoConversationCreated?.('created');
        throw new AndroidPhotoSendRejection('not_accepted');
      },
    }),
  ).resolves.toBe('not_accepted');

  const retained = handoff.read('created');
  expect(retained).toMatchObject({
    photo,
    text,
    feedback: 'not_accepted',
  });
  expect(handoff.read('other')).toBeNull();
  expect(clearOldComposer).not.toHaveBeenCalled();
  if (!retained) throw new Error('Expected retained photo draft');

  const retry = { photo: retained.photo, textRevision: {} };
  await expect(
    submitAndroidPhotoDraft({
      submitted: retry,
      content: retained.text,
      recipient,
      readCurrent: () => ({ snapshot: retry, text: retained.text }),
      acknowledge: (id) => {
        expect(id).toBe('created');
        handoff.remove(retained);
      },
      send: async (message, options) => {
        expect(message).toBe('What is this?');
        expect(options.images).toEqual(['data:image/jpeg;base64,YWJj']);
        options.onAndroidPhotoAccepted?.('created');
      },
    }),
  ).resolves.toBeUndefined();
  expect(handoff.read('created')).toBeNull();
});

it('hides the original photo and text while the first send is pending, then restores them on rejection before acknowledgment', async () => {
  const handoff = createAndroidPhotoDraftHandoff();
  const photo = { dataUrl: 'data:image/jpeg;base64,YWJj' };
  const snapshot = { photo, textRevision: {} };
  const text = 'What is this?';
  const recipient = {
    providerName: 'Compatible',
    modelId: 'gpt-4o',
    route: 'openai-compatible',
  } as const;
  const clearOldComposer = vi.fn();
  let pendingRead: ReturnType<typeof handoff.read> | undefined;

  await expect(
    submitAndroidPhotoDraft({
      submitted: snapshot,
      content: text,
      recipient,
      readCurrent: () => ({ snapshot, text }),
      handoff,
      acknowledge: clearOldComposer,
      send: async (_message, options) => {
        options.onAndroidPhotoConversationCreated?.('created');
        pendingRead = handoff.read('created');
        throw new AndroidPhotoSendRejection('not_accepted');
      },
    }),
  ).resolves.toBe('not_accepted');

  // While pending, rendering must not see the original draft again.
  expect(pendingRead?.photo).not.toBe(photo);
  expect(pendingRead?.text).not.toBe(text);

  // Rejection before acknowledgment restores the draft for retry.
  const retained = handoff.read('created');
  expect(retained).toMatchObject({
    photo,
    text,
    feedback: 'not_accepted',
  });
  expect(clearOldComposer).not.toHaveBeenCalled();
});

it('does not restore the photo and text after acceptance even when the send later errors', async () => {
  const handoff = createAndroidPhotoDraftHandoff();
  const photo = { dataUrl: 'data:image/jpeg;base64,YWJj' };
  const snapshot = { photo, textRevision: {} };
  const text = 'What is this?';
  const recipient = {
    providerName: 'Compatible',
    modelId: 'gpt-4o',
    route: 'openai-compatible',
  } as const;
  const clearOldComposer = vi.fn();

  await expect(
    submitAndroidPhotoDraft({
      submitted: snapshot,
      content: text,
      recipient,
      readCurrent: () => ({ snapshot, text }),
      handoff,
      acknowledge: clearOldComposer,
      send: async (_message, options) => {
        options.onAndroidPhotoConversationCreated?.('created');
        options.onAndroidPhotoAccepted?.('created');
        throw new AndroidPhotoSendRejection('not_accepted');
      },
    }),
  ).resolves.toBe('not_accepted');

  const afterError = handoff.read('created');
  expect(afterError?.photo).not.toBe(photo);
  expect(afterError?.text).not.toBe(text);
  expect(afterError).toBeNull();
  expect(clearOldComposer).not.toHaveBeenCalled();
});

it.each([true, false])(
  'detaches an existing chat draft at storage and restores only before acceptance (%s)',
  async (accepted) => {
    const handoff = createAndroidPhotoDraftHandoff();
    const photo = { dataUrl: 'data:image/jpeg;base64,YWJj' };
    const submitted = { photo, textRevision: {} };
    const text = 'Original question';
    const clear = vi.fn();
    let stored = false;
    await submitAndroidPhotoDraft({
      submitted,
      content: text,
      handoff,
      acknowledge: clear,
      recipient: {
        providerName: 'Compatible',
        modelId: 'gpt-4o',
        route: 'openai-compatible',
      },
      readCurrent: () =>
        stored
          ? { snapshot: null, text: 'Next question' }
          : { snapshot: submitted, text },
      send: async (_message, options) => {
        options.onAttachmentStored?.('chat');
        stored = true;
        if (accepted) options.onAndroidPhotoAccepted?.('chat');
        throw new AndroidPhotoSendRejection('not_accepted');
      },
    });
    expect(clear).toHaveBeenCalledExactlyOnceWith('chat');
    if (accepted) expect(handoff.read('chat')).toBeNull();
    else expect(handoff.read('chat')).toMatchObject({ photo, text });
  },
);

it('ignores acknowledgements after the photo was removed or replaced', () => {
  const handoff = createAndroidPhotoDraftHandoff();
  const photo = { dataUrl: 'data:image/jpeg;base64,YWJj' };
  const old = handoff.offer('created', { photo, text: 'Old question' });
  handoff.remove(old);
  const newer = handoff.offer('created', { photo, text: 'New question' });

  handoff.finish(newer);
  handoff.acknowledge(old);
  expect(handoff.read('created')?.submission).toBe(newer.submission);
});
