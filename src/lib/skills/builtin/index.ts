/**
 * Built-in skills: the same asset kind as an installed skill, arriving from the bundle
 * instead of the disk (#269 step 3).
 *
 * One rule runs through this module: a built-in skill is **data the application owns**, so it
 * is filtered by what the platform supports and is otherwise untouchable - no enable, no
 * disable, no uninstall, no update. That is why it gets no user toggle: the answer to
 * "should this be on here?" is in the code that knows the platform, and a switch that can
 * only ever be on is a way to turn the application's own guidance off by accident.
 */
import {
  extractDependencies,
  extractDescriptionFromContent,
  extractTitleFromContent,
  parseSkillMd,
} from '../SkillMdParser';
import { invocationPolicyOf } from '../invocation';
import type { BuiltinSkillSource, Skill } from '../types';
import type { RuntimePlatform } from '@/lib/utils/runtimePlatform';
import { BUILTIN_SKILL_SOURCES } from './sources';

export { BUILTIN_SKILL_SOURCES } from './sources';
// The type lives with the other skill types; this is the one hop callers need.
export type { BuiltinSkillSource } from '../types';

/** Every skill this manifest declares, whatever platform it is written for. */
export function builtinSkillIds(
  sources: readonly BuiltinSkillSource[] = BUILTIN_SKILL_SOURCES,
): Set<string> {
  return new Set(sources.map((source) => source.id));
}

export function isBuiltinSkill(
  skill: Pick<Skill, 'source'> | null | undefined,
): boolean {
  return skill?.source === 'builtin';
}

/**
 * The skills this runtime can use, as the records every consumer already understands.
 *
 * `platform` is an argument rather than a call to `getRuntimePlatform()` for the reason
 * `skillIndex.ts` gives for the same shape: the question is easy to answer where the caller
 * stands, and a value passed in is one that can be tested from a table.
 *
 * A `SKILL.md` in this list that fails to parse is a bug in the application rather than a
 * runtime condition, so it is logged and skipped instead of taking the whole skill list down
 * with it.
 */
export function builtinSkillsForPlatform(
  platform: RuntimePlatform,
  sources: readonly BuiltinSkillSource[] = BUILTIN_SKILL_SOURCES,
): Skill[] {
  const skills: Skill[] = [];
  for (const source of sources) {
    if (source.platforms && !source.platforms.includes(platform)) continue;
    const skill = builtinSkillToSkill(source);
    if (skill) skills.push(skill);
  }
  return skills;
}

/** One `SKILL.md` from the bundle, shaped like a skill loaded off disk. */
function builtinSkillToSkill(source: BuiltinSkillSource): Skill | null {
  const parsed = parseSkillMd(source.markdown);
  if (!parsed.success && !parsed.frontmatter) {
    console.error(
      `[builtinSkills] Built-in skill "${source.id}" does not parse; skipping:`,
      parsed.error,
    );
    return null;
  }
  for (const warning of parsed.warnings || []) {
    console.warn(`[builtinSkills] ${source.id}: ${warning}`);
  }
  const frontmatter = parsed.frontmatter;
  return {
    id: source.id,
    name:
      frontmatter?.name || extractTitleFromContent(parsed.content) || source.id,
    description:
      frontmatter?.description || extractDescriptionFromContent(parsed.content),
    version: frontmatter?.version || '1.0.0',
    source: 'builtin',
    // No `path`: there is nothing on disk to open, list or edit, and every file-facing
    // affordance already asks a skill for its path.
    status: 'installed',
    // The application is the author, and its own text is trusted the way a tool description
    // is - which is a trust statement, not a permission: `allowed-tools` still grants
    // nothing (ADR 0003, ADR 0004).
    origin: { kind: 'official' },
    skillMdContent: source.markdown,
    actionCount: parsed.actions.length,
    actionTypes: parsed.actions.map((action) => action.type),
    dependencies: extractDependencies(frontmatter),
    enabled: true,
    author: frontmatter?.author,
    tags: frontmatter?.tags,
    category: frontmatter?.category,
    invocation: invocationPolicyOf(frontmatter),
  };
}

/**
 * Why a write cannot happen, in the words the model reads, instead of a bare `false` that
 * sends it off to try a different write for the same reason.
 */
/** `name` is deliberately not read: a model acts on the id, and the id is what it passed. */
export function builtinWriteRejection(
  skill: Pick<Skill, 'id' | 'source'>,
  action: 'enabled or disabled' | 'uninstalled' | 'updated',
): string | undefined {
  if (!isBuiltinSkill(skill)) return undefined;
  return (
    `Skill "${skill.id}" is built into the application, so it cannot be ${action}. ` +
    'It is available wherever this application supports it and needs no enabling.'
  );
}
