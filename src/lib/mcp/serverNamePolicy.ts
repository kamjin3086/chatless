import { normalizeServerName } from "./toolNaming";
import { ANDROID_COUNTDOWN_SERVER } from './nativeTools/androidCountdown';
import { ANDROID_DIRECTORY_SERVER } from './nativeTools/androidDirectory';
import { ANDROID_DOCUMENT_SERVER } from './nativeTools/androidDocument';
import { ANDROID_PHOTOS_SERVER } from './nativeTools/androidPhotos';
import { isAndroidTauri } from '@/lib/utils/runtimePlatform';

export const RESERVED_MCP_SERVER_NAMES = new Set(['filesystem', 'skills', 'web_search', 'shell_executor']);

/**
 * Whether a name belongs to the app rather than to a user-configured MCP server.
 * Android's native servers exist only on the phone, so they are claimed only there:
 * a desktop user may still call a server `android_countdown`.
 */
export function isReservedMcpServerName(name: string): boolean {
  const n = String(name || '').trim().toLowerCase();
  if (RESERVED_MCP_SERVER_NAMES.has(n)) return true;
  return isAndroidTauri() && n === ANDROID_COUNTDOWN_SERVER;
}

export type ServerRename = { from: string; to: string; reason: 'reserved' | 'duplicate' };

function isReserved(name: string): boolean {
  return isReservedMcpServerName(name);
}

export type ServerRename = { from: string; to: string; reason: 'reserved' | 'duplicate' };

export function isReservedMcpServerName(name: string): boolean {
  const normalizedName = String(name || '').toLowerCase();
  return RESERVED_MCP_SERVER_NAMES.has(normalizedName)
    || normalizedName === ANDROID_DOCUMENT_SERVER
    || normalizedName === ANDROID_DIRECTORY_SERVER
    || normalizedName === ANDROID_PHOTOS_SERVER
    || (normalizedName === ANDROID_COUNTDOWN_SERVER && isAndroidTauri());
}

function candidateExternalName(base: string): string {
  return `${base}_external`;
}

export function resolveNonConflictingServerName(params: {
  desiredName: string;
  existingNames: Iterable<string>;
  /**
   * Names claimed by builtin extensions (registry.serverClaim spellings).
   * Passed in by the call site so this module stays import-free of the
   * extension tree (serverNamePolicy ← extensions/registry is already an
   * edge; making it a cycle through assembly would be worse). A claimed
   * name renames exactly like a reserved one: the bridge would route it
   * before the external adapter, so keeping it means a silently uncallable
   * server.
   */
  claimedNames?: Iterable<string>;
}): { name: string; renames: ServerRename[] } {
  const desired = String(params.desiredName || '').trim();
  const existing = new Set(Array.from(params.existingNames || []).map((s) => String(s)));
  const claimed = new Set(
    Array.from(params.claimedNames || []).map((s) =>
      String(s || '').trim().toLowerCase(),
    ),
  );
  const renames: ServerRename[] = [];

  if (!desired) return { name: '', renames };

  let name = desired;
  const isClaimed = (n: string) =>
    claimed.has(String(n).trim().toLowerCase()) ||
    claimed.has(normalizeServerName(n));
  if (isReserved(name) || isClaimed(name)) {
    const base = String(name).trim();
    name = candidateExternalName(base);
    renames.push({ from: desired, to: name, reason: 'reserved' });
  }

  if (!existing.has(name)) return { name, renames };

  // duplicate: add numeric suffix
  let i = 2;
  let next = `${name}_${i}`;
  while (existing.has(next)) {
    i += 1;
    next = `${name}_${i}`;
  }
  renames.push({ from: desired, to: next, reason: renames.length ? renames[0].reason : 'duplicate' });
  return { name: next, renames };
}

export function normalizeSavedServers<T extends { name: string }>(
  list: T[],
  /** Claimed extension spellings (assembly.claimedExternalServerNames). */
  claimedNames?: Iterable<string>,
): { list: T[]; renames: ServerRename[] } {
  const out: T[] = [];
  const used = new Set<string>();
  const renames: ServerRename[] = [];

  for (const item of Array.isArray(list) ? list : []) {
    const desired = String(item?.name || '').trim();
    if (!desired) continue;
    const { name, renames: rs } = resolveNonConflictingServerName({
      desiredName: desired,
      existingNames: used,
      claimedNames,
    });
    if (!name) continue;
    used.add(name);
    if (rs.length) renames.push(...rs);
    out.push({ ...(item as any), name });
  }

  return { list: out, renames };
}

