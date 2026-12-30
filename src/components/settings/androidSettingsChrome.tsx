'use client';

/**
 * The chrome every phone settings section shares (#272 review).
 *
 * The first cut grew a header in each section on its own, and the two of them disagreed about
 * size, spacing and how a refresh button looks - which is what reads as rough rather than
 * unfinished. So the header, the section action and the row surface are defined once here and
 * each section says what its content is.
 *
 * Colours follow the conversation drawer's selection language (sky as the accent, `--primary`
 * being a near-neutral ink in this theme), and every row declares elevation once: a soft border
 * plus a tinted fill, never a bright hairline around a hollow box, which is what a dark theme
 * turns into a wireframe.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { HelpCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A tappable row: same shape and fill in every section, in both themes. */
export const settingsRowClass = cn(
  'flex w-full items-start gap-3 rounded-2xl border px-4 py-3.5 text-start transition-colors',
  'border-slate-200/80 bg-white active:bg-slate-100/80',
  'dark:border-white/[0.07] dark:bg-white/[0.045] dark:active:bg-white/[0.08]',
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
);

/** Shared visual grammar for the phone settings pages: quiet paper, one border, clear type. */
export const settingsPageClass = 'flex min-h-0 flex-col gap-3 p-4';
export const settingsPageTitleClass =
  'text-[18px] font-semibold tracking-[-0.015em] text-slate-900 dark:text-slate-50';
export const settingsPageHintClass =
  'mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400';
export const settingsCardClass =
  'overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-white/[0.07] dark:bg-white/[0.045] dark:shadow-none';
export const settingsCardPaddedClass = cn(settingsCardClass, 'p-4');
export const settingsCardTitleClass =
  'text-[15px] font-semibold tracking-[-0.01em] text-slate-900 dark:text-slate-50';
export const settingsRowButtonClass = cn(
  'flex min-h-14 w-full items-center gap-3 px-4 py-3 text-start text-sm text-slate-700 transition-colors active:bg-slate-100/80 dark:text-slate-200 dark:active:bg-white/[0.06]',
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
);
export const settingsIconTileClass =
  'flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-white/[0.07] dark:text-slate-300';
export const settingsPrimaryButtonClass = cn(
  'flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white transition-colors active:bg-sky-700 disabled:opacity-50 dark:bg-sky-500 dark:active:bg-sky-600',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
);
export const settingsSecondaryButtonClass = cn(
  'flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-white px-4 text-sm font-medium text-slate-700 transition-colors active:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.045] dark:text-slate-200 dark:active:bg-white/[0.08]',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
);

interface SettingsSectionHeaderProps {
  title: string;
  /**
   * What the section is for, behind the question mark next to the title: the list is
   * scanned by title, and the sentence is what you ask for when the title is not enough.
   */
  tip?: {
    /** The toggle's accessible name, in the phone's language. */
    label: string;
    /** The sentence the tip prints when asked for. */
    text: string;
  };
  /** A quiet trailing affordance: refresh, export - never a second title. */
  action?: {
    icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
    label: string;
    onClick: () => void;
    disabled?: boolean;
    busy?: boolean;
  };
}

export function SettingsSectionHeader({
  title,
  tip,
  action,
}: SettingsSectionHeaderProps) {
  const [tipOpen, setTipOpen] = useState(false);
  const tipButtonRef = useRef<HTMLButtonElement>(null);
  const tipRegionRef = useRef<HTMLDivElement>(null);
  const tipId = useId();

  // The tip is a disclosure, not a floating layer: it prints under the title and gets out
  // of the way the same way any of them do - a tap anywhere outside, or Escape.
  useEffect(() => {
    if (!tip || !tipOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!tipRegionRef.current?.contains(event.target as Node)) {
        setTipOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setTipOpen(false);
      tipButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [tip, tipOpen]);

  return (
    <div ref={tipRegionRef}>
      <div className="flex items-start justify-between gap-3 pb-1">
        <div className="flex min-w-0 items-center gap-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-slate-900 dark:text-slate-50">
            {title}
          </h2>
          {tip && (
            <button
              ref={tipButtonRef}
              type="button"
              aria-expanded={tipOpen}
              aria-controls={tipOpen ? tipId : undefined}
              aria-label={tip.label}
              onClick={() => setTipOpen((open) => !open)}
              className={cn(
                'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl transition-colors',
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400',
                tipOpen
                  ? 'bg-sky-600/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-200'
                  : 'text-slate-400 active:bg-slate-500/10 dark:text-slate-500 dark:active:bg-white/10',
              )}
            >
              <HelpCircle className="size-4 shrink-0" aria-hidden />
            </button>
          )}
        </div>
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            disabled={action.disabled}
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2.5 text-[13px] text-slate-500 transition-colors hover:bg-slate-500/[0.07] active:bg-slate-500/[0.12] disabled:opacity-50 dark:text-slate-400 dark:hover:bg-white/[0.07] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400"
          >
            <action.icon
              className={cn('size-4 shrink-0', action.busy && 'animate-spin')}
              aria-hidden
            />
            {action.label}
          </button>
        )}
      </div>
      {tip && tipOpen && (
        <div id={tipId}>
          <SettingsSectionHint>{tip.text}</SettingsSectionHint>
        </div>
      )}
    </div>
  );
}

/** The line under a section title: what the section is for, in one breath of prose. */
export function SettingsSectionHint({ children }: { children: string }) {
  return (
    <p className="max-w-[34rem] pb-4 text-[13px] leading-relaxed text-slate-600 dark:text-slate-400">
      {children}
    </p>
  );
}

/** Nothing here yet: named, explained, and not a blank stretch of scroll area. */
export function SettingsEmpty({
  icon: Icon,
  text,
}: {
  icon: ComponentType<{ className?: string }>;
  text: string;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      <Icon className="size-8 text-slate-300 dark:text-slate-600" aria-hidden />
      <p className="max-w-[22rem] text-[13px] leading-relaxed text-slate-500 dark:text-slate-400">
        {text}
      </p>
    </div>
  );
}

/** Rows that appear while the section is still filling in, at the height of real rows. */
export function SettingsSkeletons({ rows = 2 }: { rows?: number }) {
  return (
    <ul className="flex flex-col gap-2.5" aria-hidden>
      {Array.from({ length: rows }).map((_, index) => (
        <li
          key={index}
          className="rounded-2xl border border-slate-200/70 bg-slate-500/[0.05] px-4 py-3.5 dark:border-white/[0.05]"
        >
          <div className="h-4 w-1/2 animate-pulse rounded bg-slate-500/15 dark:bg-white/10" />
          <div className="mt-2.5 h-3 w-4/5 animate-pulse rounded bg-slate-500/10 dark:bg-white/[0.07]" />
        </li>
      ))}
    </ul>
  );
}
