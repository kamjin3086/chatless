import { isAndroidTauri } from '@/lib/utils/runtimePlatform';
import {
  isFilesystemServer,
  isShellServer,
  normalizeServerName,
} from '../toolNaming';

/**
 * The desktop file layer and the process sandbox are not in the Android build at
 * all: `mobile.rs` registers neither the `filesystem_*` commands nor the process
 * ones. A call that gets that far fails while establishing its call-scoped grant,
 * which reads to the model like a bad path, so the phone neither advertises these
 * servers nor runs them.
 *
 * One predicate answers both halves, so a tool cannot come back on one side only.
 */
export function isMobileUnsupportedServer(server: string): boolean {
  const srv = normalizeServerName(server);
  return isFilesystemServer(srv) || isShellServer(srv);
}

/** Why the call is not available here, or `undefined` when it may run. */
export function mobileUnsupportedReason(
  server: string,
  tool: string,
): string | undefined {
  if (!isAndroidTauri() || !isMobileUnsupportedServer(server)) return undefined;
  const kind = isShellServer(normalizeServerName(server))
    ? 'shell'
    : 'filesystem';
  // Model-facing, but also repeated by small models to the person. Keep the fact
  // and the next step plain; never make the user read a backend/error-code name.
  return (
    'This action is not available on this Android phone. Do not use desktop shell or ' +
    'filesystem tools here. Use the Android folder tools for folders the user attached, ' +
    'and the built-in calculation tool for computing. Reply in plain language and do not ' +
    'mention tool names, error codes or backend details.'
  );
}
