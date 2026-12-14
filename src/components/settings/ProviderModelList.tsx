"use client";
import React from "react";
import type { ModelMetadata } from "@/lib/metadata/types";
import type { ProviderWithStatus } from "@/hooks/useProviderManagement";
import { ProviderAddModelDialog } from "./ProviderAddModelDialog";
import { Brain, Workflow, Camera, ChevronLeft, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { getModelCapabilities, getStaticModels } from "@/lib/provider/staticModels";
import {
  getModelCapabilityOverrides,
  onModelCapabilitiesChanged,
} from "@/lib/provider/modelCapabilityOverrides";
import { ProviderModelItem } from "./ProviderModelItem";
import { toast } from "@/components/ui/sonner";
import { useTranslation } from "@/i18n/useTranslation";
import { formatProviderModelCount, formatProviderModelStrategyUpdate, translateProviderModelNotification } from "./providerModelPresentation";
import { compareModels } from "./modelEnablementPanelPresentation";
import { useModelListPage } from "./useModelListPage";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { inferStrategyFromModelId, type StrategyValue } from "@/lib/provider/strategyInference";

interface ProviderModelListProps {
  provider: ProviderWithStatus;
  modelsForDisplay: ModelMetadata[];
  modelSearch: string;
  setModelSearch: (v: string) => void;
  showApiKeyFields: boolean;
  localModelApiKeys: Record<string, string>;
  setLocalModelApiKeys: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onModelApiKeyChange: (modelName: string, apiKey: string) => void;
  onModelApiKeyBlur: (modelName: string) => void;
  onOpenParameters: (modelId: string, modelLabel?: string) => void;
}

export function ProviderModelList(props: ProviderModelListProps) {
  const {
    provider, modelsForDisplay, modelSearch, setModelSearch,
    showApiKeyFields, localModelApiKeys, setLocalModelApiKeys,
    onModelApiKeyChange, onModelApiKeyBlur, onOpenParameters,
  } = props;

  const t = useTranslation();
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  const getScroller = () => {
    let node: HTMLElement | null = rootRef.current;
    while (node) {
      const style = window.getComputedStyle(node);
      const oy = style.overflowY;
      if (oy === 'auto' || oy === 'scroll') return node;
      node = node.parentElement;
    }
    return (document.scrollingElement as HTMLElement) || document.documentElement;
  };

  const restoreScroll = (node: HTMLElement, top: number) => {
    let tries = 0;
    const maxTries = 30; // ~500ms @ 60fps
    const tick = () => {
      if (tries++ >= maxTries) return;
      if (Math.abs(node.scrollTop - top) > 1) node.scrollTop = top;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  // Provider 特性
  const isOllama = (provider.name || '').toLowerCase().includes('ollama');
  // 批量策略入口（Ollama 不支持策略设置）
  const isMultiStrategyProvider = !isOllama;

  // —— 批量策略设置（轻量） ——
  const [batchMode, setBatchMode] = React.useState(false);
  const [checked, setChecked] = React.useState<Record<string, boolean>>({});
  const [batchStrategy, setBatchStrategy] = React.useState<'openai'|'openai-responses'|'openai-compatible'|'anthropic'|'gemini'|'deepseek'>('openai-compatible');
  const [strategyMap, setStrategyMap] = React.useState<Record<string, string | null>>({});

  const toggleChecked = (id: string) => setChecked(prev => ({ ...prev, [id]: !prev[id] }));
  const setAll = (ids: string[], v: boolean) => setChecked(prev => ({ ...prev, ...Object.fromEntries(ids.map(i => [i, v])) }));

  const applyBatch = async (overrideStrategy?: string) => {
    try {
      const ids = Object.keys(checked).filter(k => checked[k]);
      if (ids.length === 0) { toast.error(translateProviderModelNotification('provider.models.selectRequired')); return; }
      const { specializedStorage } = await import('@/lib/storage');
      const value = (overrideStrategy || batchStrategy) as any;
      await Promise.all(ids.map(id => specializedStorage.models.setModelStrategy(props.provider.name, id, value)));
      setStrategyMap(prev => ({ ...prev, ...Object.fromEntries(ids.map(id => [id, value])) }));
      toast.success(formatProviderModelStrategyUpdate(translateProviderModelNotification, ids.length));
    } catch (e) {
      console.error(e);
      toast.error(translateProviderModelNotification('provider.models.batchApplyFailed'));
    }
  };

  // —— 自动推断：根据模型ID推断策略 ——
  const applyAutoInfer = async () => {
    try {
      const ids = Object.keys(checked).filter(k => checked[k]);
      if (ids.length === 0) { toast.error(translateProviderModelNotification('provider.models.selectRequired')); return; }
      const { specializedStorage } = await import('@/lib/storage');
      const entries = ids.map(id => [id, inferStrategyFromModelId(id)] as const);
      const hits = entries.filter(([, s]) => !!s) as Array<[string, StrategyValue]>;
      if (hits.length) {
        await Promise.all(hits.map(([id, strat]) => specializedStorage.models.setModelStrategy(props.provider.name, id, strat)));
        setStrategyMap(prev => ({ ...prev, ...Object.fromEntries(hits) }));
      }
      const missed = ids.length - hits.length;
      toast.success(formatProviderModelStrategyUpdate(translateProviderModelNotification, hits.length, missed));
    } catch (e) {
      console.error(e);
      toast.error(translateProviderModelNotification('provider.models.inferStrategyFailed'));
    }
  };

  const clearBatch = async () => {
    try {
      const ids = Object.keys(checked).filter(k => checked[k]);
      if (ids.length === 0) { toast.error(translateProviderModelNotification('provider.models.selectRequired')); return; }
      const { specializedStorage } = await import('@/lib/storage');
      await Promise.all(ids.map(id => specializedStorage.models.removeModelStrategy(props.provider.name, id)));
      setStrategyMap(prev => ({ ...prev, ...Object.fromEntries(ids.map(id => [id, null])) }));
      toast.success(translateProviderModelNotification('provider.models.overridesCleared').replace('{0}', formatProviderModelCount(translateProviderModelNotification, ids.length)));
    } catch (e) {
      console.error(e);
      toast.error(translateProviderModelNotification('provider.models.clearOverridesFailed'));
    }
  };

  // —— 刷新模型逻辑（复用于多个按钮位置） ——
  const refreshModels = async () => {
    try {
      const scroller = getScroller();
      const prevY = scroller.scrollTop;
      // 冻结列表容器高度，避免布局变化导致的回弹（不再强制锁定滚动事件，减少“跳定位”感）
      const root = rootRef.current as HTMLElement | null;
      const prevMinH = root ? root.style.minHeight : '';
      if (root) root.style.minHeight = `${root.offsetHeight}px`;
      const { providerModelService } = await import('@/lib/provider/services/ProviderModelService');
      await providerModelService.fetchIfNeeded(provider.name, { force: true });
      const { modelRepository } = await import('@/lib/provider/ModelRepository');
      const latest = await modelRepository.get(provider.name);
      toast.success(translateProviderModelNotification('provider.models.refreshed'), { description: formatProviderModelCount(translateProviderModelNotification, latest?.length || 0) });
      // 轻量回到刷新前的大致位置（一次性），避免“来回拉扯”
      restoreScroll(scroller, prevY);
      setTimeout(() => {
        if (root) root.style.minHeight = prevMinH;
      }, 300);
    } catch (e:any) {
      toast.error(translateProviderModelNotification('provider.models.refreshFailed'), { description: e?.message || String(e) });
    }
  };

  // 载入策略覆盖，用于回显
  const modelIdsKey = modelsForDisplay.map((m) => m.name).join('\n');
  React.useEffect(() => {
    (async () => {
      try {
        const { specializedStorage } = await import('@/lib/storage');
        const map: Record<string, string | null> = {};
        for (const m of modelsForDisplay) {
          map[m.name] = await specializedStorage.models.getModelStrategy(provider.name, m.name);
        }
        setStrategyMap(map);
      } catch (e) { console.warn(e); }
    })();
    // modelsForDisplay 用 id 签名，避免同列表新数组引用导致整表重刷
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.name, modelIdsKey]);

  const renderItem = (model: ModelMetadata) => (
    <div key={model.name} className="flex items-center gap-2 w-full">
      {batchMode && isMultiStrategyProvider && (
        <Checkbox checked={!!checked[model.name]} onCheckedChange={()=>toggleChecked(model.name)} className="h-3.5 w-3.5" />
      )}
      <div className="flex-1 min-w-0">
      <ProviderModelItem
      providerName={provider.name}
      model={model}
      showApiKeyFields={showApiKeyFields}
      apiKeyValue={localModelApiKeys[model.name] || ''}
      setApiKeyValue={(v) => setLocalModelApiKeys(prev => ({ ...prev, [model.name]: v }))}
      onModelApiKeyChange={onModelApiKeyChange}
      onModelApiKeyBlur={onModelApiKeyBlur}
      onOpenParameters={onOpenParameters}
      showStrategyBadge={batchMode && isMultiStrategyProvider}
      strategy={strategyMap[model.name] || null}
      onStrategyChange={(s: string | null)=>setStrategyMap(prev => ({ ...prev, [model.name]: s }))}
      allowStrategyActions={!isOllama}
      allowDelete={!isOllama}
      onRename={async (modelName, nextLabelRaw) => {
        const nextLabel = (nextLabelRaw || '').trim();
        if (!nextLabel) { toast.error(translateProviderModelNotification('provider.models.nameRequired')); return; }
        const { modelRepository } = await import('@/lib/provider/ModelRepository');
        const { specializedStorage } = await import('@/lib/storage');
        const list = (await modelRepository.get(provider.name)) || [];
        const updated = list.map((m: any) => (m.name === modelName ? { ...m, label: nextLabel } : m));
        await modelRepository.save(provider.name, updated);
        await specializedStorage.models.setModelLabel(provider.name, modelName, nextLabel);
        toast.success(translateProviderModelNotification('provider.models.renamed'), { description: nextLabel });
      }}
      canDelete={(() => {
        const staticList = getStaticModels(provider.name) || getStaticModels((provider as any).aliases?.[0] || provider.name) || [];
        const isStatic = staticList.some((m: any) => m.id === model.name);
        return !isStatic;
      })()}
      onDelete={async () => {
        const { modelRepository } = await import('@/lib/provider/ModelRepository');
        const list = (await modelRepository.get(provider.name)) || [];
        const next = list.filter((m: any) => m.name !== model.name);
        await modelRepository.save(provider.name, next);
        toast.success(translateProviderModelNotification('provider.models.deleted'), { description: model.name });
      }}
    />
    </div>
    </div>
  );

  const [filterThinking, setFilterThinking] = React.useState(false);
  const [filterTools, setFilterTools] = React.useState(false);
  const [filterVision, setFilterVision] = React.useState(false);
  // 手动设过的视觉能力：筛选结果要和模型行上显示的一致。
  const [visionOverrides, setVisionOverrides] = React.useState<Record<string, boolean>>({});
  const [searchOpen, setSearchOpen] = React.useState(false);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const listContentRef = React.useRef<HTMLDivElement | null>(null);
  const searchVisible = searchOpen || !!modelSearch.trim();

  React.useEffect(() => {
    if (searchVisible) searchRef.current?.focus();
  }, [searchVisible]);

  React.useEffect(() => {
    let alive = true;
    const load = () => {
      void Promise.all(
        modelsForDisplay.map(async (m) => {
          const overrides = await getModelCapabilityOverrides(provider.name, m.name);
          return [m.name, overrides.vision] as const;
        }),
      ).then((entries) => {
        if (!alive) return;
        const next: Record<string, boolean> = {};
        for (const [name, vision] of entries) if (vision !== undefined) next[name] = vision;
        setVisionOverrides(next);
      });
    };
    load();
    const unsubscribe = onModelCapabilitiesChanged((detail) => {
      if (detail.providerName === provider.name) load();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [provider.name, modelsForDisplay]);

  // —— 归类 ——
  const SERIES_ORDER = [
    'Gemini', 'GPT', 'DeepSeek', 'Qwen', 'Grok', 'Claude', 'LLaMA', 'Mistral', 'GLM', 'Gemma', 'Kimi', 'Moonshot', 'Yi'
  ] as const;
  type Series = typeof SERIES_ORDER[number] | 'uncategorized';

  const detectSeries = (model: ModelMetadata): Series => {
    const s = `${model?.name || ''} ${model?.label || ''}`.toLowerCase();

    // 更宽松的匹配，允许匹配到更多变体
    if (s.includes('gemini')) return 'Gemini';
    if (s.includes('gpt') || s.includes('openai')) return 'GPT';
    if (s.includes('deepseek')) return 'DeepSeek';
    if (s.includes('qwen')) return 'Qwen';
    if (s.includes('grok')) return 'Grok';
    if (s.includes('claude') || s.includes('anthropic')) return 'Claude';
    if (
      s.includes('llama') ||
      s.includes('llama2') ||
      s.includes('llama-2') ||
      s.includes('llama3') ||
      s.includes('llama-3')
    ) return 'LLaMA';
    if (s.includes('mistral') || s.includes('mixtral') || s.includes('pixtral') || s.includes('codestral')) return 'Mistral';
    if (s.includes('glm') || s.includes('chatglm')) return 'GLM';
    if (
      s.includes('gemma') ||
      s.includes('gemma2') // 支持 gemma2-9b-it 这类
    ) return 'Gemma';
    if (s.includes('kimi')) return 'Kimi';
    if (s.includes('moonshot')) return 'Moonshot';
    if (s.includes('yi')) return 'Yi';
    return 'uncategorized';
  };

  const filtered = modelsForDisplay.filter((m) => {
    const textOk = (m.label || m.name || '').toLowerCase().includes(modelSearch.toLowerCase());
    if (!textOk) return false;
    if (!filterThinking && !filterTools && !filterVision) return true;
    const caps = getModelCapabilities(m.name);
    if (filterThinking && !caps.supportsThinking) return false;
    if (filterTools && !caps.supportsFunctionCalling) return false;
    if (filterVision && !(visionOverrides[m.name] ?? caps.supportsVision)) return false;
    return true;
  }).sort(compareModels);

  const total = filtered.length;
  const listPage = useModelListPage(filtered, `${provider.name}|${modelSearch}|${filterThinking}|${filterTools}|${filterVision}`, {
    rootRef,
    contentRef: listContentRef,
    rowHeight: 36,
    // 28px 分组标题 + 16px 底部留白，避免最后一条贴边
    spare: 44,
  });
  const pageItems = listPage.pageItems;

  const groups = new Map<Series, ModelMetadata[]>();
  for (const x of pageItems) {
    const series = detectSeries(x);
    if (!groups.has(series)) groups.set(series, []);
    groups.get(series)!.push(x);
  }
  const orderedSeries: Series[] = [...SERIES_ORDER, 'uncategorized'];

  return (
    <div ref={rootRef} className="flex flex-col flex-1 min-h-0 h-full overflow-hidden gap-2">
      <div className="flex items-center gap-2 shrink-0 min-h-8">
        <h3 className="text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400 shrink-0">{t('provider.models.title')}</h3>
        {modelsForDisplay.length > 0 && (
          <div className="flex items-center gap-1.5 shrink-0">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                className="w-6 h-6 flex items-center justify-center rounded-md disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 transition-colors"
                disabled={listPage.page <= 1}
                onClick={() => listPage.setPage((p) => Math.max(1, p - 1))}
                title={t('provider.models.previousPage')}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-0.5 h-6 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400 min-w-[36px] tabular-nums">
                {listPage.page} / {listPage.totalPages}
              </span>
              <button
                type="button"
                className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                disabled={listPage.page >= listPage.totalPages}
                onClick={() => listPage.setPage((p) => Math.min(listPage.totalPages, p + 1))}
                title={t('provider.models.nextPage')}
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums whitespace-nowrap">
              {formatProviderModelCount(t, total)}
            </span>
            {batchMode && isMultiStrategyProvider && (
              (() => {
                const ids = pageItems.map((x) => x.name);
                const allChecked = ids.length > 0 && ids.every((id) => !!checked[id]);
                const anyChecked = ids.some((id) => !!checked[id]);
                const label = allChecked ? t('provider.models.unselectPage') : (anyChecked ? t('provider.models.invertPageSelection') : t('provider.models.selectPage'));
                return (
                  <button
                    type="button"
                    className="px-1.5 h-6 text-[11px] rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 transition-colors"
                    onClick={() => {
                      if (allChecked) { setAll(ids, false); return; }
                      setChecked((prev) => {
                        const next: Record<string, boolean> = { ...prev };
                        for (const id of ids) next[id] = !prev[id];
                        return next;
                      });
                    }}
                  >
                    {label}
                  </button>
                );
              })()
            )}
          </div>
        )}
        {searchVisible && (
          <div className="relative flex-1 min-w-[8rem] max-w-xs">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 pointer-events-none" />
            <input
              ref={searchRef}
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (modelSearch) setModelSearch("");
                  else setSearchOpen(false);
                }
              }}
              placeholder={t('provider.models.filter')}
              className="w-full h-8 pl-7 pr-7 text-sm rounded-lg border border-slate-200/80 dark:border-slate-700/70 bg-slate-50/80 dark:bg-slate-800/50 focus:outline-none focus:ring-2 focus:ring-blue-500/15 focus:border-blue-400/50"
            />
            <button
              type="button"
              className="absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center text-slate-400 hover:text-slate-600 rounded-md"
              title={t('provider.models.closeSearch')}
              onClick={() => {
                setModelSearch("");
                setSearchOpen(false);
              }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-0.5" data-model-tools>
          {modelsForDisplay.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (searchVisible && !modelSearch.trim()) setSearchOpen(false);
                  else setSearchOpen(true);
                }}
                className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${searchVisible ? "bg-slate-200/70 text-slate-700 dark:bg-white/10 dark:text-slate-200" : "text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"}`}
                title={t('provider.models.filter')}
              >
                <Search className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setFilterThinking((v) => !v)}
                className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${filterThinking ? "bg-slate-200/70 text-slate-700 dark:bg-white/10 dark:text-slate-200" : "text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"}`}
                title={t('provider.models.filterReasoning')}
              >
                <Brain className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setFilterTools((v) => !v)}
                className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${filterTools ? "bg-slate-200/70 text-slate-700 dark:bg-white/10 dark:text-slate-200" : "text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"}`}
                title={t('provider.models.filterTools')}
              >
                <Workflow className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setFilterVision((v) => !v)}
                className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors ${filterVision ? "bg-slate-200/70 text-slate-700 dark:bg-white/10 dark:text-slate-200" : "text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"}`}
                title={t('provider.models.filterVision')}
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            className="h-8 w-8 flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            onClick={refreshModels}
            title={t('provider.models.refresh')}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          {isMultiStrategyProvider && modelsForDisplay.length > 0 && (
            <Button
              variant="outline"
              className="h-8 px-2.5 text-xs rounded-lg"
              onClick={() => setBatchMode((v) => !v)}
            >
              {batchMode ? t('provider.models.exitBatch') : t('provider.models.batch')}
            </Button>
          )}
          {!batchMode && !isOllama && (
            <ProviderAddModelDialog providerName={provider.name} onAdded={() => setModelSearch("")} />
          )}
          {isMultiStrategyProvider && batchMode && (
            <>
              <Select value={batchStrategy} onValueChange={(v:any)=>{ if (v === '__clear__') { const anyChecked = Object.values(checked).some(Boolean); if (anyChecked) { void clearBatch(); } return; } if (v === '__auto__') { void applyAutoInfer(); return; } setBatchStrategy(v); const anyChecked = Object.values(checked).some(Boolean); if (anyChecked) { void applyBatch(v); } }}>
                <SelectTrigger className="w-32 h-8 text-[10px] rounded-md border-slate-200/70 dark:border-slate-700/70"><SelectValue placeholder={t('provider.models.chooseStrategy')}/></SelectTrigger>
                <SelectContent className="rounded-md min-w-[140px]">
                  <SelectItem value="__auto__" className="text-[11px] py-1.5">{t('provider.models.inferStrategy')}</SelectItem>
                  <SelectItem value="openai-compatible" className="text-[11px] py-1.5">OpenAI Compatible</SelectItem>
                  <SelectItem value="openai-responses" className="text-[11px] py-1.5">OpenAI Responses</SelectItem>
                  <SelectItem value="openai" className="text-[11px] py-1.5">OpenAI Strict</SelectItem>
                  <SelectItem value="anthropic" className="text-[11px] py-1.5">Anthropic</SelectItem>
                  <SelectItem value="gemini" className="text-[11px] py-1.5">Gemini</SelectItem>
                  <SelectItem value="deepseek" className="text-[11px] py-1.5">DeepSeek</SelectItem>
                  <SelectItem value="__clear__" className="text-[11px] py-1.5 text-red-600">{t('provider.models.clearOverrides')}</SelectItem>
                </SelectContent>
              </Select>
              <Button variant="outline" className="h-8 px-1.5 text-[10px] rounded-md" onClick={() => applyBatch()}>{t('provider.models.apply')}</Button>
              <Button variant="secondary" className="h-8 px-1.5 text-[10px] rounded-md border-slate-200/70 dark:border-slate-700/70 transition-colors" onClick={clearBatch}>{t('provider.models.clear')}</Button>
              <Button
                variant="ghost"
                className="h-8 px-1.5 text-[10px] rounded-md transition-colors"
                onClick={() => {
                  const ids = modelsForDisplay.map(m => m.name);
                  const allChecked = ids.every(id => !!checked[id]);
                  const anyChecked = ids.some(id => !!checked[id]);
                  if (allChecked) {
                    setChecked(prev => {
                      const next = { ...prev } as Record<string, boolean>;
                      ids.forEach(id => { next[id] = false; });
                      return next;
                    });
                  } else if (!anyChecked) {
                    setAll(ids, true);
                  } else {
                    setChecked(prev => {
                      const next = { ...prev } as Record<string, boolean>;
                      ids.forEach(id => { next[id] = !prev[id]; });
                      return next;
                    });
                  }
                }}
              >
                {t('provider.models.selectAll')}
              </Button>
            </>
          )}
        </div>
      </div>

      <div ref={listPage.containerRef} className="flex-1 min-h-0 overflow-hidden pb-4">
        {modelsForDisplay && modelsForDisplay.length > 0 ? (
          total === 0 ? (
            <div className="px-1 py-10 text-center">
              <p className="text-xs text-slate-400 dark:text-slate-500">{t('provider.models.noMatches')}</p>
            </div>
          ) : (
            <div ref={listContentRef} className="space-y-2">
              {orderedSeries.map((series) => {
                const list = groups.get(series) || [];
                if (list.length === 0) return null;
                return (
                  <div key={series}>
                    <div className="flex items-center justify-between px-1 pb-0.5">
                      <div className="text-xs font-medium text-slate-400 dark:text-slate-500">{series === 'uncategorized' ? t('provider.models.uncategorized') : series}</div>
                      {batchMode && isMultiStrategyProvider ? (
                        (() => {
                          const groupIds = list.map((x) => x.name);
                          const allChecked = groupIds.every((id) => !!checked[id]);
                          const next = !allChecked;
                          return (
                            <button
                              type="button"
                              className="text-[11px] px-1.5 py-0.5 rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                              onClick={() => setAll(groupIds, next)}
                            >
                              {allChecked ? t('provider.models.deselectAll') : t('provider.models.selectAll')}
                            </button>
                          );
                        })()
                      ) : null}
                    </div>
                    <div className="space-y-0.5">
                      {[...list].sort(compareModels).map(renderItem)}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div className="px-1 py-10 text-center">
            <p className="text-xs text-slate-400 dark:text-slate-500">
              {provider.displayStatus === "NO_KEY"
                ? t('provider.models.emptyNeedsKey')
                : t('provider.models.empty')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

