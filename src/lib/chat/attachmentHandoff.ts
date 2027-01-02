import type { StreamEvent } from '@/lib/llm/types/stream-events';

// Page-owned, in memory only. A first send can replace the entire composer.
// Keep pending payloads out of the render snapshot and ignore stale receipts.
export function createAttachmentHandoff<
  Draft extends object,
  Failure = undefined,
>() {
  type Entry = Draft & {
    conversationId: string;
    submission: object;
    feedback?: Failure;
  };
  const latest = new Map<string, object>();
  const failed = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const remove = (entry: Entry) => {
    if (latest.get(entry.conversationId) !== entry.submission) return;
    latest.delete(entry.conversationId);
    if (failed.delete(entry.conversationId)) notify();
  };
  return {
    read: (id: string | null) => (id ? (failed.get(id) ?? null) : null),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    offer(conversationId: string, draft: Draft): Entry {
      const submission = {};
      latest.set(conversationId, submission);
      if (failed.delete(conversationId)) notify();
      return { ...draft, conversationId, submission };
    },
    acknowledge: remove,
    remove,
    finish(entry: Entry, feedback?: Failure) {
      if (latest.get(entry.conversationId) !== entry.submission) return;
      failed.set(entry.conversationId, { ...entry, feedback });
      notify();
    },
  };
}

export interface FileDraft {
  text: string;
  images: { name: string; dataUrl: string; fileSize: number }[];
  document: {
    name: string;
    content: string;
    fullContent: string;
    summary: string;
    fileSize: number;
    bytes: Uint8Array;
  } | null;
}

export type FileHandoff = ReturnType<typeof createAttachmentHandoff<FileDraft>>;

export function trackAttachmentResponse(onAccepted: () => void) {
  let accepted = false;
  const accept = () => {
    if (accepted) return;
    accepted = true;
    onAccepted();
  };
  return {
    get accepted() {
      return accepted;
    },
    complete(assistantStatus: string | undefined) {
      // Transport EOF alone is not a successful assistant result.
      if (assistantStatus === 'sent') accept();
    },
    event(event: StreamEvent) {
      if (
        ((event.type === 'content_token' || event.type === 'thinking_token') &&
          event.content.trim()) ||
        (event.type === 'tool_call' && event.toolCall.trim())
      ) {
        accept();
      }
    },
  };
}

export interface AttachmentCallbacks {
  onAttachmentStored?: (id: string) => void;
  onAttachmentAccepted?: (id: string) => void;
}

export async function sendFileDraft(
  handoff: FileHandoff,
  draft: FileDraft,
  detach: (id: string) => void,
  send: (callbacks: AttachmentCallbacks) => Promise<void> | void,
) {
  let pending: ReturnType<FileHandoff['offer']> | undefined;
  try {
    await send({
      onAttachmentStored(id) {
        pending = handoff.offer(id, draft);
        detach(id);
      },
      onAttachmentAccepted(id) {
        if (pending?.conversationId === id) {
          handoff.acknowledge(pending);
          pending = undefined;
        }
      },
    });
  } finally {
    if (pending) handoff.finish(pending);
  }
}
