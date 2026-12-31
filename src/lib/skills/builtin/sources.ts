/**
 * The skills that ship inside the application (#269 step 3).
 *
 * A built-in skill belongs to the application version, so it is a module in the bundle and
 * not a file read off disk: it then travels the same way the tool descriptions travel,
 * reaches the model through the same `SKILL.md` parsing on the phone and on the desktop,
 * and cannot be deleted, half-upgraded or left a version behind what the code expects. The
 * disk directory stays what a *user* installs.
 *
 * The text is a real `SKILL.md`, frontmatter included, so one parser reads both kinds and an
 * author writes one format.
 */
// The type lives with the other skill types: `SkillManagerConfig` names it, and a types file
// importing a module that imports it back is a cycle worth avoiding for nothing.
import type { BuiltinSkillSource } from '../types';
import androidFileWork from './android-file-work/SKILL.md?raw';
import androidOrganizing from './android-organizing/SKILL.md?raw';
import androidScripting from './android-scripting/SKILL.md?raw';

/**
 * The phone's own operating knowledge, which used to ride in on every step of every
 * conversation as platform rules and tool descriptions (#269 step 4). It is a skill now: the
 * index line costs a fraction of what the always-on block used to, and the body is read by
 * the model when the job is actually a file job.
 *
 * English like every other model-facing prompt (`docs/prompt-language.md`); the interface
 * around it stays localized.
 */
export const BUILTIN_SKILL_SOURCES: readonly BuiltinSkillSource[] = [
  {
    id: 'android-file-work',
    platforms: ['android'],
    markdown: androidFileWork,
  },
  {
    id: 'android-organizing',
    platforms: ['android'],
    markdown: androidOrganizing,
  },
  {
    id: 'android-scripting',
    platforms: ['android'],
    markdown: androidScripting,
  },
];
