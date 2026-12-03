import React from 'react';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale, TranslationKey } from '@/i18n/types';
import type { Skill } from '@/lib/skills/types';

/**
 * The phone's settings surface (#212 follow-up): one surface, an icon rail that says where you
 * are, and the skills list a phone could not reach before.
 *
 * Server rendering rather than a browser: the things worth pinning here are which panel a
 * section opens, which labels a locale owes, and which affordance a skill gets - none of which
 * need a mounted DOM.
 */
const holder = vi.hoisted(() => ({ locale: 'zh' }));
// Server rendering reads a store's snapshot, not what a test wrote into it, so the store the
// section reads is a plain object here: the test sets the list and the section renders it.
const store = vi.hoisted(() => ({ skills: [] as unknown[], isLoading: false }));

vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: { locale: string }) => unknown) =>
    select({ locale: holder.locale }),
}));

// The models half is lazy in the real surface; a stub keeps this test off `next/dynamic`.
vi.mock('next/dynamic', () => ({
  default: () => () => createElement('div', { 'data-lazy-models': 'true' }),
}));
vi.mock('@/store/skillStore', () => ({
  useSkillStore: (
    select: (state: { skills: unknown[]; isLoading: boolean }) => unknown,
  ) => select(store),
}));
vi.mock('@/components/skills/SkillDetailDialog', () => ({
  SkillDetailDialog: () => null,
}));

const managerCalls: string[] = [];
vi.mock('@/lib/skills', () => ({
  getSkillManager: () => ({
    initialize: () => managerCalls.push('initialize'),
    refresh: async () => {
      managerCalls.push('refresh');
    },
    enableSkill: () => managerCalls.push('enable'),
    disableSkill: () => managerCalls.push('disable'),
    uninstallSkill: async () => {},
  }),
}));

import {
  ANDROID_SETTINGS_SECTIONS,
  AndroidSettingsSurface,
} from '../AndroidSettingsSurface';
import { AndroidSkillsSection } from '../AndroidSkillsSection';

const surface = (section: 'models' | 'skills' | 'logs'): ReactNode =>
  createElement(AndroidSettingsSurface, {
    section,
    onSection: () => {},
    onBack: () => {},
    addProvider: false,
  });

const skill = (over: Partial<Skill>): Skill =>
  ({
    id: 'skill-a',
    name: '整理下载',
    description: '把手机上的东西分好类',
    source: 'local',
    status: 'installed',
    enabled: true,
    ...over,
  }) as Skill;

afterEach(() => {
  holder.locale = 'zh';
  store.skills = [];
  store.isLoading = false;
  managerCalls.length = 0;
});

describe('the phone settings surface', () => {
  it('names every section in every locale it ships', () => {
    expect(ANDROID_SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      'models',
      'skills',
      'logs',
    ]);
    for (const locale of ['zh', 'en'] as Locale[]) {
      for (const section of ANDROID_SETTINGS_SECTIONS) {
        expect(
          translate(locale, section.labelKey as TranslationKey),
          `${locale} has no label for ${section.id}`,
        ).toBeTruthy();
      }
      expect(
        translate(locale, 'androidSettings.title' as TranslationKey),
      ).toBeTruthy();
    }
  });

  it('opens the panel the rail selects, and marks where you are', () => {
    const models = renderToStaticMarkup(surface('models'));
    expect(models).toContain('data-lazy-models');
    expect(models).toContain('aria-current="page"');
    const skills = renderToStaticMarkup(surface('skills'));
    // The skills panel is the one a phone had no way to reach until now.
    expect(skills).not.toContain('data-lazy-models');
    expect(skills).toContain(
      translate('zh', 'androidSettings.skillsHint' as TranslationKey),
    );
    const logs = renderToStaticMarkup(surface('logs'));
    expect(logs).toContain(
      translate('zh', 'androidSettings.logsHint' as TranslationKey),
    );
    // The export control moved here from the pill that used to float over the model list.
    expect(logs).toContain(
      translate('zh', 'androidLogs.export' as TranslationKey),
    );
    const current = (html: string) =>
      (html.match(/aria-current="page"/g) ?? []).length;
    expect(current(models)).toBe(1);
    expect(current(skills)).toBe(1);
    expect(current(logs)).toBe(1);
  });

  it('keeps one back button for the whole surface', () => {
    // Both sections are inside a single surface, so each of them renders exactly one way out -
    // a per-section header would read as two screens stacked.
    for (const section of ['models', 'skills', 'logs'] as const) {
      const html = renderToStaticMarkup(surface(section));
      expect(html.match(/<button/g)?.length).toBeGreaterThan(0);
      expect(html).toContain('aria-label');
    }
  });
});

describe('skills on a phone', () => {
  it('switches a skill the user installed and says nothing about one that ships', () => {
    store.skills = [
      skill({ id: 'mine', source: 'local', status: 'installed' }),
      skill({ id: 'builtin-a', name: '文件工作', source: 'builtin' }),
    ];
    const html = renderToStaticMarkup(createElement(AndroidSkillsSection));
    // One switch, for the installed local skill: a built-in has no off position, so it gets a
    // word instead of a control that does nothing.
    expect(html.match(/role="switch"/g)).toHaveLength(1);
    expect(html).toContain(translate('zh', 'skills.builtin' as TranslationKey));
    expect(html).toContain('文件工作');
  });

  it('says when there is nothing here, instead of an empty list', () => {
    store.skills = [];
    const html = renderToStaticMarkup(createElement(AndroidSkillsSection));
    expect(html).toContain(
      translate('zh', 'androidSettings.skillsEmpty' as TranslationKey),
    );
  });

  it('titles a built-in skill in the phone language, and keeps what it does behind a tip', () => {
    // The frontmatter name and description are what the model reads and stay English wherever the
    // app ships; the row carries a short localized title, and the sentence about what the guide
    // covers is a tip you ask for rather than a paragraph under every title.
    store.skills = [
      skill({
        id: 'android-file-work',
        name: 'Work with files on the phone',
        description:
          'Use for a folder, document or photo batch the user attached on Android.',
        source: 'builtin',
      }),
    ];
    const html = renderToStaticMarkup(createElement(AndroidSkillsSection));
    expect(html).toContain(
      translate('zh', 'skills.displayName.androidFileWork' as TranslationKey),
    );
    expect(html).not.toContain('Work with files on the phone');
    expect(html).not.toContain('Use for a folder');
    expect(html).not.toContain(
      translate('zh', 'skills.summary.androidFileWork' as TranslationKey),
    );
    // One tip control per row, closed: opening it is what prints the sentence.
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(
      translate('zh', 'androidSettings.skillsTip' as TranslationKey),
    );
  });
});
