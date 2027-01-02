"use client";

import { create } from "zustand";
import StorageUtil from "@/lib/storage";
import type { ToolCallStrategy, ToolCallCapability } from "@/lib/llm/config/tool-call-config";
import { detectCapability, inferProviderId } from "@/lib/llm/config/tool-call-config";

const STORAGE_FILE = 'tool-call-preferences.json';
const GLOBAL_STRATEGY_KEY = 'toolcall_global_strategy';
const PROVIDER_OVERRIDES_KEY = 'toolcall_provider_overrides';
const MODEL_OVERRIDES_KEY = 'toolcall_model_overrides';
// Versioned maps keyed by exact ProviderEntity.name. Legacy keys above hold
// inferred-family entries (keyed by inferProviderId) and are never merged
// into the versioned maps; see pendingLegacy / resolvePreference.
const SNAPSHOT_KEY = 'toolcall_preferences_v2';
const SHOW_TOOL_CALLS_KEY = 'toolcall_show_raw';
const AUTO_APPROVE_KEY = 'toolcall_auto_approve';

export type PreferenceStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ProviderOverride {
  strategy: ToolCallStrategy;
  enabled: boolean;
}

export interface ModelOverride {
  providerId: string;
  modelPattern: string;
  strategy: ToolCallStrategy;
  enabled: boolean;
}

export interface PreferenceResolution {
  strategy: ToolCallStrategy;
  scope: 'model' | 'provider' | 'global' | 'auto' | 'legacy';
}

interface ToolCallPreferencesState {
  initialized: boolean;
  status: PreferenceStatus;
  /** Exact-name (v2) overrides. */
  globalStrategy: ToolCallStrategy;
  providerOverrides: Record<string, ProviderOverride>;
  modelOverrides: Record<string, ModelOverride>;
  /** Inferred-family overrides loaded from the legacy keys, kept separate. */
  legacyProviderOverrides: Record<string, ProviderOverride>;
  legacyModelOverrides: Record<string, ModelOverride>;
  /** True while any enabled legacy entry awaits an explicit per-instance choice. */
  pendingLegacy: boolean;
  showRawToolCalls: boolean;
  autoApproveToolCalls: boolean;

  initialize: () => Promise<void>;
  ensureReady: () => Promise<void>;
  setGlobalStrategy: (strategy: ToolCallStrategy) => Promise<boolean>;
  setProviderOverride: (providerId: string, override: ProviderOverride) => Promise<boolean>;
  removeProviderOverride: (providerId: string) => Promise<boolean>;
  setModelOverride: (key: string, override: ModelOverride) => Promise<boolean>;
  removeModelOverride: (key: string) => Promise<boolean>;
  forgetProvider: (name: string) => Promise<boolean>;
  setShowRawToolCalls: (show: boolean) => void;
  setAutoApproveToolCalls: (auto: boolean) => void;

  resolvePreference: (providerName: string, modelName?: string) => PreferenceResolution;
  getEffectiveStrategy: (providerId: string, modelName?: string) => ToolCallStrategy;
  shouldUseNativeToolCalls: (providerId: string, modelName?: string) => boolean;
  getCapabilityWithOverride: (providerId: string, modelName?: string) => {
    capability: ToolCallCapability;
    strategy: ToolCallStrategy;
    isOverridden: boolean;
    source: 'user-model' | 'user-provider' | 'user-global' | 'config-model' | 'config-provider';
  };
}

const STRATEGIES: ReadonlySet<string> = new Set(['native', 'prompt', 'disabled', 'auto']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeProviderOverrides(value: unknown): Record<string, ProviderOverride> {
  if (!isRecord(value)) return {};
  const out: Record<string, ProviderOverride> = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    if (!key || !isRecord(entry) || !STRATEGIES.has(String(entry.strategy)) || typeof entry.enabled !== 'boolean') continue;
    out[key] = { strategy: entry.strategy as ToolCallStrategy, enabled: entry.enabled };
  }
  return out;
}

function sanitizeModelOverrides(value: unknown): Record<string, ModelOverride> {
  if (!isRecord(value)) return {};
  const out: Record<string, ModelOverride> = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    if (!key || !isRecord(entry) || typeof entry.providerId !== 'string' || !entry.providerId
      || typeof entry.modelPattern !== 'string' || !STRATEGIES.has(String(entry.strategy))
      || typeof entry.enabled !== 'boolean') continue;
    out[key] = {
      providerId: entry.providerId,
      modelPattern: entry.modelPattern,
      strategy: entry.strategy as ToolCallStrategy,
      enabled: entry.enabled,
    };
  }
  return out;
}

function findModelOverride(
  overrides: Record<string, ModelOverride>,
  providerId: string,
  modelName: string | undefined,
): ModelOverride | undefined {
  if (!modelName) return undefined;
  for (const override of Object.values(overrides)) {
    if (!override.enabled || override.providerId !== providerId) continue;
    try {
      if (new RegExp(override.modelPattern, 'i').test(modelName)) return override;
    } catch {
      // Invalid pattern: skip it rather than guess a match.
    }
  }
  return undefined;
}

function hasEnabled(overrides: Record<string, { enabled: boolean }>): boolean {
  return Object.values(overrides).some((entry) => entry.enabled);
}

type Snapshot = Pick<
  ToolCallPreferencesState,
  'globalStrategy' | 'providerOverrides' | 'modelOverrides'
>;

function parseSnapshot(value: unknown): Snapshot {
  if (
    !isRecord(value) ||
    typeof value.globalStrategy !== 'string' ||
    !STRATEGIES.has(value.globalStrategy) ||
    !isRecord(value.providerOverrides) ||
    !isRecord(value.modelOverrides)
  ) {
    throw new Error('Invalid tool preferences');
  }
  const providerOverrides = sanitizeProviderOverrides(value.providerOverrides);
  const modelOverrides = sanitizeModelOverrides(value.modelOverrides);
  if (
    Object.keys(providerOverrides).length !==
      Object.keys(value.providerOverrides).length ||
    Object.keys(modelOverrides).length !==
      Object.keys(value.modelOverrides).length
  ) {
    throw new Error('Invalid tool override');
  }
  for (const rule of Object.values(modelOverrides))
    new RegExp(rule.modelPattern, 'i');
  return {
    providerOverrides,
    modelOverrides,
    globalStrategy: value.globalStrategy as ToolCallStrategy,
  };
}

// One queue per window, plus a same-origin lock where supported. Reads on send
// join the queue so a write from another settings window is not silently lost.
let operations: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = () =>
    globalThis.navigator?.locks?.request(SNAPSHOT_KEY, task) ?? task();
  const result = operations.then(run, run);
  operations = result;
  return result;
}
let loadPromise: Promise<void> | null = null;

export const useToolCallPreferences = create<ToolCallPreferencesState>(
  (set, get) => {
    const ensureReady = (): Promise<void> => {
      if (get().status === 'ready') return Promise.resolve();
      if (loadPromise) return loadPromise;
      set({ status: 'loading' });
      loadPromise = (async () => {
        try {
          const [
            globalStrategy,
            snapshot,
            legacyProviderOverrides,
            legacyModelOverrides,
            showRaw,
            autoApprove,
          ] = await Promise.all([
            StorageUtil.getItemStrict(GLOBAL_STRATEGY_KEY, STORAGE_FILE),
            StorageUtil.getItemStrict(SNAPSHOT_KEY, STORAGE_FILE),
            StorageUtil.getItemStrict(PROVIDER_OVERRIDES_KEY, STORAGE_FILE),
            StorageUtil.getItemStrict(MODEL_OVERRIDES_KEY, STORAGE_FILE),
            StorageUtil.getItemStrict(SHOW_TOOL_CALLS_KEY, STORAGE_FILE),
            StorageUtil.getItemStrict(AUTO_APPROVE_KEY, STORAGE_FILE),
          ]);
          const legacyProviders = sanitizeProviderOverrides(
            legacyProviderOverrides,
          );
          const legacyModels = sanitizeModelOverrides(legacyModelOverrides);
          for (const rule of Object.values(legacyModels))
            new RegExp(rule.modelPattern, 'i');
          set({
            ...parseSnapshot(
              snapshot ?? {
                globalStrategy: globalStrategy ?? 'auto',
                providerOverrides: {},
                modelOverrides: {},
              },
            ),
            legacyProviderOverrides: legacyProviders,
            legacyModelOverrides: legacyModels,
            pendingLegacy:
              hasEnabled(legacyProviders) || hasEnabled(legacyModels),
            showRawToolCalls: showRaw === true,
            autoApproveToolCalls: autoApprove === true,
            initialized: true,
            status: 'ready',
          });
        } catch {
          console.warn('[ToolCallPreferences] read failed');
          loadPromise = null;
          set({ status: 'error', initialized: false });
        }
      })();
      return loadPromise;
    };

    const readFailure = () => {
      loadPromise = null;
      set({ status: 'error', initialized: false });
    };
    const refresh = () =>
      serialized(async () => {
        await ensureReady();
        if (get().status !== 'ready') return;
        const value = await StorageUtil.getItemStrict(
          SNAPSHOT_KEY,
          STORAGE_FILE,
        );
        if (value !== null) set(parseSnapshot(value));
      }).catch(readFailure);

    // Never publish an optimistic mode. Read, update and confirm one complete snapshot.
    const transaction = (update: (snapshot: Snapshot) => Snapshot | null) =>
      serialized(async () => {
        await ensureReady();
        if (get().status !== 'ready') return false;
        const stored = await StorageUtil.getItemStrict(
          SNAPSHOT_KEY,
          STORAGE_FILE,
        );
        const { globalStrategy, providerOverrides, modelOverrides } = get();
        const current =
          stored === null
            ? { globalStrategy, providerOverrides, modelOverrides }
            : parseSnapshot(stored);
        const next = update(current);
        if (!next) return false;
        try {
          parseSnapshot(next);
        } catch {
          return false;
        }
        if (!(await StorageUtil.setItem(SNAPSHOT_KEY, next, STORAGE_FILE)))
          return false;
        const confirmed = parseSnapshot(
          await StorageUtil.getItemStrict(SNAPSHOT_KEY, STORAGE_FILE),
        );
        set(confirmed);
        // Tauri may reorder map keys. Compare normalized entries by key, not map order.
        const expected = parseSnapshot(next);
        return (
          confirmed.globalStrategy === expected.globalStrategy &&
          (['providerOverrides', 'modelOverrides'] as const).every((field) => {
            const keys = Object.keys(expected[field]);
            return (
              keys.length === Object.keys(confirmed[field]).length &&
              keys.every(
                (key) =>
                  JSON.stringify(confirmed[field][key]) ===
                  JSON.stringify(expected[field][key]),
              )
            );
          })
        );
      }).catch(() => {
        readFailure();
        return false;
      });

    return {
      initialized: false,
      status: 'idle',
      globalStrategy: 'auto',
      providerOverrides: {},
      modelOverrides: {},
      legacyProviderOverrides: {},
      legacyModelOverrides: {},
      pendingLegacy: false,
      showRawToolCalls: false,
      autoApproveToolCalls: false,

      initialize: ensureReady,
      ensureReady: refresh,

      setGlobalStrategy: (globalStrategy) =>
        transaction((state) => ({ ...state, globalStrategy })),
      setProviderOverride: (name, override) =>
        transaction((state) => ({
          ...state,
          providerOverrides: { ...state.providerOverrides, [name]: override },
        })),
      removeProviderOverride: (name) =>
        transaction((state) => {
          const { [name]: removed, ...providerOverrides } =
            state.providerOverrides;
          return { ...state, providerOverrides };
        }),
      setModelOverride: (key, rule) =>
        transaction((state) =>
          rule.modelPattern
            ? {
                ...state,
                modelOverrides: { ...state.modelOverrides, [key]: rule },
              }
            : null,
        ),
      removeModelOverride: (key) =>
        transaction((state) => {
          const { [key]: removed, ...modelOverrides } = state.modelOverrides;
          return { ...state, modelOverrides };
        }),
      forgetProvider: (name) =>
        transaction((state) => {
          const { [name]: removed, ...providerOverrides } =
            state.providerOverrides;
          const modelOverrides = Object.fromEntries(
            Object.entries(state.modelOverrides).filter(
              ([, rule]) => rule.providerId !== name,
            ),
          );
          return { ...state, providerOverrides, modelOverrides };
        }),

      setShowRawToolCalls: (show) => {
        set({ showRawToolCalls: show });
        void StorageUtil.setItem<boolean>(
          SHOW_TOOL_CALLS_KEY,
          show,
          STORAGE_FILE,
        );
      },

      setAutoApproveToolCalls: (auto) => {
        set({ autoApproveToolCalls: auto });
        void StorageUtil.setItem<boolean>(AUTO_APPROVE_KEY, auto, STORAGE_FILE);
      },

      resolvePreference: (providerName, modelName) => {
        const state = get();
        // Explicit per-instance choices win, including an explicit `auto`.
        const model = findModelOverride(
          state.modelOverrides,
          providerName,
          modelName,
        );
        if (model) return { strategy: model.strategy, scope: 'model' };
        const provider = state.providerOverrides[providerName];
        if (provider?.enabled)
          return { strategy: provider.strategy, scope: 'provider' };
        // Legacy inferred-family entries are ambiguous across instances: fail
        // closed instead of copying a stored (possibly native) strategy.
        const family = inferProviderId(providerName);
        if (
          findModelOverride(state.legacyModelOverrides, family, modelName) ||
          state.legacyProviderOverrides[family]?.enabled
        ) {
          return { strategy: 'disabled', scope: 'legacy' };
        }
        if (state.globalStrategy !== 'auto')
          return { strategy: state.globalStrategy, scope: 'global' };
        return { strategy: 'auto', scope: 'auto' };
      },

      getEffectiveStrategy: (providerId, modelName) =>
        get().resolvePreference(providerId, modelName).strategy,

      shouldUseNativeToolCalls: (providerId, modelName) => {
        const { strategy } = get().resolvePreference(providerId, modelName);
        if (strategy === 'native') return true;
        if (strategy === 'auto')
          return (
            detectCapability(providerId, modelName).capability === 'native'
          );
        return false;
      },

      getCapabilityWithOverride: (providerId, modelName) => {
        const state = get();
        const detected = detectCapability(providerId, modelName);
        const resolution = state.resolvePreference(providerId, modelName);
        switch (resolution.scope) {
          case 'model':
            return {
              capability: strategyToCapability(
                resolution.strategy,
                detected.capability,
              ),
              strategy: resolution.strategy,
              isOverridden: true,
              source: 'user-model',
            };
          case 'provider':
            return {
              capability: strategyToCapability(
                resolution.strategy,
                detected.capability,
              ),
              strategy: resolution.strategy,
              isOverridden: true,
              source: 'user-provider',
            };
          case 'global':
            return {
              capability: strategyToCapability(
                resolution.strategy,
                detected.capability,
              ),
              strategy: resolution.strategy,
              isOverridden: true,
              source: 'user-global',
            };
          case 'legacy':
            return {
              capability: 'none',
              strategy: 'disabled',
              isOverridden: true,
              source: 'user-provider',
            };
          case 'auto':
            return {
              capability: detected.capability,
              strategy: capabilityToStrategy(detected.capability),
              isOverridden: false,
              source:
                detected.source === 'model'
                  ? 'config-model'
                  : 'config-provider',
            };
        }
      },
    };
  },
);

void useToolCallPreferences.getState().ensureReady();

function strategyToCapability(strategy: ToolCallStrategy, fallback: ToolCallCapability): ToolCallCapability {
  switch (strategy) {
    case 'native': return 'native';
    case 'prompt': return 'prompt';
    case 'disabled': return 'none';
    case 'auto':
    default: return fallback;
  }
}

function capabilityToStrategy(capability: ToolCallCapability): ToolCallStrategy {
  switch (capability) {
    case 'native': return 'native';
    case 'prompt': return 'prompt';
    case 'experimental': return 'native';
    case 'none': return 'disabled';
  }
}
