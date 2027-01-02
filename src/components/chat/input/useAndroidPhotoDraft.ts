import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  acquireAndroidPhoto,
  type AndroidPhoto,
  type AndroidPhotoSource,
} from '@/lib/android/androidPhoto';
import {
  type AndroidPhotoDraftHandoff,
  submitAndroidPhotoDraft,
} from '@/lib/android/androidPhotoDraftHandoff';
import {
  type AndroidPhotoDraftSnapshot,
  type AndroidPhotoRecipient,
  type AndroidPhotoSendOptions,
  type AndroidPhotoSendCallbacks,
  resolveAndroidPhotoRoute,
  shouldClearPhotoDraft,
} from '@/lib/android/androidPhotoSend';

export type AndroidPhotoFeedback =
  | 'checking'
  | 'supported'
  | 'unsupported'
  | 'busy'
  | 'other_attachment'
  | 'acquiring'
  | 'unavailable'
  | 'unreadable'
  | 'too_large'
  | 'recipient_changed'
  | 'not_accepted';

const noHandoff = () => () => {};
const noHandoffSnapshot = () => null;

export function useAndroidPhotoDraft(
  conversationId: string | null,
  text: string,
  providerName: string | undefined,
  modelId: string | undefined,
  handoff: AndroidPhotoDraftHandoff | undefined,
  restoreText: (text: string) => void,
  clearText: (id: string) => void,
  hasOtherAttachment = false,
) {
  const [draft, setDraft] = useState<{
    conversationId: string | null;
    photo: AndroidPhoto;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    conversationId: string | null;
    message: AndroidPhotoFeedback;
  } | null>(null);
  const [support, setSupport] = useState<{
    providerName: string;
    modelId: string;
    recipient: AndroidPhotoRecipient | null;
  } | null>(null);
  const [acquiring, setAcquiring] = useState(false);
  const [sending, setSending] = useState(false);
  const pending = useRef<object | null>(null);
  const readHandoff = useCallback(
    () => handoff?.read(conversationId) ?? null,
    [handoff, conversationId],
  );
  const incoming = useSyncExternalStore(
    handoff?.subscribe ?? noHandoff,
    readHandoff,
    noHandoffSnapshot,
  );
  const photo = draft?.conversationId === conversationId ? draft.photo : null;
  const textRevision = useMemo(() => ({}), [conversationId, text]);
  const snapshot = photo ? { photo, textRevision } : null;
  const checked =
    support?.providerName === providerName && support?.modelId === modelId
      ? support
      : null;
  const recipient = photo ? (checked?.recipient ?? null) : null;
  const current = useRef({ conversationId, snapshot, recipient, text });
  useLayoutEffect(() => {
    current.current = { conversationId, snapshot, recipient, text };
  });

  useLayoutEffect(() => {
    if (!handoff || !incoming || handoff.read(conversationId) !== incoming)
      return;
    handoff.remove(incoming);
    // A replacement draft belongs to the user, not the failed request.
    if (photo || text || hasOtherAttachment || acquiring) return;
    setDraft({ conversationId, photo: incoming.photo });
    if (incoming.text) restoreText(incoming.text);
    if (incoming.feedback)
      setFeedback({ conversationId, message: incoming.feedback });
  }, [
    handoff,
    incoming,
    conversationId,
    photo,
    text,
    hasOtherAttachment,
    acquiring,
    restoreText,
  ]);

  useEffect(() => {
    if (!photo || !providerName || !modelId) return;
    let cancelled = false;
    const resolve = () => {
      void resolveAndroidPhotoRoute(providerName, modelId).then((route) => {
        if (!cancelled) {
          setSupport({
            providerName,
            modelId,
            recipient: route ? { providerName, modelId, route } : null,
          });
        }
      });
    };
    resolve();
    return () => {
      cancelled = true;
    };
  }, [photo, providerName, modelId]);

  async function acquire(source: AndroidPhotoSource) {
    if (pending.current) return;
    pending.current = {};
    setAcquiring(true);
    setFeedback(null);
    try {
      const result = await acquireAndroidPhoto(source);
      if (current.current.conversationId !== conversationId) return;
      if (result.status === 'selected') {
        setDraft({ conversationId, photo: result.photo });
      } else if (result.status !== 'cancelled') {
        setFeedback({ conversationId, message: result.status });
      }
    } finally {
      pending.current = null;
      setAcquiring(false);
    }
  }

  async function submit(
    submitted: AndroidPhotoDraftSnapshot,
    content: string,
    send: (
      content: string,
      options: AndroidPhotoSendOptions & AndroidPhotoSendCallbacks,
    ) => void | Promise<void>,
  ) {
    if (
      pending.current ||
      !recipient ||
      current.current.recipient !== recipient ||
      !shouldClearPhotoDraft(current.current.snapshot, submitted)
    )
      return;
    const token = {};
    pending.current = token;
    const release = () => {
      if (pending.current !== token) return;
      pending.current = null;
      setSending(false);
    };
    setSending(true);
    setFeedback(null);
    try {
      const rejection = await submitAndroidPhotoDraft({
        submitted,
        recipient,
        content,
        send,
        readCurrent: () => current.current,
        handoff,
        acknowledge: (id) => {
          setDraft((previous) =>
            previous?.photo === submitted.photo ? null : previous,
          );
          if (shouldClearPhotoDraft(current.current.snapshot, submitted))
            clearText(id);
          release();
        },
      });
      if (rejection && current.current.snapshot?.photo === submitted.photo) {
        setFeedback({ conversationId, message: rejection });
      }
    } finally {
      release();
    }
  }

  return {
    snapshot,
    recipient,
    acquiring,
    sending,
    acquire,
    submit,
    remove: () => {
      setDraft(null);
      setFeedback(null);
    },
    feedback:
      feedback?.conversationId === conversationId ? feedback.message : null,
    support: checked?.recipient
      ? 'supported'
      : checked || !modelId || !providerName
        ? 'unsupported'
        : 'checking',
  } as const;
}
