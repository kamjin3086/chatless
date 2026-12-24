/**
 * What picking a workspace directory means: "start working here".
 *
 * The pick registers the directory, selects it for the next conversation, and
 * creates that conversation right away - pressing New conversation as a second
 * step was a dead end in the flow. Archived workspaces refuse new
 * conversations until restored, so there the pick only selects the workspace.
 */

export interface WorkspacePickDeps {
  /** Raw value from the directory dialog; null or non-string means cancelled. */
  selected: unknown;
  /** Normalize a picked path to the workspace identity used everywhere else. */
  toWorkspacePath(raw: string): string | null;
  registerWorkspace(path: string): void;
  archivedWorkspaces: Record<string, unknown> | undefined;
  selectWorkspaceForNewConversation(path: string): void;
  createConversation(path: string): Promise<void> | void;
}

export type WorkspacePickOutcome = 'cancelled' | 'selected-only' | 'created';

export async function applyWorkspacePick(
  deps: WorkspacePickDeps,
): Promise<WorkspacePickOutcome> {
  const path =
    typeof deps.selected === 'string'
      ? deps.toWorkspacePath(deps.selected)
      : null;
  if (!path) return 'cancelled';
  deps.registerWorkspace(path);
  const archived = Boolean(deps.archivedWorkspaces?.[path]);
  deps.selectWorkspaceForNewConversation(path);
  if (archived) return 'selected-only';
  await deps.createConversation(path);
  return 'created';
}
