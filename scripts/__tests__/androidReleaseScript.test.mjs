import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  ANDROID_DOCS,
  parseAndroidLatest,
  renderAndroidLatest,
  syncAndroidDocs,
  validateAndroidReleaseUrl,
} from '../android-release.mjs';

const old =
  'https://github.com/kamjin3086/chatless/releases/download/v0.9.0/Chatless_0.9.0_android_arm64-v8a_preview.apk';
const next =
  'https://github.com/kamjin3086/chatless/releases/download/v0.9.2/Chatless_0.9.2_android_arm64-v8a_preview.apk';
let dir;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

it('only accepts official repository versioned APK URLs', () => {
  expect(validateAndroidReleaseUrl(next)).toEqual({
    version: '0.9.2',
    url: next,
  });
  expect(() =>
    validateAndroidReleaseUrl(next.replace('https:', 'http:')),
  ).toThrow();
  expect(() =>
    validateAndroidReleaseUrl(
      next.replace('kamjin3086/chatless', 'other/chatless'),
    ),
  ).toThrow();
  expect(() =>
    validateAndroidReleaseUrl(next.replace('Chatless_0.9.2', 'Chatless_9.9.9')),
  ).toThrow();
  expect(
    parseAndroidLatest(renderAndroidLatest({ version: '0.9.2', url: next })),
  ).toEqual({ version: '0.9.2', url: next });
});

it('updates the pointer and all four documentation links together, and detects drift', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'android-release-'));
  await mkdir(path.join(dir, 'public'));
  for (const file of ANDROID_DOCS)
    await writeFile(path.join(dir, file), `[APK](${old})\n`);
  const pointer = path.join(dir, 'public/android-latest.txt');
  await writeFile(
    pointer,
    renderAndroidLatest(
      parseAndroidLatest(renderAndroidLatest({ version: '0.9.2', url: next })),
    ),
  );
  await syncAndroidDocs(dir, { version: '0.9.2', url: next });
  for (const file of ANDROID_DOCS) {
    expect(await readFile(path.join(dir, file), 'utf8')).toContain(next);
    expect(await readFile(path.join(dir, file), 'utf8')).not.toContain(old);
  }
  await writeFile(path.join(dir, ANDROID_DOCS[0]), `[APK](${old})\n`);
  await expect(
    syncAndroidDocs(dir, { version: '0.9.2', url: next }),
  ).resolves.toBeUndefined();
  expect(await readFile(path.join(dir, ANDROID_DOCS[0]), 'utf8')).toContain(
    next,
  );
});
