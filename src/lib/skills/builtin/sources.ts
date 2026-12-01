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
import type { BuiltinSkillSource } from '../types';

// The type lives with the other skill types: `SkillManagerConfig` names it, and a types file
// importing from a module that imports it back is a cycle worth avoiding for nothing.
export type { BuiltinSkillSource };

/**
 * Nothing is listed before the prose it carries exists: a built-in skill whose body is a
 * placeholder teaches the model nothing and still costs index budget. Step 4 of #269 fills
 * this with the phone's own operating knowledge, written in English like every other
 * model-facing prompt (`docs/prompt-language.md`).
 */
export const BUILTIN_SKILL_SOURCES: readonly BuiltinSkillSource[] = [];
