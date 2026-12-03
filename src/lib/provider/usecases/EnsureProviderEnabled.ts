import { providerRepository } from "../ProviderRepository";
import { AVAILABLE_PROVIDERS_CATALOG } from "../catalog";
import { ProviderStatus, type ProviderEntity } from "../types";
import { modelRepository } from "../ModelRepository";
import { providerModelService } from "../services/ProviderModelService";
import { getStaticModels, type ProviderName } from "../staticModels";
import { syncDynamicProviders } from "@/lib/llm";
import { resolveRequiresKey } from "../keyRequirement";

/**
 * 确保指定内置 Provider 已存在且在 UI 中可见。
 * - 若不存在：按目录默认值创建，并写入静态模型
 * - 若已存在：设置为可见
 *
 * 启用是 #273 之后唯一允许自己拉一次模型列表的时机：列表本来就是空的，
 * 不拉就无从选起。这是用户主动的那一下，不是后台顺手刷新。
 */
export class EnsureProviderEnabledUseCase {
  async execute(name: string): Promise<void> {
    const list = await providerRepository.getAll();
    const existing = list.find(p => p.name === name);
    // 要在写静态模型之前问“这个 provider 有东西吗”：刚播种完的列表永远非空，
    // 把检查往后拖一步，这条规则就再也不会触发。
    const startsEmpty = ((await modelRepository.get(name)) || []).length === 0;
    if (!existing) {
      const def = AVAILABLE_PROVIDERS_CATALOG.find(d => d.name === name);
      const url = def?.defaultUrl || "";
      // Same rule the send path and the status badge use: local evidence first, then the
      // catalogue, then "an endpoint that is not in the catalogue is the user's own".
      // Enabling "New API" - whose own default URL is loopback - used to file it as
      // missing a key before anyone had typed an address.
      const requiresKey = resolveRequiresKey({
        catalog: def?.requiresKey,
        strategy: def?.strategy,
        url,
      }).requiresKey;
      const entity: ProviderEntity = {
        name,
        displayName: name,
        url,
        requiresKey,
        status: requiresKey ? ProviderStatus.NO_KEY : ProviderStatus.UNKNOWN,
        lastChecked: 0,
        apiKey: null,
        isUserAdded: true,
        isVisible: true,
        strategy: def?.strategy,
      } as ProviderEntity;
      await providerRepository.upsert(entity);

      const staticList = getStaticModels(name as ProviderName);
      if (staticList?.length) {
        await modelRepository.save(
          name,
          staticList.map((m)=>({ provider: name, name: m.id, label: m.label, aliases: [m.id] })) as any
        );
      }
    } else {
      await providerRepository.setVisibility(name, true);
    }

    if (startsEmpty) {
      // 拉不到不影响启用：静态模型已经在列表里，用户可以在面板里再拉一次。
      try {
        await providerModelService.fetchIfNeeded(name, { force: true });
      } catch (error) {
        console.warn('[EnsureProviderEnabled] 启用后的首次拉取失败:', name, error);
      }
    }

    await syncDynamicProviders();
  }
}

export const ensureProviderEnabledUseCase = new EnsureProviderEnabledUseCase();


