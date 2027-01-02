import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';

export function isAndroidRuntime(): boolean {
  try {
    return platform() === 'android';
  } catch {
    return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
  }
}

/** Only inside the Tauri WebView on Android, where the native commands exist. */
export function isAndroidTauri(): boolean {
  try {
    return isTauri() && platform() === 'android';
  } catch {
    return false;
  }
}

export function isMobileRuntime(): boolean {
  try {
    const os = platform();
    return os === 'android' || os === 'ios';
  } catch {
    // The OS plugin is not injected outside the Tauri WebView.
    return typeof navigator !== 'undefined' && /android|iphone|ipad/i.test(navigator.userAgent);
  }
}

export type RuntimePlatform = 'windows' | 'macos' | 'linux' | 'android' | 'unknown';

/**
 * Best-effort runtime platform detection.
 * - In Tauri: prefers @tauri-apps/plugin-os
 * - In browser/unknown env: falls back to navigator.userAgent heuristics
 */
export async function getRuntimePlatform(): Promise<RuntimePlatform> {
  // 1) Tauri plugin-os (best signal)
  try {
    const mod: any = await import('@tauri-apps/plugin-os');
    const p = typeof mod.platform === 'function' ? mod.platform() : undefined;
    const v = String(p || '').toLowerCase();
    if (v === 'windows') return 'windows';
    if (v === 'macos' || v === 'darwin') return 'macos';
    if (v === 'android') return 'android';
    if (v === 'ios') return 'android';
    if (v === 'linux') return 'linux';
  } catch {
    // ignore
  }

  // 2) Browser heuristics
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string') {
      const ua = navigator.userAgent.toLowerCase();
      if (ua.includes('windows')) return 'windows';
      if (ua.includes('mac os') || ua.includes('macintosh') || ua.includes('darwin')) return 'macos';
      // An Android WebView says "Linux; Android 14" in the same breath, so this
      // has to be checked before the bare `linux` below, or the phone reports a
      // desktop Linux and the model starts planning `bash` commands.
      if (ua.includes('android')) return 'android';
      if (ua.includes('iphone') || ua.includes('ipad')) return 'android';
      if (ua.includes('linux')) return 'linux';
    }
  } catch {
    // ignore
  }

  return 'unknown';
}
