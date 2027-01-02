"use client";
import { useState, useEffect } from 'react';
import React from 'react';
import { ProviderStrategySelector } from './ProviderStrategySelector';
import { ProviderHeader } from "./ProviderHeader";
import { isDevelopmentEnvironment } from '@/lib/utils/environment';
import ModelFetchDebugger from './ModelFetchDebugger';
import type { ModelMetadata, ProviderMetadata } from '@/lib/metadata/types';
import { ModelParametersDialog } from '@/components/chat/ModelParametersDialog';
import { ProviderConnectionSection } from './ProviderConnectionSection';
import { ProviderModelList } from './ProviderModelList';
import { ModelEnablementDialog } from './ModelEnablementDialog';
import { buildSettingsEnablementProviders } from './settingsEnablementProviders';
import { countEnablement, formatModelEnablementCount } from '@/components/modelEnablementCounts';
import { AVAILABLE_PROVIDERS_CATALOG } from '@/lib/provider/catalog';
import { toast } from '@/components/ui/sonner';
import { translate } from '@/i18n';
import { useLocaleStore } from '@/store/localeStore';
import { AdvancedSettingsDialog } from './AdvancedSettingsDialog';
import { useStableProviderIcon } from './useStableProviderIcon';
import { useRecentModelsHint } from './useRecentModelsHint';
import { getProviderKeyDocLink } from '@/lib/provider/keyDocLinks';
import { useProviderMetaStore } from '@/store/providerMetaStore';
import { cn } from '@/lib/utils';

// 导入 ProviderWithStatus 类型
import type { ProviderWithStatus } from '@/hooks/useProviderManagement';

interface ProviderSettingsProps {
  compact?: boolean;
  provider: ProviderWithStatus;
  isConnecting: boolean; // 单个 Provider 是否正在连接 (用于 Loading 状态)
  isInitialChecking: boolean; // 是否处于全局初始检查状态 (用于禁用按钮)
  onUrlChange: (providerName: string, url: string) => void;
  onDefaultApiKeyChange: (providerName: string, apiKey: string) => void;
  onDefaultApiKeyBlur: (providerName: string) => void;
  onModelApiKeyChange: (modelName: string, apiKey: string) => void; // Model 也使用 name
  onModelApiKeyBlur: (modelName: string) => void;
  onRefresh: (provider: ProviderWithStatus) => void;
  onOpenChange?: (open: boolean) => void;
  open?: boolean; // 受控展开状态（存在时启用受控模式）
  // 新增：偏好设置处理
  onPreferenceChange?: (providerName: string, preferences: { useBrowserRequest?: boolean }) => Promise<void>;
}

function ProviderSettingsImpl({
  compact,
  provider,
  isConnecting: _isConnecting,
  isInitialChecking,
  onUrlChange,
  onDefaultApiKeyChange,
  onDefaultApiKeyBlur,
  onModelApiKeyChange,
  onModelApiKeyBlur,
  onRefresh,
  onPreferenceChange
}: ProviderSettingsProps) {
  const [modelSearch, setModelSearch] = useState('');
  const locale = useLocaleStore((state) => state.locale);
  const _lastUsedMap = useRecentModelsHint(provider.name); // 保留以便后续使用
  const connectingNow = useProviderMetaStore((s) => s.connectingSet.has(provider.name));
  const checking = connectingNow;
  
  // 模型参数设置弹窗状态
  const [parametersDialogOpen, setParametersDialogOpen] = useState(false);
  const [selectedModelForParams, setSelectedModelForParams] = useState<{
    providerName: string;
    modelId: string;
    modelLabel?: string;
  } | null>(null);

  // —— 模型获取调试器状态 ——
  const [fetchDebuggerOpen, setFetchDebuggerOpen] = useState(false);
  const [hasFetchRule, setHasFetchRule] = useState<boolean>(false);
  const [_advancedDialogOpen, setAdvancedDialogOpen] = useState(false); // 高级设置对话框状态

  useEffect(() => {
    (async () => {
      try {
        const { specializedStorage } = await import('@/lib/storage');
        const rule = await specializedStorage.models.getProviderFetchDebugRule(provider.name);
        setHasFetchRule(!!rule);
      } catch {
        // 忽略错误
      }
    })();
  }, [provider.name]);

  useEffect(() => {
    if (!fetchDebuggerOpen) {
      (async () => {
        try {
          const { specializedStorage } = await import('@/lib/storage');
          const rule = await specializedStorage.models.getProviderFetchDebugRule(provider.name);
          setHasFetchRule(!!rule);
        } catch {
          // 忽略错误
        }
      })();
    }
  }, [fetchDebuggerOpen, provider.name]);

  // provider-specific API key / 控制台文档链接（集中在 keyDocLinks.ts 中维护）
  const docUrl = getProviderKeyDocLink(provider.name);

  // 稳定的图标加载：先显示头像，后台预取真实图标，命中后平滑替换（仅切换一次）
  const { iconSrc } = useStableProviderIcon(provider);

  // 处理打开模型参数设置弹窗
  const handleOpenParameters = (modelId: string, modelLabel?: string) => {
    setSelectedModelForParams({ 
      providerName: provider.name, 
      modelId, 
      modelLabel 
    });
    setParametersDialogOpen(true);
  };

  // 获取默认URL
  const getDefaultUrl = (providerName: string): string => {
    // 优先从目录中查询（包括 302AI、ocoolAI、OpenRouter、Groq 等代理）
    const def = AVAILABLE_PROVIDERS_CATALOG.find(d => d.name === providerName);
    if (def?.defaultUrl) return def.defaultUrl;
    // 兜底：常见官方默认地址
    switch (providerName.toLowerCase()) {
      case 'ollama':
        return 'http://localhost:11434';
      case 'openai':
        return 'https://api.openai.com/v1';
      case 'anthropic':
        return 'https://api.anthropic.com/v1';
      case 'google ai':
        return 'https://generativelanguage.googleapis.com/v1beta';
      case 'deepseek':
        return 'https://api.deepseek.com';
      default:
        return '';
    }
  };

  // 重置URL到默认值
  const handleResetUrl = () => {
    const repoName = provider.aliases?.[0] || provider.name;
    const defaultUrl = getDefaultUrl(provider.name);
    setLocalUrl(defaultUrl);
    onUrlChange(repoName, defaultUrl);
    toast.success(translate(useLocaleStore.getState().locale, 'provider.connection.urlReset'), { description: defaultUrl });
  };

  const isGloballyInitializing = isInitialChecking;

  // 本地 state 用于输入框内容（以本地为单一真实来源，失焦时提交保存）
  const [localUrl, setLocalUrl] = useState(provider.api_base_url);
  const [localDefaultApiKey, setLocalDefaultApiKey] = useState(provider.default_api_key || '');
  const [localModelApiKeys, setLocalModelApiKeys] = useState<{ [modelName: string]: string }>(() => {
      const obj: { [modelName: string]: string } = {};
      if (provider.models) {
        provider.models.forEach((model: ModelMetadata) => {
          obj[model.name] = model.api_key || '';
        });
      }
      return obj;
  });

  // 订阅模型仓库，确保新增/删除/重命名后即时更新列表而不触发整卡刷新
  const [localRepoModels, setLocalRepoModels] = useState<ModelMetadata[] | null>(null);
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    (async () => {
      try {
        const { modelRepository } = await import('@/lib/provider/ModelRepository');
        const list = await modelRepository.get(provider.name);
        if (list) {
          setLocalRepoModels(list.map((m: any) => ({ name: m.name, label: m.label || m.name, aliases: m.aliases || [], api_key: (m).apiKey, enabled: m.enabled })) as any);
        }
        unsubscribe = modelRepository.subscribe(provider.name, async () => {
          const latest = await modelRepository.get(provider.name);
          const next = (latest || []).map((m: any) => ({ name: m.name, label: m.label || m.name, aliases: m.aliases || [], api_key: (m).apiKey, enabled: m.enabled })) as any;
          setLocalRepoModels((prev) => {
            if (
              prev &&
              prev.length === next.length &&
              // `enabled` is compared too: a tick only flips the flags, and the
              // count line above the list has to follow it.
              prev.every((m, i) => m.name === next[i].name && m.label === next[i].label && m.enabled === next[i].enabled)
            ) {
              return prev;
            }
            return next;
          });
        });
      } catch (e) {
        console.error(e);
      }
    })();
    return () => {
      try { unsubscribe?.(); } catch {
        // 忽略取消订阅错误
      }
    };
  }, [provider.name]);

  const modelsForDisplay: ModelMetadata[] = (localRepoModels ?? provider.models ?? []) as any;
  // The shared enablement panel opens from the count line above the model list.
  const [enablementOpen, setEnablementOpen] = useState(false);
  const enablementCounts = countEnablement(modelsForDisplay);
  // The panel's provider list starts from the same live metadata the chat chooser
  // is fed - read from the store it already syncs, so opening the panel fetches
  // nothing and the tabs switch instead of sitting on this one provider.
  const liveProviders = useProviderMetaStore((s) => s.list as ProviderMetadata[]);

  // URL / 密钥仅随 provider 本身变化同步；模型列表刷新不得重置输入框，否则光标会跳
  useEffect(() => {
    setLocalUrl(provider.api_base_url);
    setLocalDefaultApiKey(provider.default_api_key || '');
  }, [provider.name, provider.api_base_url, provider.default_api_key]);

  useEffect(() => {
    const list = (localRepoModels ?? provider.models ?? []) as ModelMetadata[];
    setLocalModelApiKeys((prev) => {
      const next: { [modelName: string]: string } = {};
      let changed = false;
      for (const m of list) {
        const value = m.api_key || prev[m.name] || '';
        next[m.name] = value;
        if (prev[m.name] !== value) changed = true;
      }
      if (!changed && Object.keys(prev).length === Object.keys(next).length) return prev;
      return next;
    });
  }, [provider.name, provider.models, localRepoModels]);

  // 是否显示 API Key 相关字段 (Ollama 等不需要)
  // 自建端点默认免密，但密钥输入框要留着：随时可以补上密钥。
  const showApiKeyFields =
    provider.isUserAdded === true || provider.requiresApiKey !== false;

  // 是否允许用户新增模型（除 Ollama） - 保留以便后续使用
  const _canAddModels = provider.name !== 'Ollama';

  // —— 模型策略选择（仅对 multi 策略类 provider 有意义，如 New API） ——
  // 注意：New API作为聚合型提供商，用户应该为每个模型单独设置策略
  // 因此不显示Provider级别的默认策略设置，保持界面简洁
  const isMultiStrategyProvider = false; // 暂时禁用，因为聚合型提供商不需要Provider级默认策略
  const [defaultStrategy, setDefaultStrategy] = useState<string>('openai-compatible');
  const [_modelStrategies, _setModelStrategies] = useState<Record<string, string>>({});
  // 计算实际请求地址预览
  const endpointPreview = React.useMemo(() => {
    const base = (localUrl || '').replace(/\/$/, '');
    const strategy = (isMultiStrategyProvider ? defaultStrategy : undefined) ||
      (provider.name.toLowerCase()==='google ai' ? 'gemini' :
       provider.name.toLowerCase()==='anthropic' ? 'anthropic' :
       provider.name.toLowerCase()==='deepseek' ? 'deepseek' :
       'openai-compatible');
    if (!base) return '';
    switch (strategy) {
      case 'gemini':
        return `${base}/models/{model}:streamGenerateContent?alt=sse`;
      case 'anthropic':
        return `${base}/messages`;
      case 'deepseek':
        return `${base}/chat/completions`;
      case 'openai':
      case 'openai-compatible':
      default:
        return `${base}/chat/completions`;
    }
  }, [localUrl, provider.name, isMultiStrategyProvider, defaultStrategy]);

  React.useEffect(() => {
    (async () => {
      if (!isMultiStrategyProvider) return;
      const { specializedStorage } = await import('@/lib/storage');
      const def = await specializedStorage.models.getProviderDefaultStrategy(provider.name);
      setDefaultStrategy(def || 'openai-compatible');
      const map: Record<string, string> = {};
      for (const m of provider.models || []) {
        const s = await specializedStorage.models.getModelStrategy(provider.name, m.name);
        if (s) map[m.name] = s;
      }
      _setModelStrategies(map);
    })().catch(console.error);
  }, [provider.name, provider.models, isMultiStrategyProvider]);

  // 旧的"添加模型"、"重命名"逻辑已移至子组件
  // 能力图标渲染、搜索关键字高亮已迁移至子组件

  return (
    <>
      <div className={cn("provider-detail h-full min-h-0 flex flex-col", compact ? "h-auto gap-2 overflow-visible px-4 pb-5" : "overflow-hidden")}>
        <ProviderHeader
          provider={provider}
          compact={compact}
          isConnecting={checking}
          isGloballyInitializing={isGloballyInitializing}
          resolvedIconSrc={iconSrc}
          onRefresh={onRefresh}
          onOpenFetchDebugger={isDevelopmentEnvironment() ? (() => setFetchDebuggerOpen(true)) : undefined}
          hasFetchRule={hasFetchRule}
          onOpenSettings={() => setAdvancedDialogOpen(true)}
          onResetUrl={handleResetUrl}
        />

        <div className={cn("flex flex-col", compact ? "flex-none gap-3" : "flex-1 min-h-0 overflow-hidden")}>
          <div className={cn("px-5 pt-3 pb-2 shrink-0", compact && "p-0")}>
            <ProviderConnectionSection
              provider={provider}
              compact={compact}
              localUrl={localUrl}
              setLocalUrl={setLocalUrl}
              onUrlChange={onUrlChange}
              showApiKeyFields={showApiKeyFields}
              localDefaultApiKey={localDefaultApiKey}
              setLocalDefaultApiKey={setLocalDefaultApiKey}
              docUrl={docUrl}
              onDefaultApiKeyChange={onDefaultApiKeyChange}
              onDefaultApiKeyBlur={onDefaultApiKeyBlur}
              endpointPreview={endpointPreview}
              isConnecting={checking}
            />
          </div>

          <div className={cn("px-5 pb-5 flex-1 flex flex-col overflow-hidden", compact && "flex-none p-0 overflow-visible")}>
            <div className={cn("border-t border-slate-100 dark:border-slate-800 pt-4 flex-1 min-h-0 flex flex-col overflow-hidden", compact && "border-t-0 p-0 flex-none overflow-visible")}>
              {isMultiStrategyProvider && (
                <ProviderStrategySelector compact={compact} providerName={provider.name} value={defaultStrategy as any} onChange={(v)=>setDefaultStrategy(v)} />
              )}
              {/*
                The count line the chooser's groups show, and this card's way into
                the shared panel: above the list so it survives an empty or
                filtered one, opening on this provider's tab and fetching nothing.
              */}
              <button
                type="button"
                data-enablement-provider={provider.name}
                className={cn(
                  "self-start rounded-md px-2 py-1 text-xs tabular-nums text-slate-500 hover:bg-slate-100/80 dark:text-slate-400 dark:hover:bg-white/5",
                  compact && "mb-1 flex min-h-11 w-full items-center rounded-xl bg-sky-50 px-3.5 py-2 text-[13px] font-medium text-sky-800 active:bg-sky-100 dark:bg-sky-400/10 dark:text-sky-200 dark:active:bg-sky-400/15",
                )}
                onClick={() => setEnablementOpen(true)}
              >
                {formatModelEnablementCount(
                  (key) => translate(locale, key),
                  enablementCounts.enabled,
                  enablementCounts.total,
                )}
              </button>
              <ProviderModelList
                provider={provider}
                onChooseModels={() => setEnablementOpen(true)}
                compact={compact}
                modelsForDisplay={modelsForDisplay}
                modelSearch={modelSearch}
                setModelSearch={setModelSearch}
                showApiKeyFields={showApiKeyFields}
                localModelApiKeys={localModelApiKeys}
                setLocalModelApiKeys={setLocalModelApiKeys as any}
                onModelApiKeyChange={onModelApiKeyChange}
                onModelApiKeyBlur={onModelApiKeyBlur}
                onOpenParameters={handleOpenParameters}
              />
            </div>
          </div>
        </div>
      </div>


    {/* 模型参数设置弹窗 */}
    <ModelParametersDialog
      open={parametersDialogOpen && !!selectedModelForParams}
      onOpenChange={setParametersDialogOpen}
      providerName={selectedModelForParams?.providerName || ''}
      modelId={selectedModelForParams?.modelId || ''}
      modelLabel={selectedModelForParams?.modelLabel}
    />

    {/*
      The shared panel on the clicked provider's tab, fed the settings projection:
      the chooser's visible providers with this card's full live rows substituted
      for the clicked one - the same list the count above reads. Settings-local:
      opening it changes nothing about what the chat offers.
    */}
    <ModelEnablementDialog
      open={enablementOpen}
      onOpenChange={setEnablementOpen}
      providers={buildSettingsEnablementProviders(
        liveProviders,
        { ...provider, models: modelsForDisplay },
      )}
      providerName={provider.name}
    />

    {/* 模型获取调试器弹窗（独立组件） */}
    <ModelFetchDebugger open={fetchDebuggerOpen} onOpenChange={setFetchDebuggerOpen} provider={provider} baseUrl={localUrl || provider.api_base_url || ''} />
    
    {/* 高级设置对话框 */}
    {onPreferenceChange && (
      <AdvancedSettingsDialog
        open={_advancedDialogOpen}
        onOpenChange={setAdvancedDialogOpen}
        provider={{...provider, models:modelsForDisplay}}
        onPreferenceChange={onPreferenceChange}
      />
    )}
  </>
  );
}

export const ProviderSettings = React.memo(ProviderSettingsImpl, (prev, next) => {
  // 仅在关键属性变化时更新，展开其它项不触发全部重渲染
  const sameProviderCore = (
    prev.provider.name === next.provider.name &&
    prev.provider.api_base_url === next.provider.api_base_url &&
    prev.provider.default_api_key === next.provider.default_api_key &&
    prev.provider.displayStatus === next.provider.displayStatus &&
    prev.provider.configStatus === next.provider.configStatus &&
    prev.provider.temporaryStatus === next.provider.temporaryStatus &&
    prev.provider.lastResult === next.provider.lastResult &&
    prev.provider.lastMessage === next.provider.lastMessage &&
    prev.provider.lastCheckedAt === next.provider.lastCheckedAt &&
    (prev.provider.preferences?.useBrowserRequest ?? false) === (next.provider.preferences?.useBrowserRequest ?? false)
  );
  return (
    sameProviderCore &&
    prev.compact === next.compact &&
    prev.isConnecting === next.isConnecting &&
    prev.isInitialChecking === next.isInitialChecking
  );
});