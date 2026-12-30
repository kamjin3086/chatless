'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Code2,
  ExternalLink,
  Globe,
  MessageCircle,
  UserRound,
} from 'lucide-react';
import { APP_INFO, getVersionInfo } from '@/config/app-info';
import { toast } from '@/components/ui/sonner';
import { useTranslation } from '@/i18n/useTranslation';
import { linkOpener } from '@/lib/utils/linkOpener';
import { cn } from '@/lib/utils';
import {
  SettingsSectionHeader,
  settingsCardClass,
  settingsIconTileClass,
  settingsPageClass,
  settingsPrimaryButtonClass,
  settingsRowButtonClass,
} from './androidSettingsChrome';

export function AndroidAboutSection() {
  const t = useTranslation();
  const [version, setVersion] = useState(() => getVersionInfo().version);

  useEffect(() => {
    let active = true;
    void import('@tauri-apps/api/app')
      .then(({ getVersion }) => getVersion())
      .then((installed) => {
        if (active && installed) setVersion(installed);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const open = useCallback(
    async (url: string) => {
      try {
        if (!(await linkOpener.openLink(url, { showError: false }))) {
          toast.error(t('about.linkFailed'));
        }
      } catch {
        toast.error(t('about.linkFailed'));
      }
    },
    [t],
  );

  const links = [
    {
      key: 'author',
      icon: UserRound,
      label: t('androidAbout.author'),
      value: APP_INFO.author,
      url: 'https://github.com/' + APP_INFO.author,
    },
    {
      key: 'repository',
      icon: Code2,
      label: t('androidAbout.repository'),
      value: 'GitHub',
      url: APP_INFO.repository,
    },
    {
      key: 'website',
      icon: Globe,
      label: t('androidAbout.website'),
      value: undefined,
      url: APP_INFO.website,
    },
    {
      key: 'feedback',
      icon: MessageCircle,
      label: t('androidAbout.feedback'),
      value: undefined,
      url: APP_INFO.repository + '/issues',
    },
  ] as const;

  const openExternal = (url: string) => (event: React.MouseEvent) => {
    event.preventDefault();
    void open(url);
  };

  return (
    <div className={settingsPageClass}>
      <div className="px-1">
        <SettingsSectionHeader title={t('androidSettings.about')} />
      </div>

      <section
        className={cn(
          settingsCardClass,
          'flex flex-col items-center px-5 py-6 text-center',
        )}
      >
        <img
          src="/logo-windows.png"
          alt=""
          width={72}
          height={72}
          className="size-[72px] rounded-[1.25rem] shadow-sm"
        />
        <h2 className="mt-4 text-xl font-semibold tracking-[-0.02em] text-slate-900 dark:text-slate-50">
          {APP_INFO.name}
        </h2>
        <p className="mt-1.5 max-w-[17rem] text-[13px] leading-relaxed text-slate-500 dark:text-slate-400">
          {t('app.about.tagline')}
        </p>
        <p
          data-android-version
          className="mt-3 inline-flex min-h-7 items-center rounded-full bg-slate-100 px-3 text-xs font-medium tabular-nums text-slate-600 dark:bg-white/[0.07] dark:text-slate-300"
        >
          {t('androidAbout.version')} {version}
        </p>
      </section>

      <section className={cn(settingsCardClass, 'p-4')}>
        <a
          data-android-updates
          href={APP_INFO.releases}
          target="_blank"
          rel="noopener noreferrer"
          onClick={openExternal(APP_INFO.releases)}
          className={settingsPrimaryButtonClass}
        >
          <ExternalLink aria-hidden className="size-4" />
          {t('androidAbout.check')}
        </a>
        <p className="mt-2 text-center text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {t('androidAbout.openReleasesHint')}
        </p>
      </section>

      <div className={settingsCardClass}>
        {links.map(({ key, icon: Icon, label, value, url }, index) => (
          <a
            key={key}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={openExternal(url)}
            className={cn(
              settingsRowButtonClass,
              index > 0 && 'border-t border-slate-100 dark:border-white/[0.06]',
            )}
          >
            <span className={settingsIconTileClass}>
              <Icon aria-hidden className="size-4" />
            </span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {value && (
              <span className="max-w-[40%] truncate text-xs text-slate-400 dark:text-slate-500">
                {value}
              </span>
            )}
            <ExternalLink
              aria-hidden
              className="size-3.5 shrink-0 text-slate-400"
            />
          </a>
        ))}
      </div>
    </div>
  );
}
