import { create } from 'zustand';
import StorageUtil from '@/lib/storage';

/**
 * The global half of the script execution grant (#324): whether every
 * conversation may run embedded scripts without asking per call.
 *
 * Default off. The conversation half lives in `conversationAccessStore` as an
 * ordinary tool grant, so revoking one conversation never touches another.
 */
const STORE_KEY = 'script_grant_config';
const STORE_FILE = 'script-settings.json';

interface ScriptGrantConfig {
  globalEnabled: boolean;
  globalNetworkEnabled: boolean;
}

const DEFAULT_CONFIG: ScriptGrantConfig = {
  globalEnabled: false,
  globalNetworkEnabled: false,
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
    };
    await StorageUtil.setItem<ScriptGrantConfig>(STORE_KEY, config, STORE_FILE);
  },
  _load: async () => {
    const saved = await StorageUtil.getItem<ScriptGrantConfig>(
      STORE_KEY,
      null,
      STORE_FILE,
    );
    set({
      ...DEFAULT_CONFIG,
      ...(saved && typeof saved === 'object' ? saved : {}),
      initialized: true,
    });
  },
}));
