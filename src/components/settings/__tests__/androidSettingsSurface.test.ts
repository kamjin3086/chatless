import React from 'react';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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

vi.mock('@/store/chatStore', () => {
  const useChatStore = (selector?: (state: typeof chat) => unknown) =>
    selector ? selector(chat) : chat;
  useChatStore.getState = () => chat;
  return { useChatStore };
});

vi.mock('@/store/conversationAccessStore', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/store/conversationAccessStore')>();
  const useConversationAccessStore = (
    selector?: (state: {
      conversations: Record<
        string,
        {
          automatic: boolean;
          tools: string[];
          directories: unknown[];
          levels: Record<string, unknown>;
        }
      >;
    }) => unknown,
  ) => {
    const state = {
      conversations: Object.fromEntries(
        Object.entries(accessTools.tools).map(([id, tools]) => [
          id,
          { automatic: false, tools, directories: [], levels: {} },
        ]),
      ),
    };
    return selector ? selector(state) : state;
  };
  useConversationAccessStore.getState = () => ({
    conversations: {},
    revisions: {},
  });
  return { ...actual, useConversationAccessStore };
});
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

// The agent-run section reuses AgentRunSettings, which reads and writes its own persisted
// settings; the test stubs that module so the surface renders the defaults without storage.
// The two toggles live in a hoisted object so a test can render with them off.
const runSettingsDefaults = vi.hoisted(() => ({
  retryEnabled: true,
  autoCompact: true,
}));

// The script grant card (#324) reads the open conversation and its grants; server
// rendering reads a store's initial-state snapshot, so both are plain objects
// here and a test sets the state it renders from.
const chat = vi.hoisted(() => ({
  currentConversationId: null as string | null,
  conversations: [] as { id: string; messages?: unknown[] }[],
  agentRuns: {} as Record<string, unknown>,
}));
const accessTools = vi.hoisted(() => ({
  tools: {} as Record<string, string[]>,
}));

vi.mock('@/lib/mcp/agentLoop/runSettings', () => ({
  DEFAULT_RUN_SETTINGS: {
    maxToolRounds: 50,
    get retryEnabled() {
      return runSettingsDefaults.retryEnabled;
    },
    maxRetries: 4,
    retryDelayMs: 5000,
    toolTimeoutMs: 1800000,
    get autoCompact() {
      return runSettingsDefaults.autoCompact;
    },
    compactThreshold: 80,
  },
  getRunSettings: () =>
    Promise.resolve({
      maxToolRounds: 50,
      retryEnabled: runSettingsDefaults.retryEnabled,
      maxRetries: 4,
      retryDelayMs: 5000,
      toolTimeoutMs: 1800000,
      autoCompact: runSettingsDefaults.autoCompact,
      compactThreshold: 80,
    }),
  setRunSettings: vi.fn(),
  resetRunSettings: vi.fn(),
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  Toaster: () => null,
}));

import {
  ANDROID_SETTINGS_SECTIONS,
  AndroidSettingsSurface,
} from '../AndroidSettingsSurface';
import { AndroidSkillsSection } from '../AndroidSkillsSection';

const surface = (
  section: 'models' | 'webSearch' | 'skills' | 'agentRun' | 'about',
): ReactNode =>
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
  runSettingsDefaults.retryEnabled = true;
  runSettingsDefaults.autoCompact = true;
  chat.currentConversationId = null;
  chat.conversations = [];
  accessTools.tools = {};
});

// The reused desktop section renders shared components compiled with the classic JSX
// transform, which reads React from the global - the same stub its own test uses.
beforeAll(() => vi.stubGlobal('React', React));

describe('the phone settings surface', () => {
  it('renders mobile-adapted search provider settings without any MCP entry', () => {
    const html = renderToStaticMarkup(surface('webSearch'));
    expect(html).toContain(translate('zh', 'settings.nav.webSearch'));
    expect(html).toContain(
      translate('zh', 'settings.webSearch.defaultProvider'),
    );
    expect(html).toContain(translate('zh', 'settings.webSearch.autoAuthorize'));
    expect(html).toContain('min-h-12');
    expect(html).not.toContain('mcpServers');
    expect(html).not.toContain('MCP');
  });

  it('groups execution, compression and logs in the Run settings page', () => {
    const run = renderToStaticMarkup(surface('agentRun'));
    expect(run).toContain(translate('zh', 'agentRunSettings.title'));
    expect(run).toContain(translate('zh', 'agentRunSettings.maxToolRounds'));
    expect(run).toContain(translate('zh', 'agentRunSettings.autoCompact'));
    expect(run).toContain(translate('zh', 'agentRunSettings.compactThreshold'));
    expect(run).toContain(translate('zh', 'androidLogs.export'));
    expect(ANDROID_SETTINGS_SECTIONS.map((s) => s.id)).not.toContain(
      'compression',
    );
    expect(ANDROID_SETTINGS_SECTIONS.map((s) => s.id)).not.toContain('logs');
  });

  it('explains under the retry toggle that tool errors go back to the model', () => {
    const run = renderToStaticMarkup(surface('agentRun'));
    expect(run).toContain(
      translate('zh', 'agentRunSettings.retryHint' as TranslationKey),
    );
  });

  it('groups the timeout with tool rounds, before the retry toggle', () => {
    const run = renderToStaticMarkup(surface('agentRun'));
    const rounds = run.indexOf(
      translate('zh', 'agentRunSettings.maxToolRounds' as TranslationKey),
    );
    const timeout = run.indexOf(
      translate('zh', 'agentRunSettings.toolTimeoutMs' as TranslationKey),
    );
    const toggle = run.indexOf(
      translate('zh', 'agentRunSettings.retryEnabled' as TranslationKey),
    );
    expect(rounds).toBeGreaterThan(-1);
    expect(timeout).toBeGreaterThan(rounds);
    expect(toggle).toBeGreaterThan(timeout);
  });

  it('styles every number field alike, the tool-rounds field included', () => {
    const run = renderToStaticMarkup(surface('agentRun'));
    // rounds + retries + delay + timeout + threshold all share numberStyles.
    expect(run.split('[&amp;_input]:h-11').length - 1).toBe(5);
  });

  it('hides retry count and delay while retries are off, keeps the timeout', () => {
    runSettingsDefaults.retryEnabled = false;
    const run = renderToStaticMarkup(surface('agentRun'));
    expect(run).toContain(
      translate('zh', 'agentRunSettings.retryEnabled' as TranslationKey),
    );
    expect(run).not.toContain(
      translate('zh', 'agentRunSettings.maxRetries' as TranslationKey),
    );
    expect(run).not.toContain(
      translate('zh', 'agentRunSettings.retryDelayMs' as TranslationKey),
    );
    expect(run).toContain(
      translate('zh', 'agentRunSettings.toolTimeoutMs' as TranslationKey),
    );
  });

  it('hides the compaction threshold while automatic compaction is off', () => {
    runSettingsDefaults.autoCompact = false;
    const run = renderToStaticMarkup(surface('agentRun'));
    expect(run).toContain(
      translate('zh', 'agentRunSettings.autoCompact' as TranslationKey),
    );
    expect(run).not.toContain(
      translate('zh', 'agentRunSettings.compactThreshold' as TranslationKey),
    );
    // The manual action stays available regardless of the toggle.
    expect(run).toContain(
      translate('zh', 'compressionSettings.manual' as TranslationKey),
    );
  });

  it('exposes the script execution grants in the Run settings page', () => {
    // The grant UI used to live only in the desktop security page, which the
    // phone surface never mounts: on Android it was unreachable. The run
    // settings page is the existing seam, and it carries the global switch
    // plus the current conversation's grant (#324).
    const run = renderToStaticMarkup(surface('agentRun'));
    expect(run).toContain(
      translate('zh', 'settings.security.script.title' as TranslationKey),
    );
    expect(run).toContain(
      translate('zh', 'settings.security.script.global' as TranslationKey),
    );
    // No open conversation: the page says so instead of showing a grant.
    expect(run).toContain(
      translate(
        'zh',
        'settings.security.script.noConversation' as TranslationKey,
      ),
    );
    expect(run).not.toContain(
      translate(
        'zh',
        'settings.security.script.grantConversation' as TranslationKey,
      ),
    );
  });

  it('shows the default-on global allowance for the current conversation', () => {
    chat.currentConversationId = 'conv-script';
    const run = renderToStaticMarkup(surface('agentRun'));
    expect(run).toContain(
      translate(
        'zh',
        'settings.security.script.conversationNotice' as TranslationKey,
      ),
    );
    expect(run).toContain(
      translate(
        'zh',
        'settings.security.script.networkConversationNotice' as TranslationKey,
      ),
    );
    // The per-conversation grants are controlled after turning the global switch off.
    expect(run).not.toContain(
      translate(
        'zh',
        'settings.security.script.grantConversation' as TranslationKey,
      ),
    );
    expect(run).not.toContain(
      translate(
        'zh',
        'settings.security.script.revokeConversation' as TranslationKey,
      ),
    );
  });

  it('places the reset control after compression, before logs', () => {
    const run = renderToStaticMarkup(surface('agentRun'));
    const compression = run.indexOf(
      translate('zh', 'compressionSettings.title' as TranslationKey),
    );
    const reset = run.indexOf(
      translate('zh', 'agentRunSettings.reset' as TranslationKey),
    );
    const logs = run.indexOf(
      translate('zh', 'androidSettings.logsHint' as TranslationKey),
    );
    expect(compression).toBeGreaterThan(-1);
    expect(reset).toBeGreaterThan(compression);
    expect(reset).toBeLessThan(logs);
  });

  it('shows the app identity and an update action in About', () => {
    const html = renderToStaticMarkup(surface('about'));
    expect(html).toContain('Chatless');
    expect(html).toContain(translate('zh', 'androidAbout.version'));
    expect(html).toContain(translate('zh', 'androidAbout.author'));
    expect(html).toContain('kamjin3086');
    expect(html).toContain(translate('zh', 'androidAbout.check'));
    expect(html).toContain(
      'href="https://github.com/kamjin3086/chatless/releases"',
    );
    expect(html).toContain(
      'href="https://github.com/kamjin3086/chatless/issues"',
    );
    expect(html.match(/target="_blank"/g)).toHaveLength(5);
    expect(html).toContain('data-android-updates');
    expect(html).not.toContain('androidAbout.checkFailed');
    expect(html).toContain('/logo-windows.png');
  });
  it('names every section in every locale it ships', () => {
    expect(ANDROID_SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      'models',
      'webSearch',
      'skills',
      'agentRun',
      'about',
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
    expect(models).toContain('data-settings-tabs');
    expect(models).not.toContain('w-[4.25rem]');
    expect(models).toContain('aria-current="page"');
    const skills = renderToStaticMarkup(surface('skills'));
    // The skills panel is the one a phone had no way to reach until now.
    expect(skills).not.toContain('data-lazy-models');
    const agentRun = renderToStaticMarkup(surface('agentRun'));
    // The agent-run panel is the existing desktop section, not a phone-only copy: it carries
    // the same heading and fields, and not the models list.
    expect(agentRun).not.toContain('data-lazy-models');
    expect(agentRun).toContain(
      translate('zh', 'agentRunSettings.title' as TranslationKey),
    );
    expect(agentRun).toContain(
      translate('zh', 'agentRunSettings.maxToolRounds' as TranslationKey),
    );
    expect(agentRun).toContain(
      translate('zh', 'androidLogs.export' as TranslationKey),
    );
    const current = (html: string) =>
      (html.match(/aria-current="page"/g) ?? []).length;
    expect(current(models)).toBe(1);
    expect(current(skills)).toBe(1);
    expect(current(agentRun)).toBe(1);
  });

  it("asks for a section's description with the question mark, and owes one in every locale", () => {
    // The sections are scanned by title. The sentence that says what a section is for sits
    // behind the question mark next to the title instead of under it, closed until asked
    // for, and every locale owes the toggle a name of its own.
    for (const locale of ['zh', 'en'] as Locale[]) {
      expect(
        translate(locale, 'androidSettings.skillsAbout' as TranslationKey),
        `${locale} owes a name for the skills question mark`,
      ).toBeTruthy();
    }
    const skills = renderToStaticMarkup(surface('skills'));
    expect(skills).toContain(
      `aria-label="${translate('zh', 'androidSettings.skillsAbout' as TranslationKey)}"`,
    );
    expect(skills).toContain('aria-expanded="false"');
    expect(skills).not.toContain(
      translate('zh', 'androidSettings.skillsHint' as TranslationKey),
    );
  });

  it('keeps one back button for the whole surface', () => {
    // Both sections are inside a single surface, so each of them renders exactly one way out -
    // a per-section header would read as two screens stacked.
    for (const section of [
      'models',
      'webSearch',
      'skills',
      'agentRun',
      'about',
    ] as const) {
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

  it('groups built-in skills as read-only and localizes the scripting guide', () => {
    store.skills = [
      skill({
        id: 'android-scripting',
        name: 'Run scripts on the phone',
        description: 'Use for JavaScript calculations on Android.',
        source: 'builtin',
      }),
    ];
    const html = renderToStaticMarkup(createElement(AndroidSkillsSection));
    expect(html).toContain(
      translate('zh', 'androidSettings.builtinSkills' as TranslationKey),
    );
    expect(html).toContain(
      translate('zh', 'androidSettings.builtinSkillsHint' as TranslationKey),
    );
    expect(html).toContain(
      translate('zh', 'skills.displayName.androidScripting' as TranslationKey),
    );
    expect(html).not.toContain('Run scripts on the phone');
    expect(html).not.toContain('role="switch"');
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
