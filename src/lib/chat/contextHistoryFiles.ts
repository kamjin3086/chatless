import { extractToolArgumentFiles } from '@/lib/mcp/pipeline/context/touchedFiles';
import type { Message } from '@/types/chat';
import { getLatestVersionMessages } from './MessageVersionHelper';

/**
 * Per-message tool-file sidecar for compaction.
 *
 * The history projection (buildContextHistory) keeps role/content only, so the
 * files a turn touched cannot be recovered from it. This builds one file list
 * per history message - aligned index-for-index with that projection - from
 * the tool cards the conversation itself recorded: `segments` when present,
 * otherwise the read-only view model's items. Each card's args go through the
 * shared mechanical extractor; compaction consumes only the covered prefix, so
 * lists beyond the summary never enter a checkpoint.
 */

/** Tool-card args of one message, in call order, from segments or the view model. */
function toolCardArgs(message: Message): Array<Record<string, unknown>> {
  const segments = message.segments;
  if (segments && segments.length > 0) {
    return segments.flatMap((segment) =>
      segment.kind === 'toolCard' ? [segment.args ?? {}] : [],
    );
  }
  const items = message.segments_vm?.items;
  if (items && items.length > 0) {
    return items.flatMap((item) =>
      item.kind === 'toolCard' ? [item.args ?? {}] : [],
    );
  }
  return [];
}

/** Files one message's tool cards touched, deduplicated, in call order. */
export function extractMessageToolFiles(message: Message): readonly string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const args of toolCardArgs(message)) {
    for (const file of extractToolArgumentFiles(args)) {
      if (seen.has(file)) continue;
      seen.add(file);
      files.push(file);
    }
  }
  return files;
}

/**
 * One file list per history message, aligned with buildContextHistory's output:
 * latest versions only, user/assistant turns only. A caller that excludes
 * messages first (a trailing in-flight assistant, a retry cutoff) must pass
 * the same excluded list so the two projections stay index-identical.
 */
export function buildContextHistoryFiles(
  messages: Message[],
): readonly (readonly string[])[] {
  const latest = getLatestVersionMessages(messages || []);
  const files: (readonly string[])[] = [];
  for (const message of latest) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    files.push(extractMessageToolFiles(message));
  }
  return files;
}
