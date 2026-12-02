/**
 * Which affordances the skills interface may offer. The table is the point: a built-in skill
 * looked "installed" to the drawer's own test and offered an uninstall that nothing could
 * honour, so the question gets one answer here instead of three in the components (#269).
 */
import { describe, expect, it } from 'vitest';
import { skillCapabilities } from '../skillCapabilities';
import type { Skill } from '@/lib/skills/types';

const skill = (over: Partial<Skill>): Skill =>
  ({
    id: 'x',
    name: 'x',
    description: '',
    version: '1',
    enabled: true,
    ...over,
  }) as Skill;

const cases: Array<{
  name: string;
  skill: Partial<Skill>;
  expect: {
    isBuiltin: boolean;
    canToggleEnabled: boolean;
    canUninstall: boolean;
    canOpenFolder: boolean;
  };
}> = [
  {
    name: 'an installed local folder',
    skill: { source: 'local', status: 'installed', path: '/skills/docx' },
    expect: {
      isBuiltin: false,
      canToggleEnabled: true,
      canUninstall: true,
      canOpenFolder: true,
    },
  },
  {
    name: 'a built-in skill (no folder, no off position)',
    skill: { source: 'builtin', status: 'installed' },
    expect: {
      isBuiltin: true,
      canToggleEnabled: false,
      canUninstall: false,
      canOpenFolder: false,
    },
  },
  {
    name: 'a downloaded skill that is not installed yet',
    skill: { source: 'remote', status: 'not_installed' },
    expect: {
      isBuiltin: false,
      canToggleEnabled: false,
      canUninstall: false,
      canOpenFolder: false,
    },
  },
  {
    name: 'an installed skill with a pending update',
    skill: { source: 'local', status: 'needs_update', path: '/skills/pdf' },
    expect: {
      isBuiltin: false,
      canToggleEnabled: true,
      canUninstall: true,
      canOpenFolder: true,
    },
  },
  {
    name: 'a local skill whose folder is gone',
    skill: { source: 'local', status: 'installed' },
    expect: {
      isBuiltin: false,
      canToggleEnabled: true,
      canUninstall: true,
      canOpenFolder: false,
    },
  },
];

describe('what the skills interface may offer', () => {
  for (const one of cases) {
    it(one.name, () => {
      expect(skillCapabilities(skill(one.skill))).toEqual(one.expect);
    });
  }
});
