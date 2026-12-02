import type { Skill } from '@/lib/skills/types';

/**
 * What the interface may offer for a skill - one answer, used by the card, the drawer and the
 * detail dialog.
 *
 * Each of them used to derive "is this one the user can act on" on its own, from
 * `source === 'local'` or from `status`, and a built-in skill (#269) passed the second test
 * while failing the first: the drawer offered 卸载技能 for something `SkillManager` will not
 * delete, and a switch for something that has no off position. An affordance that cannot do
 * anything is worse than no affordance - it teaches the reader that the application is
 * unreliable, and it costs a click to learn.
 */
export function skillCapabilities(
  skill: Pick<Skill, 'source' | 'status' | 'path'>,
): {
  /** Ships with the application: read-only, and worth saying so on the card. */
  isBuiltin: boolean;
  canToggleEnabled: boolean;
  canUninstall: boolean;
  canOpenFolder: boolean;
} {
  const isBuiltin = skill.source === 'builtin';
  const isLocal = skill.source === 'local';
  const installed =
    skill.status === 'installed' || skill.status === 'needs_update';
  return {
    isBuiltin,
    // A built-in skill is on wherever its platform supports it, so there is nothing to switch.
    canToggleEnabled: installed && !isBuiltin,
    // `SkillManager.uninstallSkill` deletes a folder: only an installed skill has one.
    canUninstall: isLocal,
    canOpenFolder: isLocal && !!skill.path,
  };
}
