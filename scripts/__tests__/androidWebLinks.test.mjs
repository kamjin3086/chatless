import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('registers a web-only Android command using the mobile opener handle', () => {
  const mobile = readFileSync(
    new URL('../../src-tauri/src/mobile.rs', import.meta.url),
    'utf8',
  );
  expect(mobile).toMatch(/generate_handler!\[[\s\S]*?\bopen_android_web_url,/);
  const command = mobile
    .split('async fn open_android_web_url(')[1]
    ?.split('\n}')[0];
  expect(command).toContain('url: tauri::Url');
  expect(command).toContain('!matches!(url.scheme(), "https" | "http")');
  expect(command).toContain('url.host_str().is_none()');
  expect(command).toMatch(/\.opener\(\)\s*\.open_url\(/);
});
