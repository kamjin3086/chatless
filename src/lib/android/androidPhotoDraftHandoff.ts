import { createAttachmentHandoff } from '@/lib/chat/attachmentHandoff';
import type { AndroidPhoto } from '@/lib/android/androidPhoto';
import {
  type AndroidPhotoDraftSnapshot,
  type AndroidPhotoRecipient,
  type AndroidPhotoSendCallbacks,
  type AndroidPhotoSendOptions,
  AndroidPhotoSendRejection,
  sendAndroidPhoto,
  shouldClearPhotoDraft,
} from '@/lib/android/androidPhotoSend';

interface AndroidPhotoHandoffDraft {
  photo: AndroidPhoto;
  text: string;
}

export function createAndroidPhotoDraftHandoff() {
  return createAttachmentHandoff<
    AndroidPhotoHandoffDraft,
    AndroidPhotoSendRejection['reason']
  >();
}

export type AndroidPhotoDraftHandoff = ReturnType<
  typeof createAndroidPhotoDraftHandoff
>;

export async function submitAndroidPhotoDraft({
  submitted,
  recipient,
  content,
  readCurrent,
  send,
  acknowledge,
  handoff,
}: {
  submitted: AndroidPhotoDraftSnapshot;
  recipient: AndroidPhotoRecipient;
  content: string;
  readCurrent: () => {
    snapshot: AndroidPhotoDraftSnapshot | null;
    text: string;
  };
  send: (
    message: string,
    options: AndroidPhotoSendOptions & AndroidPhotoSendCallbacks,
  ) => void | Promise<void>;
  acknowledge: (id: string) => void;
  handoff?: AndroidPhotoDraftHandoff;
}): Promise<AndroidPhotoSendRejection['reason'] | undefined> {
  let transferred: ReturnType<AndroidPhotoDraftHandoff['offer']> | undefined;
  const submittedText = readCurrent().text;
  let rejection: AndroidPhotoSendRejection['reason'] | undefined;
  try {
    await sendAndroidPhoto(
      submitted.photo,
      content,
      recipient,
      (message, options) =>
        send(message, {
          ...options,
          onAndroidPhotoConversationCreated(id) {
            if (!handoff) return;
            const current = readCurrent();
            if (current.snapshot?.photo === submitted.photo) {
              transferred = handoff.offer(id, {
                photo: submitted.photo,
                text: submittedText,
              });
            }
          },
          onAttachmentStored(id) {
            if (!handoff) return;
            transferred ??= handoff.offer(id, {
              photo: submitted.photo,
              text: submittedText,
            });
            acknowledge(id);
          },
          onAndroidPhotoAccepted(id) {
            if (transferred) {
              if (transferred.conversationId === id) {
                handoff?.acknowledge(transferred);
                transferred = undefined;
              }
            } else if (
              shouldClearPhotoDraft(readCurrent().snapshot, submitted)
            ) {
              acknowledge(id);
            }
          },
        }),
    );
  } catch (error) {
    rejection =
      error instanceof AndroidPhotoSendRejection
        ? error.reason
        : 'not_accepted';
  } finally {
    if (transferred) handoff?.finish(transferred, rejection);
  }
  return rejection;
}
