/**
 * Skills 元数据同步适配器
 * 
 * 只同步技能的元数据（启用状态、安装时间等），
 * 不同步完整的技能文件内容。
 */

import { BaseSyncAdapter, type SyncDoc } from '../core/SyncAdapter';
import type { SyncDataType, SyncMetadataEntry, SyncItem } from '../core/types';
import { readSkillSyncMeta, useSkillStore, type SkillSyncMeta } from '@/store/skillStore';

/**
 * Skill 同步文档格式
 * 
 * 只包含需要跨设备同步的元数据
 */
export interface SkillSyncDoc extends SyncDoc {
  id: string;
  /** 是否启用 */
  enabled: boolean;
  /** 安装时间 */
  installedAt?: number;
  /** 更新时间 */
  updated_at: number;
  /** 软删除时间 */
  deleted_at?: number | null;
  /** 更新设备 ID */
  updated_by_device_id?: string | null;
}

/**
 * Skill 本地数据格式（扩展 SyncItem）
 */
export interface SkillSyncItem extends SyncItem {
  id: string;
  enabled: boolean;
  installedAt?: number;
  updated_at: number;
  deleted_at?: number | null;
  updated_by_device_id?: string | null;
}

/**
 * Skills 元数据同步适配器实现
 * 
 * 注意：此适配器只同步技能的配置元数据，
 * 而非技能本身的文件和内容。
 */
export class SkillAdapter extends BaseSyncAdapter<SkillSyncItem, SkillSyncDoc> {
  readonly dataType: SyncDataType = 'skills';
  readonly remotePath = 'skills/data';
  readonly displayName = '技能配置';

  /** 本机设备 id：记录自身没有来源设备时，用它作为新改动的来源。 */
  private readonly localDeviceId?: string;

  constructor(localDeviceId?: string) {
    super();
    this.localDeviceId = localDeviceId;
  }

  /**
   * 获取所有本地 Skill 元数据
   *
   * 一次快照、一趟枚举：先是库存里的技能，再是已不在库存里的 tombstone，
   * 每个 id 只出现一次。删除因此能在记录缺席时照样推送出去。
   */
  async getLocalItems(): Promise<SkillSyncItem[]> {
    const { skills, syncMeta } = useSkillStore.getState();
    const items: SkillSyncItem[] = [];
    const liveIds = new Set<string>();

    for (const skill of skills) {
      // A shadowed user tombstone must not reappear in the second pass.
      liveIds.add(skill.id);
      if (skill.source === 'builtin') continue;
      items.push(this.toLocalSyncItem(
        skill.id,
        skill.enabled,
        skill.installedAt,
        readSkillSyncMeta(syncMeta, skill.id),
      ));
    }

    for (const [id, meta] of Object.entries(syncMeta)) {
      if ((meta?.deletedAt ?? null) != null && !liveIds.has(id)) {
        items.push(this.toLocalSyncItem(id, false, undefined, meta));
      }
    }

    return items;
  }

  /**
   * 根据 ID 获取本地 Skill 元数据
   *
   * 与 getLocalItems 的库存视图一致：缺席的 tombstone 也是这台设备
   * 知道的一条记录，必须能报告出来。
   */
  async getLocalItem(id: string): Promise<SkillSyncItem | null> {
    const { skills, syncMeta } = useSkillStore.getState();
    const meta = readSkillSyncMeta(syncMeta, id);
    const skill = skills.find((s) => s.id === id);

    if (skill?.source === 'builtin') return null;
    if (skill) {
      return this.toLocalSyncItem(skill.id, skill.enabled, skill.installedAt, meta);
    }
    if ((meta?.deletedAt ?? null) != null) {
      return this.toLocalSyncItem(id, false, undefined, meta);
    }
    return null;
  }

  /**
   * 检查本地是否存在该 Skill
   *
   * “存在”指库存里真正装着它：tombstone（已删除）不算，
   * 远端记录因此不会落到缺席的技能上。
   */
  async localItemExists(id: string): Promise<boolean> {
    const store = useSkillStore.getState();
    return store.skills.some(s => s.id === id && s.source !== 'builtin');
  }

  /**
   * 创建本地 Skill 元数据
   * 
   * 注意：远端记录从不安装文件，只更新这台设备已经安装了的技能；
   * 缺席的记录保持缺席。
   */
  async createLocalItem(item: SkillSyncItem, deviceId: string): Promise<void> {
    this.applyRemoteRecord(item, deviceId);
  }

  /**
   * 更新本地 Skill 元数据
   */
  async updateLocalItem(id: string, item: SkillSyncItem, deviceId: string): Promise<void> {
    this.applyRemoteRecord(item, deviceId);
  }

  /**
   * 删除本地 Skill 元数据
   * 
   * 注意：这里不实际删除技能文件，只是把它标记为禁用状态，
   * 并把删除时间记成这条记录的版本。
   */
  async deleteLocalItem(id: string, deletedAt: number, deviceId: string): Promise<void> {
    // 远端删除只禁用：不卸载、不安装文件。删除时间戳就是它的版本，
    // 执行删除的设备保留为它的来源。
    useSkillStore.getState().recordSkillDeletion(id, deletedAt, deviceId);
  }

  /**
   * 把一条远端记录落到本地：存活的记录更新启用状态并记下远端的版本与
   * 来源；带删除时间的记录走 tombstone。对端的 installedAt 永远不写入
   * 本地——安装时间是本地事实。
   */
  private applyRemoteRecord(item: SkillSyncItem, deviceId: string): void {
    const store = useSkillStore.getState();
    const origin = item.updated_by_device_id ?? deviceId;

    if (item.deleted_at != null) {
      store.recordSkillDeletion(item.id, item.deleted_at, origin);
      return;
    }
    store.applyRemoteSkillUpdate(item.id, {
      enabled: item.enabled,
      updatedAt: item.updated_at,
      updatedByDeviceId: origin,
    });
  }

  /**
   * 一条记录（库存里的或 tombstone）的同步视图。
   *
   * 版本来自持久化的同步元数据，没有元数据的旧记录退回安装时间；
   * 这里绝不读时钟——枚举不是一次编辑。
   */
  private toLocalSyncItem(
    id: string,
    enabled: boolean,
    installedAt: number | undefined,
    meta: SkillSyncMeta | undefined,
  ): SkillSyncItem {
    const deletedAt = meta?.deletedAt ?? null;
    return {
      id,
      // 保留的 tombstone 一律呈现为禁用，哪怕库存里还写着启用。
      enabled: deletedAt != null ? false : enabled,
      installedAt,
      updated_at: meta?.updatedAt ?? installedAt ?? 0,
      deleted_at: deletedAt,
      updated_by_device_id: meta?.updatedByDeviceId ?? this.localDeviceId ?? null,
    };
  }

  /**
   * 将本地格式转换为同步文档格式
   */
  toSyncDoc(item: SkillSyncItem): SkillSyncDoc {
    return {
      id: item.id,
      enabled: item.enabled,
      installedAt: item.installedAt,
      updated_at: item.updated_at,
      deleted_at: item.deleted_at ?? null,
      updated_by_device_id: item.updated_by_device_id ?? null,
    };
  }

  /**
   * 将同步文档格式转换为本地格式
   */
  fromSyncDoc(doc: SkillSyncDoc): SkillSyncItem {
    return {
      id: doc.id,
      enabled: doc.enabled,
      installedAt: doc.installedAt,
      updated_at: doc.updated_at,
      deleted_at: doc.deleted_at ?? null,
      updated_by_device_id: doc.updated_by_device_id ?? null,
    };
  }

  /**
   * 提取元数据
   */
  extractMetadata(item: SkillSyncItem, deviceId: string): SyncMetadataEntry {
    return {
      updated_at: item.updated_at,
      deleted_at: item.deleted_at ?? null,
      device_id: item.updated_by_device_id ?? deviceId,
    };
  }

  /**
   * 同步完成后不需要额外操作
   * Store 的持久化由 Zustand persist 中间件处理
   */
  async onSyncComplete(): Promise<void> {
    // Skills store 使用 persist 中间件自动保存
  }
}

/**
 * 创建 Skill 适配器实例
 *
 * `deviceId` 是本机设备 id，用作没有自身来源的记录的新改动来源；
 * 缺省时来源保持 null。
 */
export function createSkillAdapter(deviceId?: string): SkillAdapter {
  return new SkillAdapter(deviceId);
}