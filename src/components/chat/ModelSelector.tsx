"use client";

import { useEffect, useState, useMemo } from 'react';
import { Select, SelectTrigger } from "@/components/ui/select";
import type { ProviderMetadata, ModelMetadata } from '@/lib/metadata/types';
import { metadataService } from '@/lib/metadata/MetadataService';
import { specializedStorage } from '@/lib/storage';
import Image from "next/image";
import { ModelBrandLogo } from './ModelBrandLogo';
// import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { ModelSelectContent } from './ModelSelectContent';
import type { ModelEnablementCounts } from './ModelList';
import { ModelParametersDialog } from './ModelParametersDialog';
import { ModelEnablementDialog } from '@/components/settings/ModelEnablementDialog';
import {
  CHOOSER_CLOSED,
  CHOOSER_DROPDOWN,
  modelPanelView,
  type ModelChooserView,
} from './modelChooserPanel';
import { PROVIDER_ICON_EXTS, getResolvedUrlForBase, isUrlKnownMissing, getModelBrandLogoSrc, prewarmModelBrandLogos } from '@/lib/utils/logoService';
import { generateAvatarDataUrl } from '@/lib/avatar';
import { selectPickableModels, isModelPickable, selectSelectableProviders } from '@/lib/provider/modelPickerVisibility';
import { translate } from '@/i18n';
import { useLocaleStore } from '@/store/localeStore';

import { Button } from '@/components/ui/button';
import { AndroidModelPicker } from './AndroidModelPicker';
import { useAndroidChatNavigation } from './androidChatNavigation';

interface ModelSelectorProps {
  currentModelId: string | null;
  allMetadata: ProviderMetadata[];
  onModelChange: (newModelId: string) => void;
  disabled?: boolean;
  currentProviderName?: string;
  setupLabel?: string;
  /**
   * True while the provider/model list is still being read. An empty list that is
   * settled is not "loading": a fresh install legitimately has no model yet, and
   * holding the label at "Loading…" there hides the state the user has to act on.
   */
  loading?: boolean;
}

export function ModelSelector({ 
  currentModelId, 
  allMetadata,
  onModelChange, 
  disabled = false,
  currentProviderName,
  setupLabel,
  loading = false,
}: ModelSelectorProps) {
  const locale = useLocaleStore((state) => state.locale);
  const androidNavigation = useAndroidChatNavigation();
  const android = Boolean(androidNavigation);
  const [searchQuery, setSearchQuery] = useState('');
  const [recentModels, setRecentModels] = useState<Array<{provider: string; modelId: string}>>([]);
  const [globalDefaultModel, setGlobalDefaultModel] = useState<string | null>(null);
  // const searchInputRef = useRef<HTMLInputElement>(null);
  // 读取并应用用户在设置中保存的 Provider 排序
  const [userOrder, setUserOrder] = useState<string[]>([]);
  
  // 模型参数设置弹窗状态
  const [parametersDialogOpen, setParametersDialogOpen] = useState(false);
  const [selectedModelForParams, setSelectedModelForParams] = useState<{
    providerName: string;
    modelId: string;
    modelLabel?: string;
  } | null>(null);
  /**
   * What the chooser is showing, in one value: the dropdown and the enablement
   * panel are never both up, and neither is closed by hand - see
   * `modelChooserPanel`.
   */
  const [chooserView, setChooserView] =
    useState<ModelChooserView>(CHOOSER_CLOSED);

  useEffect(() => {
    (async () => {
      const pair = await specializedStorage.models.getLastSelectedModelPair();
      setGlobalDefaultModel(pair ? `${pair.provider}/${pair.modelId}` : null);
    })();
  }, []);

  // 每当元数据变化时，读取一次用户排序，确保聊天界面的下拉与设置页一致
  useEffect(() => {
    (async () => {
      try {
        const { providerRepository } = await import('@/lib/provider/ProviderRepository');
        const order = await providerRepository.getUserOrder();
        setUserOrder(order || []);
      } catch {
        setUserOrder([]);
      }
    })();
  }, [allMetadata]);

  useEffect(() => {
    const loadRecentModels = async () => {
      try {
        const { specializedStorage } = await import('@/lib/storage');
        const recent = await specializedStorage.models.getRecentModels();
        setRecentModels(recent || []);
      } catch (error) {
        console.error('加载最近使用模型失败:', error);
        setRecentModels([]);
      }
    };
    
    loadRecentModels();
  }, []);

  const updateRecentModels = async (providerName: string, modelId: string) => {
    try {
      const newPair = { provider: providerName, modelId };
      const newRecent = [newPair, ...recentModels.filter(p => !(p.provider === providerName && p.modelId === modelId))].slice(0, 3);
      setRecentModels(newRecent);
      
      const { specializedStorage } = await import('@/lib/storage');
      await specializedStorage.models.setRecentModels(newRecent);
    } catch (error) {
      console.error('更新最近使用模型失败:', error);
    }
  };

  const handleInternalModelChange = (value: string) => {
    let providerName: string | undefined;
    let modelId: string = value;
    if (value.includes('::')) {
      const parts = value.split('::');
      if (parts.length === 2) {
        providerName = parts[0];
        modelId = parts[1];
      }
    }

    // 更新最近使用列表（记录 provider+model）
    if (providerName) updateRecentModels(providerName, modelId);

    if (providerName) {
      (async () => {
        try {
          const { specializedStorage } = await import('@/lib/storage');
          await specializedStorage.models.setLastSelectedModelPair(providerName, modelId);
        } catch {
          // ignore
        }
      })();
      onModelChange(`${providerName}::${modelId}`);
    } else {
      onModelChange(modelId);
    }
  };

  const isImgSrc = (icon?: string): icon is string => {
    return Boolean(icon && typeof icon === 'string' && (icon.startsWith('/') || icon.startsWith('data:image')));
  };

  // 根据用户排序对元数据做稳定排序（不改变原数组引用）
  const sortedMetadata = useMemo(() => {
    const base = (allMetadata || []).slice();
    if (!userOrder || userOrder.length === 0) return base;
    return base.sort((a, b) => {
      const ua = userOrder.indexOf(a.name);
      const ub = userOrder.indexOf(b.name);
      if (ua === -1 && ub === -1) return 0;
      if (ua === -1) return 1;
      if (ub === -1) return -1;
      return ua - ub;
    });
  }, [allMetadata, userOrder]);

  const currentProvider = useMemo(() => {
    if (!sortedMetadata || sortedMetadata.length === 0 || !currentModelId) return null;
    // 优先：使用外部传入的 providerName 进行精确匹配
    if (currentProviderName) {
      const byName = sortedMetadata.find(p => p.name === currentProviderName);
      if (byName && byName.models.some(m => m.name === currentModelId)) return byName;
    }
    // 兜底：如果传入的 providerName 缺失或不匹配（例如应用重启后恢复阶段），
    // 则根据“最近选择的 pair”去定位，避免跨 provider 同名模型误配
    // 注意：此兜底只在渲染时做一次同步判断，不写入存储
    // no-op 占位，避免 tree-shaking 误删导入
    const byScan = sortedMetadata.find(p => p.models.some(m => m.name === currentModelId)) || null;
    return byScan;
  }, [sortedMetadata, currentModelId, currentProviderName]);

  // 统一：仅显示可见且可用的提供商，提升选择效率。
  // 规则见 modelPickerVisibility：用户手动添加的提供商不再因为“是否需要密钥”
  // 这一静态猜测而被隐藏（本地免密端点正是这种情况）。
  const visibleProviders = useMemo(() => {
    return selectSelectableProviders(sortedMetadata);
  }, [sortedMetadata]);

  const filteredModels = useMemo(() => {
    // Only the models the user left enabled are on offer. A provider that is left
    // with none is still listed: `ModelList` renders its group as the row that says
    // nothing is enabled yet, which keeps a configured provider from vanishing.
    const offered = visibleProviders.map(provider => ({
      ...provider,
      models: selectPickableModels(provider.models)
    }));

    const query = searchQuery.toLowerCase();
    if (!query) return offered;

    return offered.map(provider => ({
      ...provider,
      models: provider.models.filter(modelMeta =>
        modelMeta.name.toLowerCase().includes(query) ||
        provider.name.toLowerCase().includes(query) ||
        (android && (provider.displayName?.toLowerCase().includes(query) || modelMeta.label?.toLowerCase().includes(query)))
      )
    })).filter(provider => provider.models.length > 0);
  }, [visibleProviders, searchQuery, android]);

  /**
   * The count line each provider group shows: what is on out of what the provider
   * is known for. Counted over the full list rather than the enabled subset the
   * dropdown offers, and over the same rows the enablement panel is fed, so the
   * two counts are one number read two ways.
   */
  const enablementCounts = useMemo(() => {
    const counts: ModelEnablementCounts = {};
    for (const provider of visibleProviders) {
      counts[provider.name] = {
        enabled: selectPickableModels(provider.models).length,
        total: provider.models.length,
      };
    }
    return counts;
  }, [visibleProviders]);

  const recentModelDetails = useMemo(() => {
    const result: { provider: ProviderMetadata, model: ModelMetadata }[] = [];
    if (!visibleProviders) return result;
    recentModels.forEach(({ provider, modelId }) => {
      const p = visibleProviders.find(v => v.name === provider);
      // A model that has since been turned off is not something to offer again.
      const m = p?.models.find(mm => mm.name === modelId && isModelPickable(mm));
      if (p && m) result.push({ provider: p, model: m });
    });
    return result;
  }, [visibleProviders, recentModels]);

  // —— 选择器触发器上的图标显示（模型优先 → provider → 头像） ——
  const iconExts = PROVIDER_ICON_EXTS;
  // 仅用于触发图标预热等依赖；不直接使用变量避免未用告警
  useMemo(() => {
    if (!currentProvider || !currentModelId) return null;
    return currentProvider.models.find(m => m.name === currentModelId) || null;
  }, [currentProvider, currentModelId]);

  useMemo(() => {
    if (!currentProvider || !currentModelId) return '';
    const src = getModelBrandLogoSrc(currentModelId, currentProvider.name);
    if (!src) return '';
    const m = src.match(/^(.*)\.(svg|png|webp|jpeg|jpg)$/i);
    return m ? m[1] : src;
  }, [currentProvider, currentModelId]);
  // const [modelExtIdx] = useState(0);
  // const modelLogoSrc = modelLogoBase ? `${modelLogoBase}.${iconExts[Math.min(0, iconExts.length - 1)]}` : '';

  const providerIsCatalog = typeof currentProvider?.icon === 'string' && currentProvider.icon.startsWith('/llm-provider-icon/');
  const providerBase = providerIsCatalog ? (currentProvider?.icon as string).replace(/\.(svg|png|webp|jpeg|jpg)$/i, '') : (currentProvider?.icon || '');
  const [providerExtIdx, setProviderExtIdx] = useState(0);
  const providerCatalogSrc = providerIsCatalog ? (() => {
    const mapped = getResolvedUrlForBase(providerBase);
    if (mapped) return mapped;
    let idx = providerExtIdx;
    while (idx < iconExts.length && isUrlKnownMissing(`${providerBase}.${iconExts[idx]}`)) idx++;
    return `${providerBase}.${iconExts[Math.min(idx, iconExts.length - 1)]}`;
  })() : (currentProvider?.icon || '');
  const providerAvatarSrc = !providerIsCatalog && typeof currentProvider?.icon === 'string' && currentProvider.icon.startsWith('data:image')
    ? (currentProvider.icon)
    : generateAvatarDataUrl((currentProvider?.name || 'prov').toLowerCase(), currentProvider?.name || 'Provider', 20);
  const [useProviderIcon] = useState(false);

  const handleOpenChange = (open: boolean) => {
    setChooserView((current) => {
      // A panel request already shut the dropdown; the popper closing itself on
      // the way out is not the panel going away.
      if (!open && current.kind === 'panel') return current;
      return open ? CHOOSER_DROPDOWN : CHOOSER_CLOSED;
    });
    if (open) {
      // 后台预热当前可见 provider 的品牌 logo（非阻塞）
      try {
        const modelsToWarm: Array<{ modelId: string; providerName?: string }> = [];
        filteredModels.forEach(p => p.models.forEach(m => modelsToWarm.push({ modelId: m.name, providerName: p.name })));
        // 仅预热前 50 个，避免大列表一次性预热过多
        prewarmModelBrandLogos(modelsToWarm, 8, { limit: 50 }).catch(()=>{});
      } catch (e) {
        // 忽略预热错误
        console.debug('logo prewarm skipped', e);
      }
    } else {
      // 关闭时清空搜索
      setSearchQuery('');
    }
  };

  const handleSetDefault = async (e: React.MouseEvent, providerName: string, modelName: string) => {
    e.stopPropagation();
    e.preventDefault();
    const newDefaultIdentifier = `${providerName}/${modelName}`;
    if (globalDefaultModel === newDefaultIdentifier) {
      await specializedStorage.models.removeLastSelectedModelPair?.();
      setGlobalDefaultModel(null);
      toast.info(translate(useLocaleStore.getState().locale, 'modelChooser.defaultCleared'));
    } else {
      await specializedStorage.models.setLastSelectedModelPair(providerName, modelName);
      setGlobalDefaultModel(newDefaultIdentifier);
      toast.success(
        translate(useLocaleStore.getState().locale, 'modelChooser.defaultSet').replace('{0}', () => modelName),
      );
    }
  };

  // 手动刷新模型列表
  const handleRefreshModels = async () => {
    try {
      const { useProviderMetaStore } = await import('@/store/providerMetaStore');
      const merged = metadataService.get();
      useProviderMetaStore.getState().setList(merged as any);
      toast.success(translate(useLocaleStore.getState().locale, 'modelChooser.refreshed'));
    } catch (e) {
      console.error('刷新模型列表失败', e);
      toast.error(translate(useLocaleStore.getState().locale, 'modelChooser.refreshFailed'));
    }
  };

  // 处理打开模型参数设置弹窗
  const handleOpenParameters = (providerName: string, modelId: string, modelLabel?: string) => {
    setSelectedModelForParams({ providerName, modelId, modelLabel });
    setParametersDialogOpen(true);
  };

  /**
   * A dropdown entry asking for the enablement panel (#282). The one value shuts
   * the dropdown with it, and the search query goes with the dropdown so the next
   * open shows the whole list again.
   */
  const handleOpenPanel = (providerName: string | null) => {
    setSearchQuery('');
    setChooserView(modelPanelView(providerName));
  };

  // const getCurrentModelDisplayText = () => {
  //   if (!currentModelId || !currentProvider) return "选择模型";
  //   const model = currentProvider.models.find(m => m.name === currentModelId);
  //   const providerLabel = (currentProvider as any).displayName || currentProvider.name;
  //   const text = model?.label || currentModelId;
  //   const maxLength = 16;
  //   const modelText = text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
  //   return `${modelText} (${providerLabel})`;
  // };

  const SENTINEL_VALUE = '__none__';
  const pairSelection = useMemo(() => {
    if (currentProvider && currentModelId) return `${currentProvider.name}::${currentModelId}`;
    return null;
  }, [currentProvider, currentModelId]);

  const selectValue = searchQuery
    ? SENTINEL_VALUE
    : (pairSelection || currentModelId || '');

  const currentModelName = useMemo(() => {
    if (!currentModelId) return '';
    if (!currentProvider) return currentModelId;
    return currentProvider.models.find((m) => m.name === currentModelId)?.label || currentModelId;
  }, [currentProvider, currentModelId]);

  const currentProviderLabel = currentProvider
    ? (currentProvider.displayName || currentProvider.name)
    : '';

  const triggerTitle = currentModelId
    ? (currentProviderLabel ? `${currentModelName} · ${currentProviderLabel}` : currentModelName)
    : undefined;

  const triggerPlaceholder = translate(locale, loading ? 'modelChooser.loading' : 'chatStarter.chooseModel');

  const triggerContent = (
    <span className="flex min-w-0 max-w-full items-center gap-1.5">
      {currentProvider && currentModelId ? (
        !useProviderIcon ? (
          <div className="w-4 h-4 flex-shrink-0 overflow-hidden rounded-sm">
          <ModelBrandLogo
            modelId={currentModelId}
            providerName={currentProvider.name}
            size={14}
            fallbackSrc={providerCatalogSrc || providerAvatarSrc}
            className="w-4 h-4 rounded-sm"
          />
          </div>
        ) : (
          isImgSrc(providerCatalogSrc) ? (
            <div className="w-4 h-4 flex-shrink-0 overflow-hidden rounded-sm">
            <Image
              src={providerCatalogSrc}
              alt={currentProvider.name}
              width={14}
              height={14}
              className="w-4 h-4 rounded-sm"
              onError={() => {
                if (providerIsCatalog && providerExtIdx < iconExts.length - 1) {
                  setProviderExtIdx(i => i + 1);
                }
              }}
            />
            </div>
          ) : (
            <div className="w-4 h-4 flex-shrink-0 overflow-hidden rounded-sm">
            <Image
              src={providerAvatarSrc}
              alt={currentProvider.name}
              width={14}
              height={14}
              className="w-4 h-4 rounded-sm"
            />
            </div>
          )
        )
      ) : null}
      {currentModelId ? (
        <>
          <span className="min-w-0 truncate">{currentModelName}</span>
          {!android && currentProviderLabel ? (
            <>
              <span className="shrink-0 text-slate-400 dark:text-slate-500">·</span>
              <span className="shrink-0 truncate">{currentProviderLabel}</span>
            </>
          ) : null}
        </>
      ) : (
        <span>{setupLabel ?? triggerPlaceholder}</span>
      )}
    </span>
  );

  if (androidNavigation) {
    return (
      <AndroidModelPicker
        trigger={(
          <Button
            type="button"
            variant="ghost"
            data-model-trigger=""
            className={
              setupLabel
                ? 'h-11'
                : 'h-11 min-w-0 max-w-[62vw] basis-[6rem] grow gap-1.5 rounded-none px-1 text-left text-xs'
            }
            title={triggerTitle}
            disabled={disabled}
          >
            {triggerContent}
          </Button>
        )}
        models={filteredModels}
        recent={recentModelDetails}
        selection={pairSelection}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        onOpenChange={handleOpenChange}
        onSelect={handleInternalModelChange}
        onSettings={androidNavigation.openModelSettings}
      />
    );
  }

  return (
    <>
      <Select
        value={selectValue}
        open={chooserView.kind === 'dropdown'}
        onValueChange={handleInternalModelChange}
        disabled={disabled}
        onOpenChange={handleOpenChange}
      >
        <SelectTrigger
          variant={setupLabel ? 'default' : 'ghost'}
          title={triggerTitle}
          aria-label={setupLabel ?? triggerTitle ?? triggerPlaceholder}
          className={setupLabel ? undefined : 'h-7 max-w-[50vw] min-w-0 overflow-hidden rounded-lg border border-slate-200/70 bg-white/60 px-2 text-xs font-medium text-slate-600 shadow-none hover:border-slate-300/80 hover:bg-white dark:border-white/10 dark:bg-white/5 dark:text-slate-300 dark:hover:border-white/20 dark:hover:bg-white/10'}
        >
          {triggerContent}
        </SelectTrigger>
        
        <ModelSelectContent
          filteredModels={filteredModels}
          enablementCounts={enablementCounts}
          recentModelDetails={recentModelDetails}
          globalDefaultModel={globalDefaultModel}
          currentModelId={currentModelId}
          currentSelection={pairSelection}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          onSetDefault={handleSetDefault}
          onRefresh={handleRefreshModels}
          onOpenChange={handleOpenChange}
          onOpenParameters={handleOpenParameters}
          onOpenPanel={handleOpenPanel}
          loading={loading}
        />
      </Select>

      {/* 模型参数设置弹窗 */}
      <ModelParametersDialog
        open={parametersDialogOpen && !!selectedModelForParams}
        onOpenChange={setParametersDialogOpen}
        providerName={selectedModelForParams?.providerName || ''}
        modelId={selectedModelForParams?.modelId || ''}
        modelLabel={selectedModelForParams?.modelLabel}
      />

      {/*
        The panel that decides which models are on offer, fed from the list the
        chooser already holds - every visible provider with its full set of model
        rows and their enablement flags, not the picked subset the dropdown shows.
        Opening it therefore asks the network for nothing.
      */}
      <ModelEnablementDialog
        open={chooserView.kind === 'panel'}
        onOpenChange={(open) => {
          if (!open) setChooserView(CHOOSER_CLOSED);
        }}
        providers={visibleProviders}
        providerName={
          chooserView.kind === 'panel' ? chooserView.providerName : null
        }
      />
    </>
  );
} 
