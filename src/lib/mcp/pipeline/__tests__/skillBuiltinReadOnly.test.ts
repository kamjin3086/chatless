/**
 * The four write tools a built-in skill cannot take (#269 step 3), at the level the model
 * meets them. A refusal that only the store knew about would read as success: the tool has to
 * say why, because "it did not work" sends the model to try a different write for the same
 * reason.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSkill = vi.fn();
const enableSkill = vi.fn();
const disableSkill = vi.fn();
const uninstallSkill = vi.fn();
const isGitSkillDirectory = vi.fn(async () => false);

vi.mock('@/lib/skills/SkillManager', () => ({
  getSkillManager: () => ({
    initialize: vi.fn(async () => undefined),
    getSkill,
    enableSkill,
    disableSkill,
    uninstallSkill,
    isGitSkillDirectory,
  }),
}));

import { SkillUnifiedAdapter } from '../adapters/SkillUnifiedAdapter';

const BUILTIN = {
  id: 'folder-work',
  name: 'Work through a folder',
  source: 'builtin',
  status: 'installed',
  enabled: true,
};
const INSTALLED = {
  id: 'docx',
  name: 'DOCX',
  source: 'local',
  status: 'installed',
  enabled: true,
  path: '/skills/docx',
};

const adapter = new SkillUnifiedAdapter();
const call = (tool: string, args: Record<string, unknown>) =>
  adapter.execute({ server: 'skill', tool, args } as never);

describe('a built-in skill takes no write', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSkill.mockResolvedValue(BUILTIN);
  });

  it('refuses to disable it and says who owns it', async () => {
    const result = (await call('disable', { id: 'folder-work' })) as {
      error?: string;
    };
    expect(result.error).toMatch(/built into the application/);
    expect(disableSkill).not.toHaveBeenCalled();
  });

  it('refuses to enable it either', async () => {
    const result = (await call('enable', { id: 'folder-work' })) as {
      error?: string;
    };
    expect(result.error).toMatch(/needs no enabling/);
    expect(enableSkill).not.toHaveBeenCalled();
  });

  it('refuses to uninstall it, after the confirmation it still asks for', async () => {
    expect(await call('uninstall', { id: 'folder-work' })).toMatchObject({
      error: expect.stringContaining('confirm'),
    });
    const result = (await call('uninstall', {
      id: 'folder-work',
      confirm: true,
    })) as { error?: string };
    expect(result.error).toMatch(/cannot be uninstalled/);
    expect(uninstallSkill).not.toHaveBeenCalled();
  });

  it('refuses to update it instead of answering "not git-installed"', async () => {
    const result = (await call('update', { id: 'folder-work' })) as {
      error?: string;
    };
    expect(result.error).toMatch(/cannot be updated/);
    expect(result.error).not.toMatch(/git/);
  });

  it('still writes an installed skill the same way as before', async () => {
    getSkill.mockResolvedValue(INSTALLED);
    uninstallSkill.mockResolvedValue(true);
    await call('disable', { id: 'docx' });
    expect(disableSkill).toHaveBeenCalledWith('docx');
    expect(
      await call('uninstall', { id: 'docx', confirm: true }),
    ).toMatchObject({
      success: true,
    });
  });
});
