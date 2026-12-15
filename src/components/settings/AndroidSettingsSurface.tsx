'use client';

/**
 * The phone's settings as one surface with a rail of icons on the left (#212 follow-up).
 *
 * A phone had one settings screen - the model list - reached from a gear that was really
 * "管理模型". Skills, and anything else that grows a surface of its own, cannot each take over
 * the whole screen with their own back button: the reader would be carrying a stack of screens
 * that are all "somewhere you go from the chat" and are not that.
 *
 * So one surface, one back, and a rail that says where you are. Icons carry it because two of
 * the three labels are two Chinese characters and a phone has the width for the icons more
 * reliably than for a text menu. The current entry carries the tonal pill behind its icon and the
 * sky ink on its label - the navigation-rail shape, and the same selection language the
 * conversation drawer uses - so it reads as a piece of the surface rather than a column of loose
 * icons next to a hairline.
 */
import React from 'react';
import { ArrowLeft, Cpu, FileDown, Puzzle } from 'lucide-react';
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
import { AndroidLogsSection } from '@/components/settings/AndroidLogsSection';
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
  { id: 'skills', icon: Puzzle, labelKey: 'androidSettings.skills' },
  { id: 'logs', icon: FileDown, labelKey: 'androidSettings.logs' },
];

interface AndroidSettingsSurfaceProps {
  section: AndroidSettingsSection;
  onSection: (section: AndroidSettingsSection) => void;
  onBack: () => void;
  /** The "add a provider" flow asked to land on the picker, not on the list. */
  addProvider: boolean;
}

export function AndroidSettingsSurface({
  section,
  onSection,
  onBack,
  addProvider,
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
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t('androidSettings.title')}
          className="flex w-[4.5rem] shrink-0 flex-col gap-2 border-r border-slate-200/70 bg-slate-100/60 px-1.5 pt-3 dark:border-white/[0.06] dark:bg-white/[0.03]"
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
                  'group flex min-h-16 w-full flex-col items-center justify-center gap-1.5 rounded-2xl py-2 text-[11px] leading-tight transition-colors',
                  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
                  active
                    ? 'font-medium text-sky-700 dark:text-sky-200'
                    : 'text-slate-500 dark:text-slate-400',
                )}
              >
                <span
                  className={cn(
                    'flex size-11 items-center justify-center rounded-full transition-colors',
                    active
                      ? 'bg-sky-600/12 dark:bg-sky-400/15'
                      : 'group-hover:bg-slate-500/[0.07] group-active:bg-slate-500/[0.12] dark:group-hover:bg-white/[0.06] dark:group-active:bg-white/[0.1]',
                  )}
                >
                  <item.icon className="size-[22px]" aria-hidden />
                </span>
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </nav>
        <div className="min-h-0 flex-1 overflow-auto">
          {section === 'skills' ? (
            <AndroidSkillsSection />
          ) : section === 'logs' ? (
            <AndroidLogsSection />
          ) : (
            <AiModelSettings compact startWithProviderPicker={addProvider} />
          )}
        </div>
      </div>
    </section>
  );
}
