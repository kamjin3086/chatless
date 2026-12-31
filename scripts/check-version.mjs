#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-.]+)?(?:\+[0-9A-Za-z-.]+)?$/;

function normalizeVersion(raw, label = 'version') {
  let value = String(raw ?? '').trim();
  if (value.startsWith('v')) value = value.slice(1);
  if (!SEMVER.test(value)) throw new Error(`Invalid SemVer ${label}: ${raw}`);
  return value;
}

export function checkRepositoryVersion({ root, expected } = {}) {
  const repoRoot = root || path.resolve(__dirname, '..');
  const pkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
  );
  const tauri = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, 'src-tauri', 'tauri.conf.json'),
      'utf8',
    ),
  );
  const errors = [];
  let pkgVersion;
  let tauriVersion;
  try {
    pkgVersion = normalizeVersion(pkg.version, 'package.json version');
  } catch (error) {
    errors.push(error.message);
  }
  try {
    tauriVersion = normalizeVersion(tauri.version, 'tauri.conf.json version');
  } catch (error) {
    errors.push(error.message);
  }
  if (pkgVersion && tauriVersion && pkgVersion !== tauriVersion) {
    errors.push(
      `package.json (${pkgVersion}) and src-tauri/tauri.conf.json (${tauriVersion}) disagree`,
    );
  }
  if (expected !== undefined) {
    let expectedVersion;
    try {
      expectedVersion = normalizeVersion(expected, 'expected version');
    } catch (error) {
      errors.push(error.message);
    }
    if (expectedVersion && pkgVersion && pkgVersion !== expectedVersion) {
      errors.push(
        `repository version ${pkgVersion} does not match expected ${expectedVersion}`,
      );
    }
    if (expectedVersion && tauriVersion && tauriVersion !== expectedVersion) {
      errors.push(
        `tauri.conf.json version ${tauriVersion} does not match expected ${expectedVersion}`,
      );
    }
  }
  return { ok: errors.length === 0, version: pkgVersion, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const expected =
    process.env.VERSION && process.env.VERSION.trim()
      ? process.env.VERSION
      : undefined;
  const result = checkRepositoryVersion({ expected });
  if (!result.ok) {
    console.error(`Version check failed:\n- ${result.errors.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`Version check OK: ${result.version}`);
}
