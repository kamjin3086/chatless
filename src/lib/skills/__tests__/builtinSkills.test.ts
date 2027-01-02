/**
 * The mechanism behind built-in skills (#269 step 3): a `SKILL.md` that arrives from the
 * bundle instead of the disk, filtered by the runtime it is written for, and untouchable
 * afterwards. The bodies arrive with step 4; the rules they will land inside are here.
 */
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_SKILL_SOURCES,
  builtinSkillIds,
  builtinSkillsForPlatform,
  builtinWriteRejection,
  isBuiltinSkill,
} from '../builtin';
import { SKILL_INDEX_BUDGET_CHARS, buildSkillIndex } from '../skillIndex';
import type { BuiltinSkillSource } from '../types';

const EVERYWHERE = `---
name: Work through a folder
description: How to read a folder the user attached, end to end.
version: 2.1.0
tags:
  - files
  - android
disable-model-invocation: true
---

List first, then read the files you need.
`;

const ANDROID_ONLY = `---
name: Selected photos
description: What to do with the photos the user picked.
---

Group them before reading any of them.
`;

const sources: BuiltinSkillSource[] = [
  { id: 'folder-work', markdown: EVERYWHERE },
  { id: 'photo-work', platforms: ['android'], markdown: ANDROID_ONLY },
  {
    id: 'desktop-work',
    platforms: ['windows', 'macos', 'linux'],
    markdown: EVERYWHERE,
  },
];

const ids = (platform: 'android' | 'windows') =>
  builtinSkillsForPlatform(platform, sources).map((s) => s.id);

describe('built-in skills, as the bundle declares them', () => {
  it('gives a phone the phone skills and the platform-neutral ones', () => {
    expect(ids('android')).toEqual(['folder-work', 'photo-work']);
    expect(ids('windows')).toEqual(['folder-work', 'desktop-work']);
  });

  it('is a function of the platform it is handed, not of the machine it runs on', () => {
    // The same argument `skillIndex.ts` gives for the same shape: a value passed in is a
    // value a test can put in a table, and the caller already knows the answer.
    expect(ids('android')).not.toEqual(ids('windows'));
    expect(
      builtinSkillsForPlatform('unknown', sources).map((s) => s.id),
    ).toEqual(['folder-work']);
  });

  it('produces the same record shape a skill loaded off disk has', () => {
    const [skill] = builtinSkillsForPlatform('android', sources);
    expect(skill).toMatchObject({
      id: 'folder-work',
      name: 'Work through a folder',
      description: 'How to read a folder the user attached, end to end.',
      version: '2.1.0',
      source: 'builtin',
      status: 'installed',
      enabled: true,
      origin: { kind: 'official' },
      // The frontmatter question of who may start it is read the same way, so a built-in
      // skill can be user-only exactly like an installed one.
      invocation: 'user-only',
      tags: ['files', 'android'],
    });
    expect(skill.skillMdContent).toBe(EVERYWHERE);
    // Nothing on disk: every file-facing affordance asks a skill for its path.
    expect(skill.path).toBeUndefined();
  });

  it('takes the id list from the manifest it is given', () => {
    expect([...builtinSkillIds(sources)]).toEqual([
      'folder-work',
      'photo-work',
      'desktop-work',
    ]);
  });

  it('refuses a write to a built-in skill and stays silent about the others', () => {
    const builtin = builtinSkillsForPlatform('android', sources)[0];
    const refusal = builtinWriteRejection(builtin, 'uninstalled');
    expect(refusal).toContain('built into the application');
    expect(refusal).toContain('folder-work');
    expect(isBuiltinSkill(builtin)).toBe(true);
    expect(
      builtinWriteRejection({ id: 'docx', source: 'local' }, 'updated'),
    ).toBeUndefined();
    expect(isBuiltinSkill(null)).toBe(false);
    expect(isBuiltinSkill(undefined)).toBe(false);
  });
});

/**
 * What the real manifest must satisfy. Vacuous while the list is empty, and it is written
 * now so that the skills added in step 4 are checked the day they appear rather than the day
 * a user finds a built-in skill that reads as nothing.
 */
const platforms = ['android', 'windows', 'macos', 'linux', 'unknown'] as const;

describe('the manifest that ships', () => {
  it('declares each built-in skill once, with an id that can be a folder name', () => {
    const seen = new Set<string>();
    for (const source of BUILTIN_SKILL_SOURCES) {
      expect(source.id, 'a built-in id must be a slug').toMatch(
        /^[a-z0-9][a-z0-9-]*$/,
      );
      expect(seen.has(source.id), `duplicate built-in id ${source.id}`).toBe(
        false,
      );
      seen.add(source.id);
    }
  });

  it('carries text a model can act on, not a placeholder', () => {
    for (const source of BUILTIN_SKILL_SOURCES) {
      expect(source.markdown.length, `${source.id} is empty`).toBeGreaterThan(
        200,
      );
      const targets = source.platforms ?? platforms;
      expect(targets.length).toBeGreaterThan(0);
      for (const platform of targets) {
        const [skill] = builtinSkillsForPlatform(platform, [source]);
        expect(
          skill,
          `${source.id} does not parse on ${platform}`,
        ).toBeDefined();
        expect(
          skill!.description.length,
          `${source.id} has no description`,
        ).toBeGreaterThan(0);
        expect(
          skill!.skillMdContent!.replace(/^---[\s\S]*?---/, '').trim().length,
          `${source.id} has no body`,
        ).toBeGreaterThan(100);
      }
    }
  });

  /**
   * The index is the always-on half of a skill, so it is the half a growing manifest breaks
   * quietly: past the budget the whole list falls back to bare names, and two built-in skills
   * become two words the model cannot route with. Against the manifest that ships, so the
   * next skill added here is what fails, not a user on a phone.
   */
  it.each(platforms)(
    'keeps the shipping inventory routable on %s',
    (platform) => {
      const skills = builtinSkillsForPlatform(platform);
      const expected =
        platform === 'android'
          ? ['android-file-work', 'android-organizing', 'android-scripting']
          : platform === 'unknown'
            ? []
            : ['chatless-desktop-git', 'chatless-desktop-shell'];
      expect(skills.map((skill) => skill.id).sort()).toEqual(expected);
      if (!skills.length) return;
      const view = buildSkillIndex(
        skills.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          invocation: s.invocation,
        })),
      );
      expect(view.rung).toBe('full');
      expect((view.indexText || '').length).toBeLessThanOrEqual(
        SKILL_INDEX_BUDGET_CHARS,
      );
    },
  );
});
