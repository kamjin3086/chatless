'use client';

import { useEffect, useState } from 'react';
import {
  DEFAULT_RUN_SETTINGS,
  getRunSettings,
  RUN_SETTINGS_CHANGED,
  type RunSettings,
} from '@/lib/mcp/agentLoop/runSettings';

/**
 * Read-only live snapshot of the persisted agent run settings, for consumers
 * that render from them (the chat rows) without the editor's save/reset
 * plumbing. Starts at the defaults, reloads on mount and on every
 * RUN_SETTINGS_CHANGED event. SSR-safe: no window access outside the effect,
 * and a failed read keeps the defaults instead of breaking the render.
 */
export function useRunSettingsSnapshot(): RunSettings {
  const [settings, setSettings] = useState<RunSettings>(DEFAULT_RUN_SETTINGS);

  useEffect(() => {
    // Revision guard: a late read from a superseded reload must not overwrite
    // a newer one (same pattern as the compaction threshold in
    // ContextCompressionButton).
    let revision = 0;
    const reload = async () => {
      const current = ++revision;
      const next = await getRunSettings().catch(() => DEFAULT_RUN_SETTINGS);
      if (current === revision) setSettings(next);
    };
    void reload();
    if (typeof window !== 'undefined') {
      window.addEventListener(RUN_SETTINGS_CHANGED, reload);
    }
    return () => {
      revision++;
      if (typeof window !== 'undefined') {
        window.removeEventListener(RUN_SETTINGS_CHANGED, reload);
      }
    };
  }, []);

  return settings;
}
