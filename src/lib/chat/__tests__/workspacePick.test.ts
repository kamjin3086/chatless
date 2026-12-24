import { describe, expect, it, vi } from 'vitest';
import { applyWorkspacePick } from '../workspacePick';

function deps(
  overrides: Partial<Parameters<typeof applyWorkspacePick>[0]> = {},
) {
  return {
    selected: '/picked/dir',
    toWorkspacePath: (raw: string) => raw,
    registerWorkspace: vi.fn(),
    archivedWorkspaces: {},
    selectWorkspaceForNewConversation: vi.fn(),
    createConversation: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('applyWorkspacePick', () => {
  it('creates a conversation mounted on the picked directory', async () => {
    const d = deps();
    const outcome = await applyWorkspacePick(d);
    expect(outcome).toBe('created');
    expect(d.registerWorkspace).toHaveBeenCalledWith('/picked/dir');
    expect(d.selectWorkspaceForNewConversation).toHaveBeenCalledWith(
      '/picked/dir',
    );
    expect(d.createConversation).toHaveBeenCalledWith('/picked/dir');
  });

  it('only selects archived workspaces, never creates in them', async () => {
    const d = deps({ archivedWorkspaces: { '/picked/dir': {} } });
    const outcome = await applyWorkspacePick(d);
    expect(outcome).toBe('selected-only');
    expect(d.selectWorkspaceForNewConversation).toHaveBeenCalledWith(
      '/picked/dir',
    );
    expect(d.createConversation).not.toHaveBeenCalled();
  });

  it('does nothing when the directory dialog was cancelled', async () => {
    for (const selected of [null, undefined, 42]) {
      const d = deps({ selected });
      const outcome = await applyWorkspacePick(d);
      expect(outcome).toBe('cancelled');
      expect(d.registerWorkspace).not.toHaveBeenCalled();
      expect(d.createConversation).not.toHaveBeenCalled();
    }
  });

  it('treats a path the workspace normalizer rejects as cancelled', async () => {
    const d = deps({ toWorkspacePath: () => null });
    expect(await applyWorkspacePick(d)).toBe('cancelled');
    expect(d.createConversation).not.toHaveBeenCalled();
  });
});
