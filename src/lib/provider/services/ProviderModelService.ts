import { modelRepository } from "../ModelRepository";
import { providerRepository } from "../ProviderRepository";
import { ProviderStatus, type ModelEntity } from "../types";
import { defaultCacheManager } from "@/lib/cache/CacheManager";
import { EVENTS } from "../events/keys";
import { getStaticModels } from "../staticModels";
import { ProviderRegistry } from "@/lib/llm";
import { specializedStorage } from "@/lib/storage";
import { MODEL_FETCH_RULES, type ModelFetchRule } from "@/config/modelFetchRules";
import { tauriFetch } from "@/lib/request";
import { readContextWindow } from '@/lib/llm/modelWindow';
import { planModelListMerge } from "@/lib/provider/modelEnablement";
import { clearModelCapabilityOverrides } from "@/lib/provider/modelCapabilityOverrides";
import {
  shouldSkipModelFetch,
  type FetchModelsOptions,
} from "@/lib/provider/modelFetchPolicy";

const DEFAULT_TTL = 24 * 60 * 60 * 1000;

// ---- 辅助：解析模型名用于排序（尽量鲁棒，解析失败则返回默认值） ----
function parseModelNameForSort(name: string, label?: string): {
  brand: string;         // 品牌/系列（gemini/gpt/qwen/...）
  versionScore: number;  // 版本号分数（如 2.5 > 1.5）
  variantRank: number;   // 变体权重（pro > flash > turbo > nano 等）
  sizeScore: number;     // 规模分数（b/m/k）
  revisionScore: number; // 修订号分数（如 010 > 002）
  isLatest: boolean;     // 是否 latest
  lower: string;         // 全名小写
} {
  try {
    const lower = String(name || '').toLowerCase();
    const text = `${(label || '').toLowerCase()} ${lower}`.trim();
    // 品牌/系列
    const known = ['gemini','gpt','deepseek','qwen','grok','claude','llama','mistral','glm','gemma','kimi','moonshot','yi','openai','google'];
    const brand = known.find(k => text.includes(k)) || (text.split(/[^a-z0-9]+/)[0] || '');

    // 版本号（取第一个 x.y 或 x）
    let versionScore = 0;
    const ver = text.match(/\b(\d+(?:\.\d+)?)(?:\s*|\b)/);
    if (ver) {
      const v = parseFloat(ver[1]);
      if (isFinite(v)) versionScore = Math.round(v * 1000); // 2.5 → 2500
    }

    // 变体权重：pro > flash > turbo > mini > nano > instruct > preview
    const order: Record<string, number> = {
      pro: 100,
      flash: 90,
      turbo: 80,
      ultra: 75,
      mini: 60,
      nano: 50,
      instruct: 40,
      preview: 10,
    };
    let variantRank = 0;
    for (const [k, w] of Object.entries(order)) { if (text.includes(k)) variantRank = Math.max(variantRank, w); }

    // 规模（b/m/k）
    const target = text;
    const match = target.match(/(\d+(?:\.\d+)?)([bmk])\b/); // 仅识别 b/m/k
    let sizeScore = 0;
    if (match) {
      const num = parseFloat(match[1]);
      const unit = match[2];
      const mul = unit === 'b' ? 1_000_000_000 : unit === 'm' ? 1_000_000 : 1_000; // b>m>k
      sizeScore = isFinite(num) ? num * mul : 0;
    }

    // latest 与修订号
    const isLatest = /\blatest\b/.test(target);
    let revisionScore = 0;
    const rev = target.match(/(?:^|[^a-z])([0-9]{2,4})(?:[^a-z]|$)/);
    if (rev) {
      const r = parseInt(rev[1]);
      if (isFinite(r)) revisionScore = r;
    }

    return { brand, versionScore, variantRank, sizeScore, revisionScore, isLatest, lower };
  } catch {
    return { brand: '', versionScore: 0, variantRank: 0, sizeScore: 0, revisionScore: 0, isLatest: false, lower: String(name || '').toLowerCase() };
  }
}

/** 一次拉取里端点报出来的那一行：`/models` 能给出的字段都在这里。 */
interface OfferedModel {
  name: string;
  label?: string;
  aliases?: string[];
  contextWindow?: number;
}

/**
 * What one fetch decided, in the words the caller needs to tell the user:
 * `applied` merged the answer, `empty` means the endpoint answered with no models
 * at all, `failed` means it did not answer, and `needs-confirmation` means the
 * additions are in but the removal set is big enough to be asked about - nothing
 * is retired until the caller says so. The set waiting for that answer is held by
 * the service as plain state (`getPendingRemovals`, `applyPendingRemovals`), which
 * a panel can render and apply from separate calls; `confirmRemovals` is the same
 * apply for a caller that still holds this result, bound to the set this answer
 * raised - a result a newer fetch has superseded retires nothing.
 */
export type ModelFetchResult =
  | { status: 'applied'; added: string[]; removed: string[] }
  | { status: 'empty' }
  | { status: 'failed' }
  | { status: 'throttled' }
  | {
      status: 'needs-confirmation';
      added: string[];
      removed: string[];
      confirmRemovals: () => Promise<void>;
    };

/**
 * 把一份模型列表排成用户习惯的顺序：
 * 1) 同系列按规模分数降序，再按是否 latest（latest 次于更大规模），再按完整小写名升序
 * 2) 不同系列按系列名升序
 */
function sortModelRows<T extends { name: string; label?: string }>(rows: T[]): T[] {
  try {
    const keyCache = new Map<string, ReturnType<typeof parseModelNameForSort>>();
    const getKey = (n: string, lbl?: string) => {
      const key = lbl ? `${n}|${lbl}` : n;
      if (!keyCache.has(key)) keyCache.set(key, parseModelNameForSort(n, lbl));
      return keyCache.get(key)!;
    };
    return rows.sort((a, b) => {
      const ka = getKey(a.name, a.label);
      const kb = getKey(b.name, b.label);
      if (ka.brand !== kb.brand) return ka.brand.localeCompare(kb.brand);
      if (ka.versionScore !== kb.versionScore) return kb.versionScore - ka.versionScore; // 新版本靠前
      if (ka.variantRank !== kb.variantRank) return kb.variantRank - ka.variantRank; // pro/flash 等权重
      if (ka.isLatest !== kb.isLatest) return Number(kb.isLatest) - Number(ka.isLatest); // latest 靠前
      if (ka.sizeScore !== kb.sizeScore) return kb.sizeScore - ka.sizeScore; // 大模型靠前
      if (ka.revisionScore !== kb.revisionScore) return kb.revisionScore - ka.revisionScore; // 010 > 002
      return ka.lower.localeCompare(kb.lower);
    });
  } catch {
    // 排序异常则保持原始顺序，避免影响功能
    return rows;
  }
}

/** True when two id lists hold exactly the same ids, whichever order they list them in. */
function sameModelIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const held = new Set(b);
  return a.every((id) => held.has(id));
}

/**
 * 负责按需拉取模型列表，带 TTL 与错误降级。
 */
export class ProviderModelService {
  private inflight = new Map<string, Promise<ModelFetchResult>>();
  private lastFetchAt = new Map<string, number>();
  /**
   * The removal set a confirmation-worthy fetch left waiting, per provider.
   *
   * Kept as data rather than as a closure the caller has to carry, so a panel can
   * read the ids and the count now and apply them from another action later. A
   * provider holds one set: the answer that is waiting, in full - a fetch that
   * lands while a confirmation is pending replaces it instead of stacking on it,
   * so an answer nobody answered cannot be applied by accident afterwards.
   */
  private pendingRemovals = new Map<string, string[]>();

  /**
   * 拉取并合并该 provider 的模型列表，返回这次拉取到底定了什么（见 ModelFetchResult）。
   * 语义约定：
   * - 端点答了（fetchModels 返回数组）就按它合并：新 id 以未勾选状态进来，端点不再提供的
   *   id 连同它的 label / 策略覆盖 / 参数 / 能力覆盖一起清掉（模型级 API Key 保留），
   *   静态种子不会被这条路删掉；空数组是“端点没答上话”，什么都删不掉；
   * - fetchModels 返回 null：视为失败/暂不支持，现有列表一格不少，只并入静态模型补空白；
   * - 一次下线太多（超过列表的一半，或超过 20 个）时先等确认，`confirmRemovals()` 才动手；
   * - 排序与去重由本服务统一完成，策略无需关心；保存后通过事件总线通知订阅者（provider 模型变化）。
   * 兼容旧调用：第二个参数可以是 TTL 毫秒数，或 { ttl, force, minIntervalMs }。
   */
  async fetchIfNeeded(name: string, ttlOrOptions: number | FetchModelsOptions = DEFAULT_TTL): Promise<ModelFetchResult> {
    const options: FetchModelsOptions = typeof ttlOrOptions === 'number'
      ? { ttl: ttlOrOptions }
      : (ttlOrOptions || {});
    const ttl = options.ttl ?? DEFAULT_TTL;
    if (shouldSkipModelFetch(this.lastFetchAt.get(name), Date.now(), options)) {
      return { status: 'throttled' };
    }
    if (this.inflight.has(name)) return this.inflight.get(name)!;
    const p = this._fetchImpl(name, ttl).finally(() => {
      this.lastFetchAt.set(name, Date.now());
      this.inflight.delete(name);
    });
    this.inflight.set(name, p);
    return p;
  }

  private async _fetchImpl(name: string, ttl: number): Promise<ModelFetchResult> {
    // 0) 若存在“用户覆盖/调试规则”或“内置规则（纳入版本控制）”，优先按规则拉取
    try {
      const userRule = await specializedStorage.models.getProviderFetchDebugRule(name);
      // 允许以显示名称或唯一ID作为键；按精确与不区分大小写回退匹配
      const providers = await providerRepository.getAll();
      const target = providers.find((p) => p.name === name);
      const candidateKeys: string[] = [];
      if (name) candidateKeys.push(name);
      // 若存在 provider 唯一ID（假设字段为 id），加入候选
      const targetId = (target as any)?.id;
      if (targetId) candidateKeys.push(String(targetId));
      // 大小写不敏感回退键
      const insensitiveKeys = candidateKeys.map(k => k.toLowerCase());

      let builtInRule: ModelFetchRule | undefined = undefined;
      for (const key of candidateKeys) {
        if (MODEL_FETCH_RULES[key] !== undefined) { builtInRule = MODEL_FETCH_RULES[key]; break; }
      }
      if (!builtInRule) {
        // 回退到不区分大小写匹配
        const mapLower = new Map<string, ModelFetchRule>();
        for (const [k, v] of Object.entries(MODEL_FETCH_RULES)) {
          mapLower.set(k.toLowerCase(), v);
        }
        for (const low of insensitiveKeys) {
          if (mapLower.has(low)) { builtInRule = mapLower.get(low); break; }
        }
      }

      const rule = builtInRule || userRule;
      if (rule) {
        const base0 = (target?.url?.trim() || '').replace(/\/$/, '');
        const base = rule.useV1 && !/\/v1\b/.test(base0) ? `${base0}/v1` : base0;
        const url = base + (rule.endpointSuffix || '/models');
        const headers: Record<string, string> = {};
        try { const { KeyManager } = await import('@/lib/llm/KeyManager'); const k = await KeyManager.getProviderKey(name); if (k) headers['Authorization'] = `Bearer ${k}`; } catch {}
        let onlineList: any[] = [];
        let ruleSuccess = false;
        try {
          const res: any = await tauriFetch(url, { method: 'GET', headers, fallbackToBrowserOnError: true, verboseDebug: true, debugTag: 'ModelList' });
          const pickByPath = (obj: any, path?: string) => {
            if (!path) return undefined;
            return path.split('.').reduce((acc: any, key: string) => (acc && acc[key] !== undefined ? acc[key] : undefined), obj);
          };
          const arr: any[] = Array.isArray(pickByPath(res, rule.modelsArrayPath || 'data')) ? pickByPath(res, rule.modelsArrayPath || 'data') : (Array.isArray(res) ? res : []);
          const toTitleFromId = (s: string) => {
            if (!s) return s as any;
            let spaced = s.replace(/([a-z])([A-Z])/g, '$1 $2');
            spaced = spaced.replace(/[_\-:.\/]+/g, ' ');
            spaced = spaced.replace(/\s+/g, ' ').trim();
            return spaced.split(' ').map(w => w ? (w[0].toUpperCase() + w.slice(1)) : w).join(' ');
          };
          onlineList = arr.map((it) => {
            const id = (pickByPath(it, rule.idPath || 'id') ?? it?.id ?? it?.model ?? it?.name);
            let label = (pickByPath(it, rule.labelPath || '') ?? it?.label ?? it?.name);
            if ((label === undefined || label === null || String(label).trim() === '') && rule.autoLabelFromId) {
              label = toTitleFromId(String(id));
            }
            if (label === undefined || label === null || String(label).trim() === '') {
              label = String(id);
            }
            // 规则拉取同样要把服务端上报的上下文窗口带上，否则后面无法记录。
            const contextWindow = readContextWindow(it);
            return {
              name: String(id),
              label: String(label),
              aliases: [String(id)],
              ...(contextWindow ? { contextWindow } : null),
            };
          }).filter((m) => m.name);
          ruleSuccess = true;
          // 将结果写入调试结果文件
          try { await specializedStorage.models.setProviderFetchDebugResult(name, onlineList.map(m=>({ name: m.name, label: m.label })) ); } catch {}
        } catch (e) {
          // 规则拉取失败则继续走常规逻辑
          console.warn('[ProviderModelService] 调试规则拉取失败，回退常规逻辑', e);
          try {
            const cached = await specializedStorage.models.getProviderFetchDebugResult(name);
            // 只有非空的缓存结果才能当权威列表：空缓存意味着上次也没拉到东西，
            // 用它覆盖会把用户手动添加的模型当成已删除。
            if (cached && Array.isArray(cached) && cached.length) {
              onlineList = cached.map((m:any)=>({ name: m.name, label: m.label, aliases: [m.name] }));
              ruleSuccess = true;
            }
          } catch {}
        }
        if (ruleSuccess) {
          // 规则存在即认为其为权威来源；空数组按“端点答了但没模型”处理，不是“全部下线”。
          return await this.applyAnswer(name, onlineList, ttl);
        }
      }
    } catch {}

    // 1) 在线拉取（若策略支持），优先使用网络结果
    //    目前 OllamaProvider 实现了 fetchModels，会访问 /api/tags。
    let online: OfferedModel[] | null = null;
    try {
      const providers = await providerRepository.getAll();
      const target = providers.find((p) => p.name === name);
      const effectiveUrl = target?.url?.trim() || (name === 'Ollama' ? 'http://localhost:11434' : '');
      // 自定义 provider（例如 homelab）在注册表里只有"某个时刻同步过"的实例：
      // 启动顺序稍有差别就会 miss，于是退回"只有名字"的兜底分支，服务端上报的
      // context 也会一起丢掉。这里按 provider 自己的 strategy 现场建一个实例，
      // 不依赖注册表的同步时机，也不会改写共享实例的 baseUrl。
      let strategy: any = ProviderRegistry.get(name);
      if (!strategy) {
        const strategyId = String((target as any)?.strategy || 'openai-compatible');
        const { createProviderInstance } = await import('@/lib/llm/strategy-factory');
        strategy = createProviderInstance(
          {
            id: name.toLowerCase(),
            name,
            strategy: strategyId,
            requiresKey: !!target?.requiresKey,
            defaultUrl: effectiveUrl,
          } as any,
          effectiveUrl,
          target?.apiKey ?? undefined,
        );
      } else if (strategy.baseUrl !== effectiveUrl) {
        // 确保使用最新的 URL（例如 Ollama 可能由设置页更新）
        strategy.baseUrl = effectiveUrl;
      }
      if (strategy && typeof strategy.fetchModels === 'function') {
        online = await strategy.fetchModels();
      }
    } catch (e) {
      // 忽略在线拉取失败，降级到本地静态与已存在的合并
      console.warn(`[ProviderModelService] 在线拉取 ${name} 模型失败，使用降级策略`, e);
    }

    // 2) 端点答了就把它当权威列表（即使是空数组）：只有真的没答上才回退到
    //    “现有缓存 ∪ 静态模型”，因为拉取失败不能删掉用户列表里的任何一格。
    if (Array.isArray(online)) {
      return await this.applyAnswer(name, online, ttl);
    }

    const staticList = getStaticModels(name) || [];
    const existing = (await modelRepository.get(name)) || [];
    const byName = new Map<string, ModelEntity>();
    for (const m of existing as any[]) {
      // 缓存文件里存的是模型名字符串数组；早期版本直接读 m.name 会得到 undefined，
      // 既丢模型也丢窗口信息。
      const entry = typeof m === 'string'
        ? { provider: name, name: m, label: m, aliases: [m] }
        : m;
      if (entry?.name) byName.set(entry.name, entry);
    }
    for (const s of staticList) {
      if (!byName.has(s.id)) byName.set(s.id, { provider: name, name: s.id, label: s.label, aliases: [s.id] });
    }

    await this.commitModelList(name, sortModelRows(Array.from(byName.values())), ttl);
    return { status: 'failed' };
  }

  /**
   * Merge one authoritative answer into the stored list: what the endpoint offers
   * arrives - unticked, per `modelEnablement` - what it stopped offering goes, and
   * the ticks the user made ride along on the rows that stay.
   */
  private async applyAnswer(
    name: string,
    offered: OfferedModel[],
    ttl: number,
  ): Promise<ModelFetchResult> {
    const staticSeedIds = (getStaticModels(name) || []).map((m) => m.id);
    const existing = ((await modelRepository.get(name)) || []) as ModelEntity[];
    const plan = planModelListMerge({
      current: existing.map((m) => m.name),
      offered: offered.map((m) => m.name),
      staticSeedIds,
    });
    if (plan.empty) {
      // 空答案是端点没答上话，不是端点把模型全撤了：列表原样留着，
      // 上一次成功拉取的时间也不算更新。
      return { status: 'empty' };
    }

    const offeredById = new Map(offered.map((m) => [m.name, m]));
    // 一次下线太多的时候先问一声：没得到确认之前，这些行还留在列表里。
    const droppedNow = plan.needsConfirm ? new Set<string>() : new Set(plan.removed);
    const kept: ModelEntity[] = [];
    for (const row of existing) {
      if (droppedNow.has(row.name)) continue;
      const fresh = offeredById.get(row.name);
      const contextWindow = Number(fresh?.contextWindow);
      kept.push(
        fresh
          ? {
              ...row,
              label: fresh.label ?? row.label,
              ...(Number.isFinite(contextWindow) && contextWindow > 0
                ? { contextWindow: Math.floor(contextWindow) }
                : null),
            }
          : row,
      );
    }
    const added: ModelEntity[] = plan.added.map((id) => {
      const fresh = offeredById.get(id);
      const contextWindow = Number(fresh?.contextWindow);
      return {
        provider: name,
        name: id,
        label: fresh?.label,
        aliases: fresh?.aliases?.length ? fresh.aliases : [id],
        ...(Number.isFinite(contextWindow) && contextWindow > 0
          ? { contextWindow: Math.floor(contextWindow) }
          : null),
        // A new id arrives unticked. A built-in seed is the one id the read rule
        // enables by itself, so its row keeps no opinion instead of a written tick.
        enabled: staticSeedIds.includes(id) ? undefined : false,
      };
    });

    await this.commitModelList(name, sortModelRows([...kept, ...added]), ttl);
    await modelRepository.setLastFetchAt(name, Date.now());

    if (plan.needsConfirm) {
      // The answer is the whole pending set, replacing whatever was waiting.
      this.pendingRemovals.set(name, [...plan.removed]);
      return {
        status: 'needs-confirmation',
        added: plan.added,
        removed: plan.removed,
        confirmRemovals: async () => {
          // Bound to this answer's own set: a confirmation raised by an answer a
          // newer fetch has superseded retires nothing, instead of consuming the
          // set the newer answer left waiting.
          await this.applyPendingRemovals(name, plan.removed);
        },
      };
    }
    // A set small enough to apply at once is still the latest answer, so it stands
    // in place of anything left waiting rather than adding to it.
    this.pendingRemovals.delete(name);
    await this.retireModels(name, plan.removed);
    return { status: 'applied', added: plan.added, removed: plan.removed };
  }

  /**
   * The ids a confirmation is still waiting for, empty when nothing is pending.
   *
   * A copy: reading the set to render it must not let the caller edit it.
   */
  getPendingRemovals(name: string): string[] {
    return [...(this.pendingRemovals.get(name) ?? [])];
  }

  /**
   * Retire the pending ids with the side records a retirement cleans up, and stop
   * holding them - so a second call has nothing left to do.
   *
   * Returns the ids it really retired, empty when nothing was waiting or when the
   * waiting set was refused: that is the set a confirmation's notice counts.
   *
   * `expectedIds` is the set the confirmation was raised with. When it is given,
   * the waiting set is compared against it - synchronously, before anything is
   * consumed - and a set that differs, because a newer fetch replaced it, is
   * refused: nothing is retired and the newer set stays waiting. Without it, the
   * trusted callers that read the set from the service in the same breath
   * consume whatever is waiting.
   */
  async applyPendingRemovals(
    name: string,
    expectedIds?: readonly string[],
  ): Promise<string[]> {
    const ids = this.getPendingRemovals(name);
    if (!ids.length) return [];
    if (expectedIds && !sameModelIdSet(ids, expectedIds)) return [];
    // Dropped before anything is awaited: a double click, or two callers answering
    // the same confirmation, cannot retire the same ids twice or apply a set that a
    // newer answer has already replaced.
    this.pendingRemovals.delete(name);
    await this.retireModels(name, ids);
    return ids;
  }

  /**
   * Take retired ids out of the list and out of every record keyed by model id.
   *
   * A retired id is dropped from the enablement record rather than turned off -
   * `setModelEnablement` writes the record whole, so retiring is deleting the key.
   * The per-model API key stays on purpose: a stored secret cannot misbehave, and
   * losing one only costs the user a retype.
   *
   * Once the list is really saved, the selections that were using a retired id
   * resolve too (#273): a retirement clears the current conversation's model and
   * the global default the same way unchecking does, so the app never keeps
   * sending with a model the endpoint stopped offering.
   */
  private async retireModels(
    provider: string,
    ids: readonly string[],
  ): Promise<void> {
    if (!ids.length) return;

    const record = await modelRepository.getEnablement(provider);
    let pruned = record;
    for (const id of ids) {
      if (!Object.prototype.hasOwnProperty.call(pruned, id)) continue;
      if (pruned === record) pruned = { ...record };
      delete pruned[id];
    }
    if (pruned !== record) {
      await specializedStorage.models.setModelEnablement(provider, pruned);
    }
    for (const id of ids) {
      await this.dropModelRecords(provider, id);
    }

    const list = ((await modelRepository.get(provider)) || []) as ModelEntity[];
    const retired = new Set(ids);
    // `get()` hands back the cached array itself, so the rows are filtered into a
    // new list rather than spliced in place.
    await modelRepository.save(
      provider,
      list.filter((m) => !retired.has(m.name)),
    );

    // The selections resolve at this save, after the ids are really off the list:
    // a failure here is worth a log line, not a failed retirement - the rows are
    // already gone, and the cleanup cannot bring them back. The dynamic import
    // keeps the chat store out of this module's static graph.
    try {
      const { clearModelSelections } = await import(
        '@/lib/provider/usecases/clearModelSelections'
      );
      await clearModelSelections(provider, ids);
    } catch (error) {
      console.warn(
        '[ProviderModelService] 清理已下线模型的选中状态失败',
        provider,
        ids,
        error,
      );
    }
  }

  /** The per-model records that describe behaviour, which a reused id must not inherit. */
  private async dropModelRecords(
    provider: string,
    modelId: string,
  ): Promise<void> {
    const { ModelParametersService } = await import('@/lib/model-parameters');
    const removals: Array<[string, () => Promise<unknown>]> = [
      ['label', () => specializedStorage.models.removeModelLabel(provider, modelId)],
      ['strategy', () => specializedStorage.models.removeModelStrategy(provider, modelId)],
      ['parameters', () => ModelParametersService.removeModelParameters(provider, modelId)],
      ['capabilities', () => clearModelCapabilityOverrides(provider, modelId)],
    ];
    for (const [what, remove] of removals) {
      try {
        await remove();
      } catch (error) {
        // A stale record left behind is worth a log line, not a failed refresh.
        console.warn(`[ProviderModelService] 清理已下线模型的${what}记录失败`, provider, modelId, error);
      }
    }
  }

  /** Persist a list the same way every successful path does: rows, windows, broadcast. */
  private async commitModelList(
    name: string,
    rows: ModelEntity[],
    ttl: number,
  ): Promise<void> {
    await modelRepository.save(name, rows as any, ttl);
    await this.recordObservedContextWindows(name, rows);
    await defaultCacheManager.set(EVENTS.providerModels(name), true);
  }

  /**
   * 记录服务端上报的上下文窗口（与用户手填值分开保存）。
   *
   * 之前只有"常规拉取"路径会记录，规则拉取会提前 return；自定义 provider 又会
   * 退化成只有名字的列表——两条路都不会写入窗口，于是请求侧只能按未知窗口（8K）
   * 规划，正常的一轮也会被判成超预算。
   */
  private async recordObservedContextWindows(
    providerName: string,
    models: Array<{ name?: string; contextWindow?: number }>,
  ): Promise<void> {
    try {
      const { ModelParametersService } = await import('@/lib/model-parameters');
      for (const model of models || []) {
        if (!model?.name || !model.contextWindow) continue;
        await ModelParametersService.recordObservedContextWindow(
          providerName,
          model.name,
          model.contextWindow,
        );
      }
    } catch (error) {
      console.warn('[ProviderModelService] 记录模型上下文窗口失败:', error);
    }
  }
}

export const providerModelService = new ProviderModelService();


