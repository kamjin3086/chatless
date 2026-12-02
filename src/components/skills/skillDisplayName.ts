import type { TranslationKey } from '@/i18n/types';
import type { Skill } from '@/lib/skills/types';

/**
 * A built-in skill's `name` is model-facing: it is what the agent reads in the skill index, and
 * it stays English wherever the app ships (`docs/prompt-language.md`). The list a person reads
 * is UI copy, and on a Chinese phone a long English title is both the thing you cannot read at
 * a glance and the thing that gets cut off.
 *
 * So the built-ins get a short localized title here and everything else shows the name it
 * carries. This is a label, not guidance: what the skill *says* still lives in one place.
 */
const BUILTIN_DISPLAY_NAMES: Record<string, TranslationKey> = {
  'android-file-work': 'skills.displayName.androidFileWork',
  'android-organizing': 'skills.displayName.androidOrganizing',
};

export function skillDisplayName(
  skill: Pick<Skill, 'id' | 'name'>,
  t: (key: TranslationKey) => string,
): string {
  const key = BUILTIN_DISPLAY_NAMES[skill.id];
  return key ? t(key) : skill.name || skill.id;
}
