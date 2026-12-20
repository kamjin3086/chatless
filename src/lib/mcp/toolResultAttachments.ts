import { appDataDir, join } from '@tauri-apps/api/path';
import { mkdir, readTextFile, writeTextFile } from '@tauri-apps/plugin-fs';
import { DatabaseService } from '@/lib/database/services/DatabaseService';
import { drainPendingToolResultCleanup } from '@/lib/mcp/toolResultCleanup';
import { generateId } from '@/lib/utils/id';
import { sha256Hex } from '@/lib/utils/sha256';

const INLINE_LIMIT = 16_000;
/// Preview budget split between the start and the end of a large result: the
/// error that matters usually prints last.
const PREVIEW_HEAD = 4_000;
const PREVIEW_TAIL = 4_000;

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Slice by index without splitting a surrogate pair.
 *
 * Cutting a pair leaves a lone surrogate in the string.  Once serialized into a
 * request body that becomes a `\udXXX` escape the provider cannot encode, and
 * real endpoints reject the whole request with HTTP 400 ("chat template
 * rejected the request").  Emoji in file names and tool output are common far
 * below the preview boundary, so every slice that feeds the model must be
 * pair-aware.
 */
export function safeSlice(text: string, start: number, end?: number): string {
  let from = Math.max(0, Math.floor(start));
  let to = Math.min(text.length, Math.floor(end ?? text.length));
  if (from > 0 && from < text.length && isLowSurrogate(text.charCodeAt(from))) from -= 1;
  if (to > 0 && to < text.length && isLowSurrogate(text.charCodeAt(to))) to -= 1;
  if (to < from) return '';
  return text.slice(from, to);
}

export function buildResultPreview(serialized: string): string {
  if (serialized.length <= PREVIEW_HEAD + PREVIEW_TAIL) return serialized;
  const head = safeSlice(serialized, 0, PREVIEW_HEAD);
  const tail = safeSlice(serialized, serialized.length - PREVIEW_TAIL);
  const omitted = serialized.length - head.length - tail.length;
  return `${head}\n[…已省略 ${omitted} 字符，完整内容见附件…]\n${tail}`;
}

/**
 * Mirrors `is_safe_path_segment` in `src-tauri/src/tool_result_cleanup.rs`
 * so a malformed id cannot steer the write outside the `tool-results` root
 * and the native cleanup would reject the same id.
 */
function isSafeSegment(value: string): boolean {
  return value.length > 0 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
}

/**
 * Re-queues a conversation whose tool-result write failed after the
 * conversation was deleted (or retired from the queue by a drain): the
 * failed write may have left an orphan file behind. One atomic statement:
 * the NOT EXISTS guard on conversations keeps a live conversation out of
 * the queue, and INSERT OR IGNORE absorbs a concurrent drain or a second
 * late writer. Every error is swallowed: the caller's original failure is
 * what must propagate.
 */
async function reenqueueOrphanCleanup(conversationId: string): Promise<void> {
  try {
    const db = DatabaseService.getInstance().getDbManager();
    await db.execute(
      `INSERT OR IGNORE INTO pending_tool_result_cleanup (conversation_id)
       SELECT ? WHERE NOT EXISTS (SELECT 1 FROM conversations WHERE id = ?)`,
      [conversationId, conversationId],
    );
    await drainPendingToolResultCleanup().catch(() => undefined);
  } catch {
    // The queue table or database may be unavailable (pre-migration); the
    // original write error still propagates to the caller.
  }
}

export async function externalizeLargeToolResult(params: {
  conversationId: string; runId: string; callId: string; output: unknown;
}): Promise<unknown> {
  const serialized = typeof params.output === 'string' ? params.output : JSON.stringify(params.output);
  if (!serialized || serialized.length <= INLINE_LIMIT || typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return params.output;
  }
  if (!isSafeSegment(params.conversationId) || !isSafeSegment(params.runId)) {
    throw new Error('unsafe tool-result path rejected');
  }
  const id = `result_${generateId()}`;
  const directory = await join(await appDataDir(), 'tool-results', params.conversationId, params.runId);
  try {
    await mkdir(directory, { recursive: true });
    const filePath = await join(directory, `${id}.txt`);
    await writeTextFile(filePath, serialized);
    const db = DatabaseService.getInstance().getDbManager();
    await db.execute(`INSERT INTO tool_result_attachments
    (id, conversation_id, run_id, call_id, file_path, byte_size, content_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, params.conversationId, params.runId, params.callId,
    filePath, new TextEncoder().encode(serialized).length, await sha256Hex(serialized), Date.now()]);
  } catch (error) {
    // A failed write can leave an orphan file behind a conversation that is
    // already gone; re-queue it so the next drain removes the residue.
    await reenqueueOrphanCleanup(params.conversationId);
    throw error;
  }
  return { ok: true, truncated: true, attachmentId: id, totalChars: serialized.length,
    preview: buildResultPreview(serialized), message: 'The full tool result was saved. Use tool_result__read for more of it.' };
}

export async function readToolResultAttachment(params: {
  id: string; conversationId: string; runId: string; offset?: number; limit?: number;
}) {
  const db = DatabaseService.getInstance().getDbManager();
  const rows = await db.select<{ file_path: string; byte_size: number }>(`WITH RECURSIVE lineage(id) AS (
      SELECT ? UNION SELECT r.parent_run_id FROM agent_runs r JOIN lineage l ON r.id = l.id
      WHERE r.parent_run_id IS NOT NULL
    )
    SELECT a.file_path, a.byte_size FROM tool_result_attachments a JOIN lineage l ON l.id = a.run_id
    WHERE a.id = ? AND a.conversation_id = ? LIMIT 1`,
    [params.runId, params.id, params.conversationId]);
  if (!rows.length) return { ok: false, error: 'RESULT_ATTACHMENT_NOT_FOUND' };
  const content = await readTextFile(rows[0].file_path);
  const offset = Math.max(0, Math.floor(params.offset || 0));
  const limit = Math.min(16000, Math.max(1000, Math.floor(params.limit || 8000)));
  const text = safeSlice(content, offset, offset + limit);
  return { ok: true, attachmentId: params.id, offset, text,
    nextOffset: offset + text.length < content.length ? offset + text.length : undefined,
    complete: offset + text.length >= content.length };
}
