'use client';

import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * The default marker shared by the model rows and the thinking-level rows: a
 * star, filled yellow while the row is the default, hollow until hovered or
 * focused. One shape so both defaults read the same way; the caller owns the
 * write and the labels.
 */
export function DefaultStarButton({
  isDefault,
  setLabel,
  clearLabel,
  onToggle,
  hoverClass = 'group-hover:opacity-100',
  stopPointerUp = false,
  alwaysVisible = false,
}: {
  isDefault: boolean;
  setLabel: string;
  clearLabel: string;
  onToggle: (e: React.MouseEvent) => void;
  /** The hover group the star reveals inside; the model rows are a `group`. */
  hoverClass?: string;
  /** True inside a Radix select item: the item selects on its own pointerup,
   *  which bubbles from here and would unmount the row before the click fires. */
  stopPointerUp?: boolean;
  alwaysVisible?: boolean;
}) {
  const label = isDefault ? clearLabel : setLabel;
  return (
    <button
      type="button"
      data-default-state={isDefault ? 'default' : 'unset'}
      title={label}
      aria-label={label}
      aria-pressed={isDefault}
      onPointerUp={stopPointerUp ? (e) => e.stopPropagation() : undefined}
      onClick={(e) => onToggle(e)}
      className={cn(
        'shrink-0 rounded p-1 transition-opacity focus-visible:opacity-100',
        alwaysVisible && 'inline-flex size-11 items-center justify-center',
        alwaysVisible || isDefault ? 'opacity-100' : `opacity-0 ${hoverClass}`,
      )}
    >
      <Star
        aria-hidden="true"
        className={cn(
          alwaysVisible ? 'size-4' : 'h-3.5 w-3.5',
          isDefault
            ? 'fill-yellow-400 text-yellow-500 dark:text-yellow-400'
            : 'fill-transparent text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300',
        )}
      />
    </button>
  );
}
