import type { TranslationKey } from '@/i18n/types';
import type { Skill } from '@/lib/skills/types';

/**
 * A built-in skill's frontmatter is model-facing: the name and the description are what the agent
 * reads in the skill index, and they stay English wherever the app ships
 * (`docs/prompt-language.md`). The list a person reads is UI copy, and on a Chinese phone a long
 * English sentence is both the thing you cannot read at a glance and the thing that gets cut off.
 *
 * So the built-ins get a short title and a short summary here, and everything else shows what it
 * carries. A label, not guidance: what a skill *says* still lives in one place, its own body.
 */
const BUILTIN_COPY: Record<
  string,
  { title: TranslationKey; summary: TranslationKey }
> = {
  'chatless-desktop-git': {
    title: 'skills.displayName.desktopGit',
    summary: 'skills.summary.desktopGit',
  },
  'chatless-desktop-shell': {
    title: 'skills.displayName.desktopShell',
    summary: 'skills.summary.desktopShell',
  },
  'android-file-work': {
    title: 'skills.displayName.androidFileWork',
    summary: 'skills.summary.androidFileWork',
  },
  'android-organizing': {
    title: 'skills.displayName.androidOrganizing',
    summary: 'skills.summary.androidOrganizing',
  },
  'android-scripting': {
    title: 'skills.displayName.androidScripting',
    summary: 'skills.summary.androidScripting',
  },
};

export function skillDisplayCopy(
  skill: Pick<Skill, 'id' | 'source' | 'name' | 'description'>,
  t: (key: TranslationKey) => string,
): { title: string; summary: string } {
  const copy = skill.source === 'builtin' && BUILTIN_COPY[skill.id];
  return copy
    ? { title: t(copy.title), summary: t(copy.summary) }
    : { title: skill.name || skill.id, summary: skill.description };
}
