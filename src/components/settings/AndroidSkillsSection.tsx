'use client';

/**
 * Skills on the phone (#212 follow-up).
 *
 * Skills were a desktop screen: the list lived on `/extensions`, which a phone can reach but
 * nobody does, because the phone's own surfaces never pointed there. So the phone's model read
 * its guides - the built-in ones ship with it now - while the person holding the phone could
 * not see that they existed, or switch off something they had installed.
 *
 * This is the same list the desktop shows, with the affordances the skill actually allows
 * (`skillCapabilities` answers that once for every surface): a built-in skill gets a word
 * about what it is, not a switch that does nothing. Titles come from `skillDisplayCopy`, in the
 * phone's language, and what a guide is for sits behind the info control rather than under every
 * title - the list is scanned by title.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Info, Puzzle, RotateCcw } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { useSkillStore } from '@/store/skillStore';
import { useChatStore } from '@/store/chatStore';
import { useConversationAccessStore } from '@/store/conversationAccessStore';
import { useScriptGrantStore } from '@/store/scriptGrantStore';
import { scriptConversationGrantKey } from '@/lib/mcp/scriptGrant';
import { getSkillManager } from '@/lib/skills';
import type { Skill } from '@/lib/skills/types';
import { Switch } from '@/components/ui/switch';
import { SkillDetailDialog } from '@/components/skills/SkillDetailDialog';
import { skillCapabilities } from '@/components/skills/skillCapabilities';
import { skillDisplayCopy } from '@/components/skills/skillDisplay';
import { cn } from '@/lib/utils';
import {
  SettingsEmpty,
  SettingsSectionHeader,
  SettingsSkeletons,
  settingsRowClass,
} from './androidSettingsChrome';

export function AndroidSkillsSection() {
  const t = useTranslation();
  const skills = useSkillStore((state) => state.skills);
  const isLoading = useSkillStore((state) => state.isLoading);
  const conversationId = useChatStore((state) => state.currentConversationId);
  const globalScriptEnabled = useScriptGrantStore(
    (state) => state.globalEnabled ?? false,
  );
  const conversationTools = useConversationAccessStore((state) =>
    conversationId ? state.conversations[conversationId]?.tools : undefined,
  );
  const scriptEnabled =
    globalScriptEnabled ||
    Boolean(conversationTools?.includes(scriptConversationGrantKey()));
  const [detail, setDetail] = useState<Skill | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // What a guide is for is worth one line, not a paragraph under every title - the list is
  // scanned by title, and the sentence is what you ask for when a title is not enough.
  const [tipFor, setTipFor] = useState<string | null>(null);

  // The manager owns the loaders and pushes what it finds into the store; `initialize` wires
  // that subscription, `refresh` is what makes a skill installed after start-up show up.
  useEffect(() => {
    const manager = getSkillManager();
    manager.initialize();
    void manager.refresh().catch(() => undefined);
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await getSkillManager().refresh();
    } finally {
      setRefreshing(false);
    }
  }, []);

  const toggle = useCallback((skill: Skill, enabled: boolean) => {
    const manager = getSkillManager();
    if (enabled) manager.enableSkill(skill.id);
    else manager.disableSkill(skill.id);
  }, []);

  const uninstall = useCallback(async (skill: Skill) => {
    await getSkillManager().uninstallSkill(skill.id);
    setDetail(null);
  }, []);

  const openDetail = useCallback(
    (skill: Skill) => {
      // The dialog is shared with the desktop and prints what the skill carries; on the phone the
      // frontmatter name is the model-facing English one, so the entry it opens carries the title
      // and summary the reader was just shown. Nothing else about the skill is rewritten.
      const copy = skillDisplayCopy(skill, t);
      setDetail({ ...skill, name: copy.title, description: copy.summary });
    },
    [t],
  );

  const renderSkill = (skill: Skill) => {
    const caps = skillCapabilities(skill);
    const copy = skillDisplayCopy(skill, t);
    const tipOpen = tipFor === skill.id;
    const scriptingDisabled =
      skill.id === 'android-scripting' && !scriptEnabled;
    return (
      <li key={skill.id}>
        <div className={cn(settingsRowClass, 'py-2.5')}>
          <button
            type="button"
            onClick={() => openDetail(skill)}
            className="flex min-w-0 flex-1 items-center gap-2 py-1 text-start"
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-start gap-2">
                <span className="min-w-0 flex-1 text-[15px] font-medium leading-snug text-slate-900 dark:text-slate-50">
                  {copy.title}
                </span>
                {caps.isBuiltin && (
                  <span className="mt-0.5 shrink-0 rounded-md bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-300">
                    {t('skills.builtin')}
                  </span>
                )}
              </span>
              {scriptingDisabled && (
                <span className="mt-1 block text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                  {t('androidSettings.skillScriptingDisabledHint')}
                </span>
              )}
              {tipOpen && (
                <span className="mt-1 block text-[12px] leading-relaxed text-slate-600 dark:text-slate-400">
                  {copy.summary}
                </span>
              )}
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-slate-400 dark:text-slate-500"
              aria-hidden
            />
          </button>
          <span className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-expanded={tipOpen}
              aria-label={t('androidSettings.skillsTip')}
              onClick={() => setTipFor(tipOpen ? null : skill.id)}
              className={cn(
                'flex size-11 items-center justify-center rounded-xl transition-colors',
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
                tipOpen
                  ? 'bg-sky-600/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-200'
                  : 'text-slate-400 active:bg-slate-500/10 dark:text-slate-500 dark:active:bg-white/10',
              )}
            >
              <Info className="size-4 shrink-0" aria-hidden />
            </button>
            {caps.canToggleEnabled && (
              <Switch
                checked={skill.enabled === true}
                onCheckedChange={(checked) => toggle(skill, checked)}
                aria-label={t('androidSettings.skillsToggle')}
              />
            )}
          </span>
        </div>
      </li>
    );
  };

  const installedSkills = skills.filter(
    (skill) => !skillCapabilities(skill).isBuiltin,
  );
  const builtinSkills = skills.filter(
    (skill) => skillCapabilities(skill).isBuiltin,
  );

  return (
    <div className="flex min-h-0 flex-col p-4">
      <SettingsSectionHeader
        title={t('androidSettings.skills')}
        tip={{
          label: t('androidSettings.skillsAbout'),
          text: t('androidSettings.skillsHint'),
        }}
        action={{
          icon: RotateCcw,
          label: t('skills.refresh'),
          onClick: () => void refresh(),
          busy: refreshing,
          disabled: refreshing,
        }}
      />

      {isLoading && skills.length === 0 ? (
        <SettingsSkeletons />
      ) : skills.length === 0 ? (
        <SettingsEmpty icon={Puzzle} text={t('androidSettings.skillsEmpty')} />
      ) : (
        <div className="pb-4">
          {installedSkills.length > 0 && (
            <ul className="flex flex-col gap-2.5">
              {installedSkills.map(renderSkill)}
            </ul>
          )}
          {builtinSkills.length > 0 && (
            <section
              aria-label={t('androidSettings.builtinSkills')}
              className={installedSkills.length > 0 ? 'mt-5' : undefined}
            >
              <h4 className="px-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                {t('androidSettings.builtinSkills')}
              </h4>
              <p className="mt-1 px-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                {t('androidSettings.builtinSkillsHint')}
              </p>
              <ul className="mt-2 flex flex-col gap-2.5">
                {builtinSkills.map(renderSkill)}
              </ul>
            </section>
          )}
        </div>
      )}

      <SkillDetailDialog
        skill={detail}
        open={!!detail}
        onOpenChange={(open) => !open && setDetail(null)}
        onToggleEnabled={toggle}
        onUninstall={(skill) => void uninstall(skill)}
      />
    </div>
  );
}
