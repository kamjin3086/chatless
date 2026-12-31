import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isTauri } from '@tauri-apps/api/core';
import { platform } from '@tauri-apps/plugin-os';
import { getToolsForGroup } from '../toolRegistry';
import { mobileUnsupportedReason } from '../mobileUnsupported';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn() }));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: vi.fn() }));

function names(groupId: 'core' | 'skill') {
  return getToolsForGroup(groupId).map(
    ({ server, tool }) => `${server}__${tool.name}`,
  );
}

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true);
});

describe('the tool set the phone advertises', () => {
  it('keeps the desktop core intact', () => {
    vi.mocked(platform).mockReturnValue('linux');
    const all = names('core');

    expect(all).toContain('fs__ls');
    expect(all).toContain('shell__run');
    // Web search moved to a contribution (#266), so the static table no longer publishes it.
    expect(all).not.toContain('web__search');
  });

  it('drops the desktop file and shell tools on Android', () => {
    vi.mocked(platform).mockReturnValue('android');
    const all = names('core');

    expect(all.filter((n) => n.startsWith('fs__'))).toHaveLength(0);
    expect(all.filter((n) => n.startsWith('shell__'))).toHaveLength(0);
    expect(all).toContain('tool_result__read');
  });

  it('adds nothing belonging to the phone to the hand-written groups', () => {
    vi.mocked(platform).mockReturnValue('android');

    // The phone's tools are a contribution now (#269): its own predicates decide what each
    // step gets, so the static list cannot grow a platform branch and cannot advertise a
    // tool whose native command is missing.
    expect(
      names('core')
        .concat(names('skill'))
        .filter((n) => n.startsWith('android_')),
    ).toEqual([]);
  });
});

describe('the Android guard', () => {
  it('stays out of the way off the phone', () => {
    vi.mocked(platform).mockReturnValue('linux');

    expect(mobileUnsupportedReason('fs', 'list_dir')).toBeUndefined();
    expect(mobileUnsupportedReason('shell', 'run')).toBeUndefined();
  });

  it('names the alternative for a desktop call on Android', () => {
    vi.mocked(platform).mockReturnValue('android');

    expect(mobileUnsupportedReason('fs', 'list_dir')).toMatch(
      /not available on this Android phone/,
    );
    expect(mobileUnsupportedReason('fs', 'list_dir')).toContain(
      'Use the Android folder tools',
    );
    expect(mobileUnsupportedReason('shell', 'run')).toMatch(
      /not available on this Android phone/,
    );
    expect(mobileUnsupportedReason('web_search', 'search')).toBeUndefined();
    expect(
      mobileUnsupportedReason('android_directory', 'list'),
    ).toBeUndefined();
  });
});
