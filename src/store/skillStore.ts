import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import type { Skill, SkillFilterOptions, SkillStatus } from '@/lib/skills/types';

/**
 * Per-skill sync record, keyed by skill id in the persisted `syncMeta`.
 *
 * `updatedAt` is the version the sync layer compares (on the wire it travels
 * as `updated_at`); it moves only when the record really changed. `deletedAt`
 * is a tombstone: set only by an explicit local uninstall or an applied remote
 * deletion, never inferred from missing files. `updatedByDeviceId` names the
 * device behind the last recorded change; null/absent means local, and the sync
 * adapter stamps the local device id when it pushes.
 */
export interface SkillSyncMeta {
  updatedAt: number;
  deletedAt?: number | null;
  updatedByDeviceId?: string | null;
}

/**
 * Skill ids are arbitrary strings, so the meta map must not be read through
 * plain indexing: `map['__proto__']` on an object without that own key returns
 * the inherited prototype, which would read as a record out of thin air.
 */
export function readSkillSyncMeta(
  syncMeta: Record<string, SkillSyncMeta>,
  id: string,
): SkillSyncMeta | undefined {
  return Object.prototype.hasOwnProperty.call(syncMeta, id) ? syncMeta[id] : undefined;
}

/** Spread with a computed key: creates an own property even for ids like `__proto__`. */
function withSkillSyncMeta(
  syncMeta: Record<string, SkillSyncMeta>,
  id: string,
  meta: SkillSyncMeta,
): Record<string, SkillSyncMeta> {
  return { ...syncMeta, [id]: meta };
}

/** Strictly monotonic: two real changes inside one millisecond still move the version. */
function nextVersion(previous: number | undefined): number {
  return Math.max(Date.now(), (previous ?? 0) + 1);
}

/**
 * Skills Store 状态接口
 */
interface SkillState {
  // 数据
  skills: Skill[];
  /** 每个技能 id 的同步元数据（版本、tombstone、来源设备），随 store 持久化 */
  syncMeta: Record<string, SkillSyncMeta>;
  isLoading: boolean;
  error: string | null;
  lastUpdated: number | null;
  
  // 筛选
  filterOptions: SkillFilterOptions;
  
  // UI 状态
  selectedSkillId: string | null;
  drawerOpen: boolean;
  
  // Actions - 数据操作
  setSkills: (skills: Skill[]) => void;
  addSkill: (skill: Skill) => void;
  updateSkill: (id: string, updates: Partial<Skill>) => void;
  removeSkill: (id: string) => void;
  
  // Actions - 状态操作
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  
  // Actions - 筛选操作
  setFilterOptions: (options: Partial<SkillFilterOptions>) => void;
  resetFilters: () => void;
  
  // Actions - UI 操作
  selectSkill: (id: string | null) => void;
  openDrawer: (skillId: string) => void;
  closeDrawer: () => void;
  
  // Actions - 技能操作
  enableSkill: (id: string) => void;
  disableSkill: (id: string) => void;
  toggleSkill: (id: string) => void;
  /** 记录一次删除（tombstone）：本地卸载或应用远端删除时调用 */
  recordSkillDeletion: (id: string, deletedAt: number, updatedByDeviceId?: string | null) => void;
  /** 把一条存活的远端记录落到本地已安装的技能上（不改 installedAt） */
  applyRemoteSkillUpdate: (
    id: string,
    remote: { enabled: boolean; updatedAt: number; updatedByDeviceId?: string | null },
  ) => void;
  
  // Computed - 获取筛选后的技能列表
  getFilteredSkills: (display?: (skill: Skill) => { title: string; summary: string }) => Skill[];
  
  // 重置
  reset: () => void;
}

const initialFilterOptions: SkillFilterOptions = {
  search: '',
  source: 'all',
  status: 'all',
  enabledOnly: false,
  category: undefined,
};

function changeEnabled(state: SkillState, id: string, requested?: boolean): Partial<SkillState> {
  const skill = state.skills.find((s) => s.id === id);
  if (!skill || skill.source === 'builtin') return state;
  const enabled = requested ?? !skill.enabled;
  const meta = readSkillSyncMeta(state.syncMeta, id);
  if (enabled === skill.enabled && !(enabled && meta?.deletedAt != null)) return state;
  return {
    skills: state.skills.map((s) => (s.id === id ? { ...s, enabled } : s)),
    syncMeta: withSkillSyncMeta(state.syncMeta, id, {
      updatedAt: nextVersion(meta?.updatedAt ?? skill.installedAt),
      deletedAt: enabled ? null : (meta?.deletedAt ?? null),
      updatedByDeviceId: null,
    }),
  };
}

const initialState = {
  skills: [],
  syncMeta: {},
  isLoading: false,
  error: null,
  lastUpdated: null,
  filterOptions: initialFilterOptions,
  selectedSkillId: null,
  drawerOpen: false,
};

export const useSkillStore = create<SkillState>()(
  devtools(
    persist(
      (set, get) => ({
        ...initialState,

        // 数据操作
        setSkills: (skills: Skill[]) => {
          set((state) => ({
            // 保留的 tombstone 让“重新出现”的技能保持禁用，直到显式启用；
            // 内建技能归平台所有，同步状态永远不能把它关掉；
            // 不在这份列表里的技能不会获得 tombstone：磁盘上缺席不是删除。
            skills: skills.map((skill) => {
              if (skill.source === 'builtin') return skill;
              const meta = readSkillSyncMeta(state.syncMeta, skill.id);
              return (meta?.deletedAt ?? null) != null ? { ...skill, enabled: false } : skill;
            }),
            lastUpdated: Date.now(),
            error: null,
          }));
        },

        addSkill: (skill: Skill) => {
          set((state) => ({
            skills: [...state.skills, skill]
          }));
        },

        updateSkill: (id: string, updates: Partial<Skill>) => {
          set((state) => ({
            skills: state.skills.map(s => 
              s.id === id ? { ...s, ...updates } : s
            )
          }));
        },

        removeSkill: (id: string) => {
          set((state) => ({
            skills: state.skills.filter(s => s.id !== id),
            selectedSkillId: state.selectedSkillId === id ? null : state.selectedSkillId,
            drawerOpen: state.selectedSkillId === id ? false : state.drawerOpen,
          }));
        },

        // 状态操作
        setLoading: (isLoading: boolean) => {
          set({ isLoading });
        },

        setError: (error: string | null) => {
          set({ error, isLoading: false });
        },

        // 筛选操作
        setFilterOptions: (options: Partial<SkillFilterOptions>) => {
          set((state) => ({
            filterOptions: { ...state.filterOptions, ...options }
          }));
        },

        resetFilters: () => {
          set({ filterOptions: initialFilterOptions });
        },

        // UI 操作
        selectSkill: (id: string | null) => {
          set({ selectedSkillId: id });
        },

        openDrawer: (skillId: string) => {
          set({ 
            selectedSkillId: skillId, 
            drawerOpen: true 
          });
        },

        closeDrawer: () => {
          set({ drawerOpen: false });
        },

        // 技能操作
        enableSkill: (id) => set((state) => changeEnabled(state, id, true)),
        disableSkill: (id) => set((state) => changeEnabled(state, id, false)),
        toggleSkill: (id) => set((state) => changeEnabled(state, id)),

        recordSkillDeletion: (
          id: string,
          deletedAt: number,
          updatedByDeviceId: string | null = null,
        ) => {
          set((state) => {
            const skill = state.skills.find((s) => s.id === id);
            // 内建技能归平台所有：删除（无论本地还是远端）都不为它记录 tombstone。
            // 这台设备从未记录过的 id 也不能被“删除”：那会凭空造出一条记录。
            if (skill?.source === 'builtin') return state;
            const meta = readSkillSyncMeta(state.syncMeta, id);
            if (!skill && !meta) return state;
            // Local edits advance logical time. A pull must copy, not increment,
            // the winning version, even when the device ID broke a tie.
            const previous = meta?.updatedAt ?? skill?.installedAt ?? 0;
            if (updatedByDeviceId != null && deletedAt < previous) return state;
            const version = updatedByDeviceId == null ? Math.max(deletedAt, previous + 1) : deletedAt;
            return {
              skills: skill
                ? state.skills.map((s) => (s.id === id ? { ...s, enabled: false } : s))
                : state.skills,
              syncMeta: withSkillSyncMeta(state.syncMeta, id, {
                updatedAt: version,
                deletedAt: version,
                updatedByDeviceId,
              }),
            };
          });
        },

        applyRemoteSkillUpdate: (
          id: string,
          remote: { enabled: boolean; updatedAt: number; updatedByDeviceId?: string | null },
        ) => {
          set((state) => {
            const skill = state.skills.find((s) => s.id === id);
            // 远端记录只落在这台设备真正安装了的技能上，内建技能除外；
            // 对端的 enabled 原样应用，对端的 installedAt 不应用（安装时间是本地事实）。
            if (!skill || skill.source === 'builtin') return state;
            const meta = readSkillSyncMeta(state.syncMeta, id);
            if (remote.updatedAt < (meta?.updatedAt ?? skill.installedAt ?? 0)) return state;
            return {
              skills: state.skills.map((s) => (s.id === id ? { ...s, enabled: remote.enabled } : s)),
              syncMeta: withSkillSyncMeta(state.syncMeta, id, {
                updatedAt: remote.updatedAt,
                // 一条存活的远端记录取代保留的 tombstone。
                deletedAt: null,
                updatedByDeviceId: remote.updatedByDeviceId ?? null,
              }),
            };
          });
        },

        // 获取筛选后的技能列表
        getFilteredSkills: (display) => {
          const { skills, filterOptions } = get();
          let filtered = [...skills];

          // 搜索过滤
          if (filterOptions.search) {
            const searchLower = filterOptions.search.toLowerCase();
            filtered = filtered.filter(s => {
              const copy = display?.(s);
              return [s.id, s.name, s.description, copy?.title, copy?.summary, ...(s.tags ?? [])]
                .some(text => text?.toLowerCase().includes(searchLower));
            });
          }

          // 来源过滤
          if (filterOptions.source && filterOptions.source !== 'all') {
            filtered = filtered.filter(s => s.source === filterOptions.source);
          }

          // 状态过滤
          if (filterOptions.status && filterOptions.status !== 'all') {
            filtered = filtered.filter(s => s.status === filterOptions.status);
          }

          // 仅启用过滤
          if (filterOptions.enabledOnly) {
            filtered = filtered.filter(s => s.enabled);
          }

          // 分类过滤
          if (filterOptions.category) {
            filtered = filtered.filter(s => s.category === filterOptions.category);
          }

          return filtered;
        },

        // 重置
        reset: () => {
          set(initialState);
        },
      }),
      {
        name: 'skill-store',
        partialize: (state) => ({
          // 只持久化启用状态、安装时间、每个 id 的同步元数据和筛选选项
          skills: state.skills.map(s => ({ 
            id: s.id, 
            enabled: s.enabled,
            installedAt: s.installedAt,
            // Sync can run after rehydration but before the inventory is rebuilt.
            ...(s.source === 'builtin' ? { source: s.source } : {}),
          })),
          syncMeta: state.syncMeta,
          filterOptions: state.filterOptions,
        }),
      }
    ),
    { name: 'SkillStore' }
  )
);

/**
 * 获取特定技能
 */
export function getSkillById(id: string): Skill | undefined {
  return useSkillStore.getState().skills.find(s => s.id === id);
}

/**
 * 获取选中的技能
 */
export function getSelectedSkill(): Skill | undefined {
  const { skills, selectedSkillId } = useSkillStore.getState();
  return skills.find(s => s.id === selectedSkillId);
}

/**
 * 获取已启用的技能列表
 */
export function getEnabledSkills(): Skill[] {
  return useSkillStore.getState().skills.filter(s => s.enabled);
}

/**
 * 获取特定状态的技能数量
 */
export function getSkillCountByStatus(status: SkillStatus): number {
  return useSkillStore.getState().skills.filter(s => s.status === status).length;
}

