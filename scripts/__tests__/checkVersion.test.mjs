import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkRepositoryVersion } from '../check-version.mjs';

const roots = [];
function fixture(pkg, tauri) {
  const root = mkdtempSync(join(tmpdir(), 'chatless-version-'));
  roots.push(root);
  mkdirSync(join(root, 'src-tauri'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: pkg }));
  writeFileSync(
    join(root, 'src-tauri', 'tauri.conf.json'),
    JSON.stringify({ version: tauri }),
  );
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe('repository version check', () => {
  it('accepts matching repository files and an optional tag version', () => {
    expect(
      checkRepositoryVersion({
        root: fixture('0.9.2', '0.9.2'),
        expected: 'v0.9.2',
      }),
    ).toMatchObject({ ok: true, version: '0.9.2' });
  });
  it('rejects mismatched version files or stale tag versions', () => {
    expect(checkRepositoryVersion({ root: fixture('0.8.0', '0.9.2') }).ok).toBe(
      false,
    );
    expect(
      checkRepositoryVersion({
        root: fixture('0.8.0', '0.8.0'),
        expected: '0.9.2',
      }).ok,
    ).toBe(false);
    expect(
      checkRepositoryVersion({
        root: fixture('v0.9.2', '0.9.2'),
        expected: '0.9.2',
      }).ok,
    ).toBe(true);
    expect(checkRepositoryVersion({ root: fixture('nope', 'nope') }).ok).toBe(
      false,
    );
  });
});
