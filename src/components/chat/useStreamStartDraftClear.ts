import {
  type AndroidPhotoDraftSnapshot,
  shouldClearPhotoDraft,
} from '@/lib/android/androidPhotoSend';
import { useEffect, useRef } from 'react';

/**
 * Clears the composer when a stream actually starts for the conversation on
 * screen (#214 follow-up): the box empties when the reply begins, not when
 * the send is clicked.
 *
 * Each `streamStartCounter` value is handled at most once. The ref starts at
 * the mount-time counter, so a stream that began before this composer existed
 * is history, not an event to replay, and a dependency re-run (conversation
 * switch, height change) cannot clear a draft typed after the stream began.
 * Only the stream's own conversation clears.
 */
export function useStreamStartDraftClear(params: {
  streamStartCounter: number;
  lastStreamConvId: string | null | undefined;
  /** The conversation on screen; the clear only fires for the stream's own. */
  currentConvId: string | null | undefined;
  android: boolean;
  androidPhotoSnapshot: AndroidPhotoDraftSnapshot | null;
  onClear: (convId: string) => void;
}) {
  const {
    streamStartCounter,
    lastStreamConvId,
    currentConvId,
    android,
    androidPhotoSnapshot,
    onClear,
  } = params;
  const handledCounterRef = useRef(streamStartCounter);

  useEffect(() => {
    if (streamStartCounter === handledCounterRef.current) return;
    handledCounterRef.current = streamStartCounter;

    // Android: a photo draft still held is not cleared by the stream start.
    if (android && !shouldClearPhotoDraft(androidPhotoSnapshot)) return;

    if (
      lastStreamConvId &&
      currentConvId &&
      lastStreamConvId === currentConvId
    ) {
      onClear(currentConvId);
    }
  }, [
    streamStartCounter,
    lastStreamConvId,
    currentConvId,
    android,
    androidPhotoSnapshot,
    onClear,
  ]);
}
