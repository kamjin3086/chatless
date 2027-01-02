import { describe, expect, it } from 'vitest';
import { skillDisplayCopy } from '../skillDisplay';
import en from '@/i18n/locales/en-US';
import zh from '@/i18n/locales/zh-CN';
import { builtinSkillsForPlatform } from '@/lib/skills/builtin';
import { useSkillStore } from '@/store/skillStore';

const skill = {
  id: 'android-file-work',
  name: 'My workflow',
  description: 'My own instructions',
};

describe('skill display ownership', () => {
  it.each(['local', 'remote'] as const)(
    'preserves %s copy even when a built-in on another platform shares the id',
    (source) => {
      expect(skillDisplayCopy({ ...skill, source }, (key) => key)).toEqual({
        title: skill.name,
        summary: skill.description,
      });
    },
  );

  it('searches the current locale without changing the model-facing inventory', () => {
    const store = useSkillStore.getState();
    store.reset();
    const skills = builtinSkillsForPlatform('linux');
    store.setSkills(skills);
    const search = (query: string, locale: typeof zh) => {
      store.setFilterOptions({ search: query });
      return store.getFilteredSkills((s) =>
        skillDisplayCopy(s, (key) => locale[key]),
      );
    };
    expect(search('版本控制', zh).map((s) => s.id)).toEqual([
      'chatless-desktop-git',
    ]);
    expect(search('版本控制', en)).toHaveLength(0);
    expect(search('后台进程', zh)).toHaveLength(1);
    expect(search('quote paths', zh)).toHaveLength(1);
    expect(search('chatless-desktop-shell', zh)).toHaveLength(1);
    expect(search('Git', en)).toHaveLength(1);
    store.setFilterOptions({ source: 'local' });
    expect(search('Git', en)).toHaveLength(0);
    expect(skills.map((s) => s.name)).toEqual(['Git and GitHub', 'Shell jobs']);
    store.reset();
  });

  it('translates the bundled record only', () => {
    expect(
      skillDisplayCopy({ ...skill, source: 'builtin' }, (key) => key),
    ).toEqual({
      title: 'skills.displayName.androidFileWork',
      summary: 'skills.summary.androidFileWork',
    });
  });
});
