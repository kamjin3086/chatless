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
 * about what it is, not a switch that does nothing. Titles and summaries come from
 * `skillDisplayCopy`, so a built-in reads in the phone's language and is not cut off mid-sentence.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Puzzle, RotateCcw } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { useSkillStore } from '@/store/skillStore';
import { getSkillManager } from '@/lib/skills';
import type { Skill } from '@/lib/skills/types';
import { Switch } from '@/components/ui/switch';
import { SkillDetailDialog } from '@/components/skills/SkillDetailDialog';
import { skillCapabilities } from '@/components/skills/skillCapabilities';
import { skillDisplayCopy } from '@/components/skills/skillDisplay';
import {
  SettingsEmpty,
  SettingsSectionHeader,
  SettingsSectionHint,
  SettingsSkeletons,
  settingsRowClass,
} from './androidSettingsChrome';

export function AndroidSkillsSection() {
  const t = useTranslation();
  const skills = useSkillStore((state) => state.skills);
  const isLoading = useSkillStore((state) => state.isLoading);
  const [detail, setDetail] = useState<Skill | null>(null);
  const [refreshing, setRefreshing] = useState(false);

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

  return (
    <div className="flex min-h-0 flex-col p-4">
      <SettingsSectionHeader
        title={t('androidSettings.skills')}
        action={{
          icon: RotateCcw,
          label: t('skills.refresh'),
          onClick: () => void refresh(),
          busy: refreshing,
          disabled: refreshing,
        }}
      />
      <SettingsSectionHint>
        {t('androidSettings.skillsHint')}
      </SettingsSectionHint>

      {isLoading && skills.length === 0 ? (
        <SettingsSkeletons />
      ) : skills.length === 0 ? (
        <SettingsEmpty icon={Puzzle} text={t('androidSettings.skillsEmpty')} />
      ) : (
        <ul className="flex flex-col gap-2.5 pb-4">
          {skills.map((skill) => {
            const caps = skillCapabilities(skill);
            const copy = skillDisplayCopy(skill, t);
            return (
              <li key={skill.id}>
                <div className={settingsRowClass}>
                  <button
                    type="button"
                    onClick={() => openDetail(skill)}
                    className="flex min-w-0 flex-1 items-start gap-2 text-start"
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
                      <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-slate-600 dark:text-slate-400">
                        {copy.summary}
                      </span>
                    </span>
                    <ChevronRight
                      className="mt-1 size-4 shrink-0 text-slate-400 dark:text-slate-500"
                      aria-hidden
                    />
                  </button>
                  {caps.canToggleEnabled && (
                    <Switch
                      className="mt-1 shrink-0"
                      checked={skill.enabled === true}
                      onCheckedChange={(checked) => toggle(skill, checked)}
                      aria-label={t('androidSettings.skillsToggle')}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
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
