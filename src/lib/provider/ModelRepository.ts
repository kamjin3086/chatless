import { defaultCacheManager } from "@/lib/cache/CacheManager";
import { ModelEntity } from "./types";
import { specializedStorage } from "@/lib/storage";
import { resolveModelEnablement, type ModelEnablementRecord } from "./modelEnablement";

const MODEL_KEY_PREFIX = "models:"; // 每个 provider 独立缓存
const DEFAULT_TTL = 24 * 60 * 60 * 1000; // 24 小时

type Listener = (provider: string) => void;

function isSameModelList(a: ModelEntity[] | undefined, b: ModelEntity[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].name !== b[i].name) return false;
    if ((a[i] as any).label !== (b[i] as any).label) return false;
    // A newly reported context window must reach the in-memory list, otherwise
    // the output budget would keep treating the model as unknown.
    if ((a[i] as any).contextWindow !== (b[i] as any).contextWindow) return false;
  }
  return true;
}

export class ModelRepository {
  private listeners: Set<Listener> = new Set();

  private key(name: string) {
    return MODEL_KEY_PREFIX + name;
  }

  async get(provider: string): Promise<ModelEntity[] | undefined> {
    // 先读内存缓存
    const inMem = await defaultCacheManager.get<ModelEntity[]>(this.key(provider));
    if (inMem) return inMem; // 允许为空数组作为已知状态

    const rows = await this.load(provider);
    await defaultCacheManager.set(this.key(provider), rows);
    return rows;
  }

  /**
   * Rebuild a provider's rows from persisted storage: names, label overrides and
   * the effective enablement flag. `get()` caches what this returns; the enablement
   * writers call it again so a picker that is already open stops showing a stale tick.
   */
  private async load(provider: string): Promise<ModelEntity[]> {
    try {
      const names = await specializedStorage.models.getProviderModels(provider);
      if (!names || !names.length) return [];

      // 同步读取 label 覆盖，保证重启后仍能显示“名称”而非 id
      const labelMap = await specializedStorage.models.getModelLabels?.(provider);
      let arr: ModelEntity[] = names.map((n) => ({
        provider,
        name: n,
        aliases: [n],
        // @ts-ignore 保留 label 字段以便 UI 使用
        label: labelMap && labelMap[n] ? labelMap[n] : undefined,
      } as any));

      // 进一步用静态模型的label进行补充（仅在 label 缺失时）
      const staticList = await this.staticModelsFor(provider);
      const labelById = new Map(staticList.map((m) => [m.id, m.label]));
      arr = arr.map((m: any) => (m.label ? m : { ...m, label: labelById.get(m.name) || m.label }));

      // Enablement: no record means not enabled, the built-in seeds excepted
      // (see modelEnablement).
      const record = await this.getEnablement(provider);
      return resolveModelEnablement(arr, record, staticList.map((m) => m.id));
    } catch (error) {
      console.error(`Failed to get models for provider ${provider}:`, error);
      // 不抛出错误，但记录日志以便调试
      return [];
    }
  }

  /** Built-in static models: they fill a missing label, and they are the ids that read as enabled by default. */
  private async staticModelsFor(
    provider: string,
  ): Promise<Array<{ id: string; label: string }>> {
    try {
      const { getStaticModels } = await import('./staticModels');
      return getStaticModels(provider) || [];
    } catch {
      return [];
    }
  }

  /**
   * The enablement record as stored: a missing key has no decision in it, and this
   * does not add one. Callers that want the effective flag read `get()`.
   */
  async getEnablement(provider: string): Promise<ModelEnablementRecord> {
    return (await specializedStorage.models.getModelEnablement?.(provider)) || {};
  }

  /**
   * Record ticks for a provider and publish the refreshed list.
   *
   * Only the given ids are written; an id left out keeps whatever it recorded,
   * which is what keeps absence meaningful. A provider with no record at all is
   * still written as-is rather than filled with defaults.
   */
  async setEnablement(provider: string, entries: ModelEnablementRecord): Promise<void> {
    const record = { ...(await this.getEnablement(provider)), ...entries };
    await specializedStorage.models.setModelEnablement(provider, record);
    await this.refresh(provider);
  }

  /** When this provider's list was last pulled from its endpoint; null means never. */
  async getLastFetchAt(provider: string): Promise<number | null> {
    return (await specializedStorage.models.getModelsLastFetchAt?.(provider)) ?? null;
  }

  async setLastFetchAt(provider: string, at: number): Promise<void> {
    await specializedStorage.models.setModelsLastFetchAt(provider, at);
  }

  /**
   * Re-read the rows from storage and publish them the same way `save` does: cache
   * subscribers re-read the list, `subscribeAll` listeners - the metadata projection
   * behind the chooser - rebuild from it.
   */
  private async refresh(provider: string): Promise<void> {
    const rows = await this.load(provider);
    await defaultCacheManager.set(this.key(provider), rows, { ttl: DEFAULT_TTL });
    this.listeners.forEach((l) => l(provider));
  }

  async save(provider: string, models: ModelEntity[], ttl: number = DEFAULT_TTL) {
    // 去重并规范：同一 id 只保留一个，名称与 id 一一对应
    const uniqueById = new Map<string, any>();
    for (const m of models as any[]) {
      if (!uniqueById.has(m.name)) uniqueById.set(m.name, m);
    }
    const normalized: ModelEntity[] = Array.from(uniqueById.values());

    const inMem = await defaultCacheManager.get<ModelEntity[]>(this.key(provider));
    if (isSameModelList(inMem, normalized)) {
      return;
    }

    try {
      // 仅当 providerModels 变化时才写入
      const existingNames = await specializedStorage.models.getProviderModels(provider) || [];
      const nextNames = normalized.map((m:any)=>m.name);
      const equal = existingNames.length === nextNames.length && existingNames.every((n:string, i:number)=> n === nextNames[i]);
      if (!equal) {
        await specializedStorage.models.setProviderModels(provider, nextNames);
      }
      // 同步保存 label 覆盖（仅当 label 与 id 不同且值有变化）
      const labelMap = await specializedStorage.models.getModelLabels?.(provider) || {};
      for (const m of normalized) {
        const label = (m).label;
        if (label && label !== m.name && labelMap[m.name] !== label) {
          try { await specializedStorage.models.setModelLabel(provider, m.name, label); } catch {}
        }
      }
    } catch (error) {
      console.error(`Failed to save models for provider ${provider}:`, error);
      // 不抛出错误，但记录日志以便调试
    }

    // The cached rows are what a picker reads, so they carry the enablement on
    // record rather than whatever the caller happened to hand in.
    const record = await this.getEnablement(provider);
    const seedIds = (await this.staticModelsFor(provider)).map((m) => m.id);
    await defaultCacheManager.set(
      this.key(provider),
      resolveModelEnablement(normalized, record, seedIds),
      { ttl },
    );

    // notify
    this.listeners.forEach(l=>l(provider));
  }

  /** 清空指定 provider 模型（保留键值结构） */
  async clear(provider: string) {
    await defaultCacheManager.set(this.key(provider), []);
    try { 
      await specializedStorage.models.setProviderModels(provider, []);
    } catch (error) {
      console.error(`Failed to clear models for provider ${provider}:`, error);
      // 不抛出错误，但记录日志以便调试
    }
    this.listeners.forEach(l=>l(provider));
  }

  subscribe(provider: string, cb: (models: ModelEntity[] | undefined) => void): () => void {
    return defaultCacheManager.subscribe(this.key(provider), () => {
      this.get(provider).then(cb).catch(console.error);
    });
  }

  subscribeAll(cb: Listener) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export const modelRepository = new ModelRepository();
