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
 * reliably than for a text menu.
 */
import React from 'react';
import { ArrowLeft, Cpu, Puzzle } from 'lucide-react';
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
      <header className="app-topbar flex shrink-0 items-center gap-2 border-b border-border px-2">
        <IconButton
          icon={ArrowLeft}
          className="size-12"
          title={t('androidChat.back')}
          onClick={onBack}
        />
        <h1 className="text-base font-semibold">
          {t('androidSettings.title')}
        </h1>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t('androidSettings.title')}
          className="flex w-[4.5rem] shrink-0 flex-col gap-1 border-r border-border/60 py-2"
        >
          {ANDROID_SETTINGS_SECTIONS.map((item) => {
            const active = item.id === section;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSection(item.id)}
                className={cn(
                  'mx-1 flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-[11px] leading-tight transition-colors',
                  active
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground active:bg-slate-500/10 dark:active:bg-white/10',
                )}
              >
                <item.icon className="size-6" aria-hidden />
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </nav>
        <div className="min-h-0 flex-1 overflow-auto">
          {section === 'models' ? (
            <AiModelSettings compact startWithProviderPicker={addProvider} />
          ) : (
            <AndroidSkillsSection />
          )}
        </div>
      </div>
    </section>
  );
}
