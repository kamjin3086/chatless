/**
 * The model-facing script tool surface (#324-326): the concise tool
 * description points at the built-in `android-scripting` skill, which owns the
 * detailed host API guide so the prompt does not pay for it on every step.
 */
import { describe, expect, it } from 'vitest';
import { SCRIPT_RUN_TOOL_DEFINITION } from '../androidScript';
import { builtinSkillsForPlatform } from '@/lib/skills/builtin';

describe('script__run tool definition (#325)', () => {
  it('documents the android-scripting skill and its files/fetch APIs', () => {
    const description = SCRIPT_RUN_TOOL_DEFINITION.description;
    expect(description).toContain('android-scripting');
    const [skill] = builtinSkillsForPlatform('android').filter(
      (s) => s.id === 'android-scripting',
    );
    expect(skill).toBeDefined();
    const guide = skill!.skillMdContent || '';
    for (const method of [
      'files.listRoots',
      'files.list',
      'files.read',
      'files.write',
      'files.rename',
      'files.move',
      'files.mkdir',
      'files.delete',
    ]) {
      expect(guide).toContain(method);
    }
  });

  it('documents the opt-in network API without claiming fetch is always present', () => {
    const description = SCRIPT_RUN_TOOL_DEFINITION.description;
    const guide = builtinSkillsForPlatform('android').find(
      (s) => s.id === 'android-scripting',
    )!.skillMdContent!;
    expect(description).toContain('network');
    expect(guide).toContain('fetch(');
    expect(guide).toContain('bodyTruncated');
    expect(guide).toContain('network grant');
    expect(description).not.toContain('no network');
  });

  it('states the addressing rule and the rejection shape', () => {
    const description = SCRIPT_RUN_TOOL_DEFINITION.description;
    const guide = builtinSkillsForPlatform('android').find(
      (s) => s.id === 'android-scripting',
    )!.skillMdContent!;
    // Root names and relative name paths only - never URIs or absolute paths.
    expect(guide).toContain('relative name path');
    expect(guide).toContain('never');
    expect(guide).toContain('{ code, message, path }');
    expect(description).not.toContain('no files outside');
  });
});
