import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { platform } from '@tauri-apps/plugin-os';
import { detectTauriEnvironment } from '@/lib/utils/environment';
import { linkOpener } from '../linkOpener';

// The Android branch must reach the app-defined `open_android_web_url` command
// (Rust side routes through app.opener(), which on Android goes to the
// OpenerPlugin ACTION_VIEW intent). The plugin's own `open_url` IPC command
// calls the desktop-only `open::that_detached` free function, so on Android it
// must never be used for web URLs.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: vi.fn() }));
vi.mock('@/lib/utils/environment', () => ({ detectTauriEnvironment: vi.fn() }));

const windowOpen = vi.fn(() => ({}));

function stubWindow(): void {
  (globalThis as { window?: unknown }).window = { open: windowOpen };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(detectTauriEnvironment).mockResolvedValue(true);
  vi.mocked(platform).mockReturnValue('linux');
  vi.mocked(invoke).mockResolvedValue(undefined);
  vi.mocked(openUrl).mockResolvedValue(undefined);
});

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

it('opens http(s) links on Android through the native android web url command', async () => {
  vi.mocked(platform).mockReturnValue('android');

  expect(await linkOpener.openLink('https://example.com/docs')).toBe(true);

  expect(invoke).toHaveBeenCalledWith('open_android_web_url', {
    url: 'https://example.com/docs',
  });
  expect(openUrl).not.toHaveBeenCalled();
});

it('keeps non-web schemes on the plugin opener path on Android', async () => {
  vi.mocked(platform).mockReturnValue('android');

  expect(await linkOpener.openLink('mailto:support@example.com')).toBe(true);

  expect(invoke).not.toHaveBeenCalled();
  expect(openUrl).toHaveBeenCalledWith('mailto:support@example.com');
});

it('rejects invalid URLs on Android before invoking anything', async () => {
  vi.mocked(platform).mockReturnValue('android');

  expect(await linkOpener.openLink('not a url')).toBe(false);

  expect(invoke).not.toHaveBeenCalled();
  expect(openUrl).not.toHaveBeenCalled();
});

it('never logs the URL value', async () => {
  vi.mocked(platform).mockReturnValue('android');
  const logs: unknown[] = [];
  const logSpy = vi
    .spyOn(console, 'log')
    .mockImplementation((...args: unknown[]) => {
      logs.push(...args);
    });
  const errorSpy = vi
    .spyOn(console, 'error')
    .mockImplementation((...args: unknown[]) => {
      logs.push(...args);
    });

  await linkOpener.openLink('https://example.com/secret-token');

  expect(logs.map(String).join('\n')).not.toContain('secret-token');
  logSpy.mockRestore();
  errorSpy.mockRestore();
});

it('returns false when the native android command fails', async () => {
  vi.mocked(platform).mockReturnValue('android');
  vi.mocked(invoke).mockRejectedValue(new Error('boom'));

  expect(await linkOpener.openLink('https://example.com/docs')).toBe(false);
});

it('keeps the opener plugin path on desktop Tauri', async () => {
  expect(await linkOpener.openLink('https://example.com/docs')).toBe(true);

  expect(openUrl).toHaveBeenCalledWith('https://example.com/docs');
  expect(invoke).not.toHaveBeenCalled();
});

it('falls back to window.open outside Tauri', async () => {
  vi.mocked(detectTauriEnvironment).mockResolvedValue(false);
  stubWindow();

  expect(await linkOpener.openLink('https://example.com/docs')).toBe(true);

  expect(windowOpen).toHaveBeenCalledWith(
    'https://example.com/docs',
    '_blank',
    'noopener,noreferrer',
  );
  expect(openUrl).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
