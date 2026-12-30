// Sets or checks the latest public Android APK pointer and the static docs links.
// Usage:
//   node scripts/android-release.mjs <https://github.com/kamjin3086/chatless/releases/download/vX.Y.Z/...apk>
//   node scripts/android-release.mjs --check
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ANDROID_REPOSITORY = 'kamjin3086/chatless';
export const ANDROID_DOCS = [
  'README.md',
  'README_EN.md',
  'INSTALLATION_INSTRUCTIONS.md',
  'INSTALLATION_INSTRUCTIONS_EN.md',
];
const APK_LINK =
  /https:\/\/github\.com\/kamjin3086\/chatless\/releases\/download\/v[^/\s)]+\/Chatless_[^/\s)]+\.apk/g;

export function validateAndroidReleaseUrl(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('Invalid Android APK URL');
  }
  const match =
    /^\/kamjin3086\/chatless\/releases\/download\/v([^/]+)\/([^/]+\.apk)$/.exec(
      url.pathname,
    );
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || !match) {
    throw new Error(
      `APK URL must be https://github.com/${ANDROID_REPOSITORY}/releases/download/v<version>/...apk`,
    );
  }
  const version = match[1];
  if (
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version) ||
    !match[2].includes(version)
  ) {
    throw new Error('APK filename must contain the URL version');
  }
  return { version, url: url.href };
}

export function parseAndroidLatest(text) {
  const fields = Object.fromEntries(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const split = line.indexOf('=');
        if (split <= 0) throw new Error('Malformed Android release file');
        return [line.slice(0, split).trim(), line.slice(split + 1).trim()];
      }),
  );
  const version = fields.version?.replace(/^v/i, '') ?? '';
  const parsed = validateAndroidReleaseUrl(fields.url ?? '');
  if (parsed.version !== version)
    throw new Error('Android version does not match APK URL');
  return { version, url: parsed.url };
}

export function renderAndroidLatest({ version, url }) {
  return [
    '# Latest published Android package. Update both lines after uploading a newer APK.',
    `version=${version}`,
    `url=${url}`,
    '',
  ].join('\n');
}

export async function syncAndroidDocs(root, release) {
  for (const relative of ANDROID_DOCS) {
    const file = path.join(root, relative);
    const before = await readFile(file, 'utf8');
    const after = before.replace(APK_LINK, release.url);
    if (!after.includes(release.url)) {
      throw new Error(`${relative} does not contain the Android download link`);
    }
    if (after !== before) await writeFile(file, after);
  }
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pointer = path.join(root, 'public/android-latest.txt');
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.error(
      'Usage: node scripts/android-release.mjs <APK URL> | --check',
    );
    process.exitCode = 1;
    return;
  }
  if (args[0] === '--check') {
    const release = parseAndroidLatest(await readFile(pointer, 'utf8'));
    for (const relative of ANDROID_DOCS) {
      const text = await readFile(path.join(root, relative), 'utf8');
      const links = text.match(APK_LINK) ?? [];
      if (links.length === 0 || links.some((link) => link !== release.url)) {
        throw new Error(
          `${relative} does not point at the latest Android release`,
        );
      }
    }
    console.log(`Android release pointers match ${release.version}`);
    return;
  }
  const release = validateAndroidReleaseUrl(args[0]);
  await writeFile(pointer, renderAndroidLatest(release));
  await syncAndroidDocs(root, release);
  console.log(
    `Latest Android release set to ${release.version}: ${release.url}`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(`Android release: ${error.message}`);
    process.exitCode = 1;
  });
}
