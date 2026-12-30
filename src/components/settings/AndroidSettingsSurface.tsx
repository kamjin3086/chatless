'use client';

// Navigation sits below the content on phones so long model IDs can use the full width.
import React from 'react';
import {
  ArrowLeft,
  Cpu,
  Globe,
  Info,
  Puzzle,
  SlidersHorizontal,
} from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n/types';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/utils';
import dynamic from 'next/dynamic';

// The models list is the heavier half of this surface, and a reader who came for skills should
// not pay for it - which is how ChatLayout loaded it before the surface existed.
const AiModelSettings = dynamic(() =>
  import('@/components/settings/AiModelSettings').then(
    (module) => module.AiModelSettings,
  ),
);
import { AndroidSkillsSection } from '@/components/settings/AndroidSkillsSection';
import { AndroidAboutSection } from '@/components/settings/AndroidAboutSection';
import { AndroidRunSettingsSection } from '@/components/settings/AndroidRunSettingsSection';
import { WebSearchSettings } from '@/components/settings/WebSearchSettings';
import type { AndroidSettingsSection } from '@/components/chat/androidChatNavigation';

/**
 * What the rail offers, in the order it shows.
 *
 * Exported because the labels have to exist in every locale and the test for that reads this
 * list rather than a copy of it - a section added without its translation is what the check
 * catches, not a section added without an icon.
 */
export const ANDROID_SETTINGS_SECTIONS: readonly {
  id: AndroidSettingsSection;
  icon: typeof Cpu;
  labelKey: TranslationKey;
}[] = [
  { id: 'models', icon: Cpu, labelKey: 'androidSettings.models' },
  { id: 'webSearch', icon: Globe, labelKey: 'settings.nav.webSearch' },
  { id: 'skills', icon: Puzzle, labelKey: 'androidSettings.skills' },
  {
    id: 'agentRun',
    icon: SlidersHorizontal,
    labelKey: 'agentRunSettings.title',
  },
  { id: 'about', icon: Info, labelKey: 'androidSettings.about' },
];

interface AndroidSettingsSurfaceProps {
  section: AndroidSettingsSection;
  onSection: (section: AndroidSettingsSection) => void;
  onBack: () => void;
  /** The "add a provider" flow asked to land on the picker, not on the list. */
  addProvider: boolean;
  onOpenConversation?: () => void;
}

export function AndroidSettingsSurface({
  section,
  onSection,
  onBack,
  addProvider,
  onOpenConversation,
}: AndroidSettingsSurfaceProps) {
  const t = useTranslation();
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col glass-surface">
      <header className="app-topbar flex shrink-0 items-center gap-2 border-b border-slate-200/70 px-2 dark:border-white/[0.06]">
        <IconButton
          icon={ArrowLeft}
          className="size-12"
          title={t('androidChat.back')}
          onClick={onBack}
        />
        <h1 className="text-[17px] font-semibold tracking-[-0.01em] text-slate-900 dark:text-slate-50">
          {t('androidSettings.title')}
        </h1>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <nav
          data-settings-tabs
          aria-label={t('androidSettings.title')}
          className="order-last flex shrink-0 items-stretch overflow-x-auto border-t border-slate-200/70 bg-slate-50 pb-[env(safe-area-inset-bottom)] dark:border-white/[0.06] dark:bg-slate-950"
        >
          {ANDROID_SETTINGS_SECTIONS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onSection(item.id)}
                className={cn(
                  'group flex min-h-14 min-w-14 flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-xs [overflow-wrap:anywhere] leading-tight transition-colors',
                  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
                  active
                    ? 'font-medium text-sky-700 dark:text-sky-200'
                    : 'text-slate-500 dark:text-slate-400',
                )}
              >
                <span
                  className={cn(
                    'flex h-7 w-12 items-center justify-center rounded-full transition-colors',
                    active
                      ? 'bg-sky-600/12 dark:bg-sky-400/15'
                      : 'group-hover:bg-slate-500/[0.07] group-active:bg-slate-500/[0.12] dark:group-hover:bg-white/[0.06] dark:group-active:bg-white/[0.1]',
                  )}
                >
                  <item.icon className="size-5" aria-hidden />
                </span>
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </nav>
        <div
          key={section}
          className={cn(
            'min-h-0 min-w-0 flex-1 bg-slate-50/80 dark:bg-slate-950/40',
            section === 'models' ? 'overflow-hidden' : 'overflow-y-auto',
          )}
        >
          {section === 'webSearch' ? (
            <WebSearchSettings compact />
          ) : section === 'skills' ? (
            <AndroidSkillsSection />
          ) : section === 'agentRun' ? (
            <AndroidRunSettingsSection
              onOpenConversation={onOpenConversation}
            />
          ) : section === 'about' ? (
            <AndroidAboutSection />
          ) : (
            <AiModelSettings compact startWithProviderPicker={addProvider} />
          )}
        </div>
      </div>
    </section>
  );
}
