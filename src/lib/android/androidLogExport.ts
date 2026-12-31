/**
 * Export and share the Android log ring.
 *
 * Export saves a real `.txt` file to the shared Downloads folder first (through
 * the native Android exporter); only if that is unavailable does it fall back
 * to the download dialog or clipboard. Sharing is an explicit second action:
 * the UI shows the saved filename and a share button that opens the Android
 * share sheet with the latest log content as a file.
 */
import {
  buildLogExportText,
  flushLogRing,
  readLogRing,
} from './androidLogRing';

export type LogExportOutcome =
  | { kind: 'shared' }
  | { kind: 'cancelled' }
  | { kind: 'saved'; name: string }
  | { kind: 'clipboard' }
  | { kind: 'empty' }
  | { kind: 'failed' };

export type LogShareOutcome = 'shared' | 'cancelled' | 'empty' | 'failed';

function isAbort(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: string }).name === 'AbortError'
  );
}

function fileName(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `chatless-android-${stamp}.txt`;
}

function base64FromText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

async function saveNativeLog(
  name: string,
  text: string,
): Promise<string | null> {
  try {
    const { isAndroidRuntime } = await import('@/lib/utils/runtimePlatform');
    if (!isAndroidRuntime()) return null;
    const { invoke } = await import('@tauri-apps/api/core');
    const receipt = await invoke<{ status?: string; name?: string }>(
      'save_android_export_file',
      {
        name,
        mimeType: 'text/plain;charset=utf-8',
        text,
      },
    );
    if (receipt?.status === 'saved') return receipt.name || name;
  } catch {
    // Older hosts without the native save command fall through to the dialog/clipboard.
  }
  return null;
}

export async function exportAndroidLogs(): Promise<LogExportOutcome> {
  await flushLogRing();
  if (readLogRing().length === 0) return { kind: 'empty' };

  const text = await buildLogExportText();
  const name = fileName();

  const nativeName = await saveNativeLog(name, text);
  if (nativeName) return { kind: 'saved', name: nativeName };

  try {
    const { downloadService } = await import('@/lib/utils/downloadService');
    if (await downloadService.downloadText(name, text))
      return { kind: 'saved', name };
  } catch {
    // No save dialog on this host; clipboard is the last resort.
  }

  try {
    await navigator.clipboard.writeText(text);
    return { kind: 'clipboard' };
  } catch {
    return { kind: 'failed' };
  }
}

/** Open the system share sheet for the latest log content as a file. */
export async function shareAndroidLogs(
  name?: string,
): Promise<LogShareOutcome> {
  await flushLogRing();
  if (readLogRing().length === 0) return 'empty';

  const text = await buildLogExportText();
  const filename = name || fileName();

  try {
    const { isAndroidRuntime } = await import('@/lib/utils/runtimePlatform');
    if (isAndroidRuntime()) {
      const { invoke } = await import('@tauri-apps/api/core');
      const receipt = await invoke<{ status?: string }>(
        'share_android_export_file',
        {
          name: filename,
          mimeType: 'text/plain;charset=utf-8',
          base64: base64FromText(text),
        },
      );
      if (receipt?.status === 'shared') return 'shared';
      return 'failed';
    }
  } catch {
    // Fall through to Web Share on hosts without the native exporter.
  }

  try {
    if (typeof navigator !== 'undefined' && typeof File !== 'undefined') {
      const file = new File([text], filename, { type: 'text/plain' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      }
    }
  } catch (error) {
    if (isAbort(error)) return 'cancelled';
  }
  return 'failed';
}
