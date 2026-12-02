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
 * about what it is, not a switch that does nothing.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from '@/i18n/useTranslation';
import { useSkillStore } from '@/store/skillStore';
import { getSkillManager } from '@/lib/skills';
import type { Skill } from '@/lib/skills/types';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { SkillDetailDialog } from '@/components/skills/SkillDetailDialog';
import { skillCapabilities } from '@/components/skills/skillCapabilities';
import { cn } from '@/lib/utils';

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

  return (
    <div className="flex min-h-0 flex-col gap-3 p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
          {t('androidSettings.skillsHint')}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={refreshing || isLoading}
          onClick={() => void refresh()}
        >
          {t('skills.refresh')}
        </Button>
      </div>

      {skills.length === 0 && !isLoading && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t('androidSettings.skillsEmpty')}
        </p>
      )}

      <ul className="flex flex-col gap-2 pb-4">
        {skills.map((skill) => {
          const caps = skillCapabilities(skill);
          return (
            <li key={skill.id}>
              <div
                className={cn(
                  'glass-surface flex items-start gap-2 rounded-xl border border-border/60 p-3',
                )}
              >
                <button
                  type="button"
                  onClick={() => setDetail(skill)}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">
                      {skill.name || skill.id}
                    </span>
                    {caps.isBuiltin && (
                      <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                        {t('skills.builtin')}
                      </span>
                    )}
                  </span>
                  <span className="mt-1 line-clamp-2 block text-xs leading-relaxed text-muted-foreground">
                    {skill.description}
                  </span>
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
