"use client";

import React, { useMemo } from 'react';
import type { Message } from '@/types/chat';
import { resolveVersionedIndex, type VersionPick } from '@/lib/chat/versionSelection';
import { ChatMessage } from './ChatMessage';

interface VersionedAssistantGroupProps {
  versions: Message[]; // 按时间/版本序升序
  onEditMessage: (messageId: string, content: string) => void;
  onRetryMessage?: (messageId: string) => void;
  onSaveThinkingDuration?: (messageId: string, duration: number) => void;
  /** Chat the list renders; a version pick only applies while it was made in this chat. */
  chatId?: string;
  /**
   * The user's manual pick for this group, held by ChatMessageList: react-virtuoso
   * unmounts group items outside the viewport and component-local state died with them
   * (#214), so the list owns the pick and an unmount/remount restores it. undefined means
   * auto-newest; the pick itself is validated here at render time (see resolveVersionedIndex).
   */
  versionPick?: VersionPick | null;
  /** Reports the picked message id upward when the user switches versions (clamped at the edges). */
  onSelectVersion?: (messageId: string) => void;
}

export function VersionedAssistantGroup({
  versions,
  onEditMessage,
  onRetryMessage,
  onSaveThinkingDuration,
  chatId,
  versionPick,
  onSelectVersion,
}: VersionedAssistantGroupProps) {
  const sorted = useMemo(() => {
    const list = [...versions];
    list.sort((a, b) => (a.version_index ?? 0) - (b.version_index ?? 0));
    return list;
  }, [versions]);

  // Newest version by default; the manual pick wins while it still applies, otherwise the
  // newest takes over (retry, deleted pick, foreign chat).
  const index = resolveVersionedIndex(sorted, versionPick ?? undefined, chatId ?? '');
  const current = index >= 0 ? sorted[index] : undefined;

  const go = (delta: number) => {
    const nextIndex = Math.min(sorted.length - 1, Math.max(0, index + delta));
    const next = sorted[nextIndex];
    // Clamped to the same position means nothing to report; avoid a pointless state update.
    if (next && next.id !== current?.id) onSelectVersion?.(next.id);
  };

  if (!current) return null;

  return (
    <div className="w-full" data-message-id={current.id}>
      {/* key=current.id: switching versions remounts ChatMessage and its whole subtree,
          so instance-level state of the streaming renderer / segments view model cannot
          leak across versions (#214). */}
      <ChatMessage
        key={current.id}
        id={current.id}
        content={current.content}
        role={current.role}
        timestamp={new Date(current.created_at).toISOString()}
        settledAt={current.updated_at}
        model={current.model}
        onEdit={() => onEditMessage(current.id, current.content)}
        onRetry={onRetryMessage ? (() => onRetryMessage(current.id)) : undefined}
        status={current.status}
        thinking_duration={current.thinking_duration}
        thinking_start_time={current.thinking_start_time}
        onSaveThinkingDuration={onSaveThinkingDuration}
        documentReference={current.document_reference as any}
        contextData={current.context_data}
        knowledgeBaseReference={current.knowledge_base_reference as any}
        citations={current.citations}
        images={current.images}
        segments={current.segments}
        viewModel={current.segments_vm}
        version_group_id={current.version_group_id}
        version_index={current.version_index}
        // current is the displayed position + 1, not version_index + 1: version_index can
        // have gaps, which would otherwise show labels like "6 / 3".
        versionControls={{ current: index + 1, total: sorted.length, onPrev: () => go(-1), onNext: () => go(1) }}
      />
    </div>
  );
}