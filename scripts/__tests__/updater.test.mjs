import { describe, expect, it } from 'vitest';
import { planLinuxAssignment } from '../updater.mjs';

// The manifest's `linux-<arch>` entry serves the .deb: tauri-plugin-updater
// installs it via `dpkg -i` on a dpkg system — the only in-app update path we
// support on Linux. RPM and AppImage assets feed no installable key: the
// plugin cannot install RPMs (its AppImage path only yields EACCES on a
// root-owned /usr binary), and serving .deb to an AppImage install would
// overwrite the AppImage file with .deb bytes. The frontend gates both to
// manual-update guidance (get_update_install_info).

const skeleton = () => ({
  'linux-x86_64': { signature: '', url: '' },
  'linux-x86': { signature: '', url: '' },
  'linux-i686': { signature: '', url: '' },
  'linux-aarch64': { signature: '', url: '' },
  linux: { signature: '', url: '' },
});

// Mirrors the generator's apply loop plus its incomplete-entry cleanup.
function applyPlans(names, platforms = skeleton()) {
  for (const name of names) {
    const plan = planLinuxAssignment(name);
    if (!plan) continue;
    const isSig = name.toLowerCase().endsWith('.sig');
    for (const key of isSig ? plan.sigKeys : plan.urlKeys) {
      if (!(key in platforms)) {
        throw new Error(
          `plan references a platform key missing from the skeleton: ${key}`,
        );
      }
      if (isSig)
        platforms[key].signature = platforms[key].signature || `sig:${name}`;
      else platforms[key].url = platforms[key].url || `url:${name}`;
    }
  }
  for (const [key, value] of Object.entries(platforms)) {
    if (!value.url || !value.signature) delete platforms[key];
  }
  return platforms;
}

describe('planLinuxAssignment', () => {
  it('routes .deb artifacts to the linux-<arch> key', () => {
    expect(planLinuxAssignment('Chatless_0.9.1_amd64.deb')).toEqual({
      urlKeys: ['linux-x86_64'],
      sigKeys: [],
    });
    expect(planLinuxAssignment('Chatless_0.9.1_amd64.deb.sig')).toEqual({
      urlKeys: [],
      sigKeys: ['linux-x86_64'],
    });
  });

  it('feeds no installable key for AppImage or RPM assets', () => {
    for (const name of [
      'Chatless_0.9.1_amd64.AppImage',
      'Chatless_0.9.1_amd64.AppImage.sig',
      'Chatless_0.9.1_amd64.AppImage.tar.gz',
      'Chatless_0.9.1_amd64.AppImage.tar.gz.sig',
      'Chatless-0.9.1-1.x86_64.rpm',
      'Chatless-0.9.1-1.x86_64.rpm.sig',
    ]) {
      expect(planLinuxAssignment(name), name).toBeNull();
    }
  });

  it('maps architectures, keeping the i686/linux-x86 alias pair', () => {
    expect(planLinuxAssignment('Chatless_0.9.1_aarch64.deb').urlKeys).toEqual([
      'linux-aarch64',
    ]);
    expect(planLinuxAssignment('Chatless_0.9.1_i386.deb').urlKeys).toEqual([
      'linux-i686',
      'linux-x86',
    ]);
    // "x86_64" must not be mistaken for x86/i686.
    expect(
      planLinuxAssignment('Chatless_0.9.1_x86_64.deb.sig').sigKeys,
    ).toEqual(['linux-x86_64']);
  });

  it('returns null for non-Linux and non-package assets', () => {
    for (const name of [
      'Chatless_0.9.1_x64-setup.exe',
      'Chatless_0.9.1_x64_en-US.msi',
      'Chatless_0.9.1_x64_en-US.msi.sig',
      'Chatless.arm64.app.tar.gz',
      'Chatless_0.9.1_aarch64.dmg',
      'Chatless_0.9.1_windows_x64_portable.zip',
      'update.json',
      'update-proxy.json',
    ]) {
      expect(planLinuxAssignment(name), name).toBeNull();
    }
  });
});

describe('linux manifest selection over a full asset set', () => {
  // The exact v0.9.1 asset list.
  const v091Assets = [
    'Chatless-0.9.1-1.x86_64.rpm',
    'Chatless-0.9.1-1.x86_64.rpm.sig',
    'Chatless.arm64.app.tar.gz',
    'Chatless.arm64.app.tar.gz.sig',
    'Chatless_0.9.1_aarch64.dmg',
    'Chatless_0.9.1_amd64.AppImage',
    'Chatless_0.9.1_amd64.deb',
    'Chatless_0.9.1_amd64.deb.sig',
    'Chatless_0.9.1_windows_x64_portable.zip',
    'Chatless_0.9.1_windows_x64_portable.zip.sha256',
    'Chatless_0.9.1_x64-setup.exe',
    'Chatless_0.9.1_x64-setup.exe.sig',
    'Chatless_0.9.1_x64_en-US.msi',
    'Chatless_0.9.1_x64_en-US.msi.sig',
    'update-proxy.json',
    'update.json',
  ];

  it('serves the .deb under linux-x86_64 and nothing else on Linux', () => {
    const platforms = applyPlans(v091Assets);
    expect(platforms['linux-x86_64']).toEqual({
      signature: 'sig:Chatless_0.9.1_amd64.deb.sig',
      url: 'url:Chatless_0.9.1_amd64.deb',
    });
    // No RPM or AppImage URL may reach any installable key, and the dead
    // `linux` alias is gone.
    const urls = Object.values(platforms).map((p) => p.url);
    expect(
      urls.some((url) => url.includes('.rpm') || url.includes('AppImage')),
    ).toBe(false);
    expect(platforms.linux).toBeUndefined();
    expect(platforms['linux-aarch64']).toBeUndefined();
  });

  it('drops the arch entry when the .deb ships without its signature', () => {
    const platforms = applyPlans(
      v091Assets.filter((name) => name !== 'Chatless_0.9.1_amd64.deb.sig'),
    );
    expect(platforms['linux-x86_64']).toBeUndefined();
  });

  it('handles an aarch64-only release', () => {
    const platforms = applyPlans([
      'Chatless_0.9.1_aarch64.deb',
      'Chatless_0.9.1_aarch64.deb.sig',
      'Chatless_0.9.1_aarch64.AppImage',
    ]);
    expect(platforms['linux-aarch64']).toEqual({
      signature: 'sig:Chatless_0.9.1_aarch64.deb.sig',
      url: 'url:Chatless_0.9.1_aarch64.deb',
    });
    expect(platforms['linux-x86_64']).toBeUndefined();
  });
});
