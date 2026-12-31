import { create } from 'zustand';
import StorageUtil from '@/lib/storage';

/**
 * The global half of the script execution grant (#324): whether every
 * conversation may run embedded scripts without asking per call.
 *
 * Both global grants are on for a fresh install so the embedded script tool is
 * usable immediately; the user can disable either in Settings. The conversation
 * half lives in `conversationAccessStore` as an ordinary tool grant, so
 * disabling one conversation never touches another.
 */
const STORE_KEY = 'script_grant_config';
const STORE_FILE = 'script-settings.json';

const DEFAULTS_VERSION = 2;

interface ScriptGrantConfig {
  globalEnabled: boolean;
  globalNetworkEnabled: boolean;
  defaultsVersion?: number;
}

const DEFAULT_CONFIG: ScriptGrantConfig = {
  globalEnabled: true,
  globalNetworkEnabled: true,
  defaultsVersion: DEFAULTS_VERSION,
};

interface ScriptGrantState extends ScriptGrantConfig {
  initialized: boolean;
  setGlobalEnabled: (enabled: boolean) => void;
  setGlobalNetworkEnabled: (enabled: boolean) => void;
  _save: () => Promise<void>;
  _load: () => Promise<void>;
}

export const useScriptGrantStore = create<ScriptGrantState>((set, get) => ({
  ...DEFAULT_CONFIG,
  initialized: false,
  setGlobalEnabled: (enabled) => {
    set({ globalEnabled: enabled });
    void get()._save();
  },
  setGlobalNetworkEnabled: (enabled) => {
    set({ globalNetworkEnabled: enabled });
    void get()._save();
  },
  _save: async () => {
    const config: ScriptGrantConfig = {
      globalEnabled: get().globalEnabled,
      globalNetworkEnabled: get().globalNetworkEnabled,
      defaultsVersion: DEFAULTS_VERSION,
    };
    await StorageUtil.setItem<ScriptGrantConfig>(STORE_KEY, config, STORE_FILE);
  },
  _load: async () => {
    const saved = await StorageUtil.getItem<ScriptGrantConfig>(
      STORE_KEY,
      null,
      STORE_FILE,
    );
    // Older builds saved the old default-off choice without a version. Reset that
    // one legacy shape to the current immediate-use defaults; choices made after
    // this migration carry the version and remain user-controlled.
    const legacy =
      !!saved &&
      typeof saved === 'object' &&
      saved.defaultsVersion !== DEFAULTS_VERSION;
    set({
      ...DEFAULT_CONFIG,
      ...(legacy || !saved || typeof saved !== 'object' ? {} : saved),
      defaultsVersion: DEFAULTS_VERSION,
      initialized: true,
    });
    if (legacy) await get()._save();
  },
}));
