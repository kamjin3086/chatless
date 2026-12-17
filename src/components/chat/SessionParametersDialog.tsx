'use client';

import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  RotateCcw,
  Settings,
  Check,
  HelpCircle,
  Plus,
  X,
  Search,
  Star,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ModelParametersService } from '@/lib/model-parameters';
import type { ModelParameters } from '@/types/model-params';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_FLAG_BY_VALUE,
  MODEL_PARAMETER_LIMITS,
} from '@/types/model-params';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { usePromptStore } from '@/store/promptStore';
import { useChatStore } from '@/store/chatStore';
import { toast } from '@/components/ui/sonner';
import {
  resolveProviderConfig,
  type ProviderFieldSupport,
} from '@/lib/llm/provider-field-support';
import {
  activeThinkingCarrier,
  supportedThinkingLevels,
  type ThinkingLevel,
} from '@/lib/llm/thinkingLevels';
import {
  readSessionThinkingChoice,
  withSessionThinkingChoice,
  type SessionThinkingChoice,
} from '@/lib/chat/sessionParameterMerge';
import { mergeSessionParameterOptions } from '@/lib/chat/sendParameterMerge';
import { useTranslation } from '@/i18n/useTranslation';
import type { TranslationKey } from '@/i18n/types';

interface SessionParametersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerName: string;
  modelId: string;
  modelLabel?: string;
  conversationId: string; // 会话ID
  onParametersChange: (parameters: ModelParameters) => void;
  currentParameters?: ModelParameters;
}

export function SessionParametersDialog({
  open,
  onOpenChange,
  providerName,
  modelId,
  modelLabel,
  conversationId,
  onParametersChange,
  currentParameters,
}: SessionParametersDialogProps) {
  // 自定义参数类型
  interface CustomParameter {
    key: string;
    value: string;
    asString: boolean; // 是否强制作为字符串处理
  }

  const [parameters, setParameters] = useState<ModelParameters>(
    DEFAULT_MODEL_PARAMETERS,
  );
  const t = useTranslation();
  const [stopSequences, setStopSequences] = useState<string[]>([]);
  const [customParameters, setCustomParameters] = useState<CustomParameter[]>(
    [],
  );
  const [modelInheritedParameters, setModelInheritedParameters] = useState<
    CustomParameter[]
  >([]); // 仅展示用途
  const [modelParamsState, setModelParamsState] =
    useState<ModelParameters | null>(null);
  // What this conversation may choose. An unverified model gets the generic tiers - they
  // are sent through reasoning_effort and labelled as unverified, not hidden. A model
  // that declares its carrier (#128) offers the tiers that carrier can express; the
  // declaration is read from the model's bag, because a session cannot override it.
  const declaredCarrier = activeThinkingCarrier(
    providerName,
    modelId,
    modelParamsState?.advancedOptions?.thinkingCarrier,
  );
  const thinkingTiers = supportedThinkingLevels(
    providerName,
    modelId,
    declaredCarrier,
  );
  const thinkingChoice = readSessionThinkingChoice(parameters);
  const thinkingOptions: ThinkingLevel[] =
    thinkingChoice !== 'inherit' &&
    thinkingChoice !== 'suppress' &&
    !thinkingTiers.includes(thinkingChoice)
      ? [thinkingChoice, ...thinkingTiers]
      : thinkingTiers;
  const levelLabel = (level: ThinkingLevel) => {
    if (declaredCarrier?.field === 'enable_thinking') {
      if (level === 'off') return t('thinkingCarrier.off');
      if (level === 'medium') return t('thinkingCarrier.on');
    }
    return t(`thinkingLevel.${level}` as TranslationKey);
  };
  const [parameterSource, setParameterSource] = useState<
    'default' | 'model' | 'session'
  >('default');
  const [_hasChanges, setHasChanges] = useState(false);
  const [previewJson, setPreviewJson] = useState<string>('{}');

  // Provider字段支持信息
  const [providerSupport, setProviderSupport] = useState<ProviderFieldSupport>(
    () => resolveProviderConfig(providerName).config.support,
  );

  // 更新Provider字段支持信息
  useEffect(() => {
    if (providerName) {
      setProviderSupport(resolveProviderConfig(providerName).config.support);
    }
  }, [providerName]);

  // —— 提示词 Tab 相关 ——
  const [activeTab, setActiveTab] = useState<'prompt' | 'params'>('prompt');
  const NONE_VALUE = '__none__';
  const CUSTOM_VALUE = '__custom__';
  const prompts = usePromptStore((s) => s.prompts);
  const createPrompt = usePromptStore((s) => s.createPrompt as any);
  const updatePrompt = usePromptStore((s) => s.updatePrompt as any);
  const updateConversation = useChatStore((s) => s.updateConversation);
  const [systemPromptText, setSystemPromptText] = useState<string>('');
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(
    CUSTOM_VALUE,
  );
  const [promptName, setPromptName] = useState<string>('');
  const [nameInvalid, setNameInvalid] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showFavoritesOnly, setShowFavoritesOnly] = useState<boolean>(false);

  const sortedPrompts = (prompts || [])
    .slice()
    .sort((a: any, b: any) => (b?.stats?.uses || 0) - (a?.stats?.uses || 0));

  const filteredPrompts = sortedPrompts.filter((p: any) => {
    const matchesSearch =
      !searchQuery ||
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.content || '').toLowerCase().includes(searchQuery.toLowerCase());
    const matchesFavorite = !showFavoritesOnly || p.isFavorite;
    return matchesSearch && matchesFavorite;
  });

  // 打开时尝试回填当前会话已应用的系统提示词
  useEffect(() => {
    if (!open || !conversationId) return;
    try {
      const conv = useChatStore
        .getState()
        .conversations.find((c) => c.id === conversationId);
      const applied = conv?.system_prompt_applied;
      if (applied?.promptId) {
        const p = (usePromptStore.getState().prompts || []).find(
          (pp) => pp.id === applied.promptId,
        );
        if (p) {
          setSelectedPromptId(p.id);
          setSystemPromptText(p.content || '');
          setPromptName(p.name || '');
        } else {
          setSelectedPromptId(CUSTOM_VALUE);
          setSystemPromptText('');
          setPromptName('');
        }
      } else {
        setSelectedPromptId(CUSTOM_VALUE);
        setSystemPromptText('');
        setPromptName('');
      }
    } catch {
      setSystemPromptText('');
    }
  }, [open, conversationId]);

  // 备用：自动命名保存（当前未直接使用，保留供其他入口复用）
  const _savePromptFromText = () => {
    const text = (systemPromptText || '').trim();
    if (!text) {
      toast.error(t('settings.sessionParameters.toast.enterPrompt'));
      return;
    }
    const firstLine = text.split('\n')[0] || '';
    const name =
      (firstLine.slice(0, 24) ||
        t('settings.sessionParameters.defaultPromptName')) +
      ' · ' +
      new Date().toLocaleTimeString();
    try {
      const id = createPrompt({
        name,
        description: t('settings.sessionParameters.promptSavedDescription'),
        content: text,
        tags: ['system'],
      });
      toast.success(t('settings.sessionParameters.toast.savedToPrompts'));
      return id as string;
    } catch {
      toast.error(t('settings.sessionParameters.toast.savePromptFailed'));
      return undefined;
    }
  };

  const savePromptFromTextWithName = (name: string) => {
    const text = (systemPromptText || '').trim();
    if (!text) {
      toast.error(t('settings.sessionParameters.toast.enterPrompt'));
      return;
    }
    try {
      const id = createPrompt({
        name,
        description: t('settings.sessionParameters.promptSavedDescription'),
        content: text,
        tags: ['system'],
      });
      toast.success(t('settings.sessionParameters.toast.savedToPrompts'));
      return id as string;
    } catch {
      toast.error(t('settings.sessionParameters.toast.savePromptFailed'));
      return undefined;
    }
  };

  const applyPromptIdToConversation = (pid: string) => {
    if (!conversationId || !pid) return;
    try {
      updateConversation(conversationId, {
        system_prompt_applied: { promptId: pid, mode: 'permanent' } as any,
      });
      toast.success(
        t('settings.sessionParameters.toast.appliedToConversation'),
      );
    } catch {
      toast.error(t('settings.sessionParameters.toast.applyPromptFailed'));
    }
  };

  // 仅当点击按钮时才应用（不在列表点击时自动应用）
  const handleSaveAndApply = () => {
    if (selectedPromptId === NONE_VALUE) {
      try {
        updateConversation(conversationId, {
          system_prompt_applied: null,
        } as any);
        toast.success(t('settings.sessionParameters.toast.clearedPrompt'));
      } catch {
        /* noop */
      }
      return;
    }

    if (!promptName.trim()) {
      setNameInvalid(true);
      toast.error(t('settings.sessionParameters.toast.enterPromptName'));
      return;
    }

    const current = (prompts || []).find(
      (p: any) => p.id === selectedPromptId || false,
    );
    if (
      current &&
      (current.content !== systemPromptText || current.name !== promptName)
    ) {
      const overwrite = confirm(
        t('settings.sessionParameters.confirmOverwrite'),
      );
      if (overwrite) {
        try {
          updatePrompt(current.id, {
            name: promptName.trim(),
            content: systemPromptText,
          });
          setSelectedPromptId(current.id);
          toast.success(t('settings.sessionParameters.toast.overwrotePrompt'));
          applyPromptIdToConversation(current.id);
        } catch {
          toast.error(t('settings.sessionParameters.toast.overwriteFailed'));
        }
      } else {
        const id = savePromptFromTextWithName(promptName.trim());
        if (id) {
          setSelectedPromptId(id);
          applyPromptIdToConversation(id);
        }
      }
      return;
    }

    if (!current) {
      const id = savePromptFromTextWithName(promptName.trim());
      if (id) {
        setSelectedPromptId(id);
        applyPromptIdToConversation(id);
      }
      return;
    }

    applyPromptIdToConversation(current.id);
  };

  // 保存按钮的“覆盖或新建”逻辑
  // 旧的合并逻辑已被 handleSaveAndApply 收敛；保留空函数以兼容引用
  const _saveWithMergeStrategy = () => {
    /* deprecated */
  };

  // 检查参数是否有变更
  const checkForChanges = (currentParams: ModelParameters) => {
    let baseParams: ModelParameters;

    // 根据参数来源确定基准参数
    switch (parameterSource) {
      case 'session':
        // 会话参数：与当前会话参数比较（即没有变化）
        baseParams = currentParams;
        break;
      case 'model':
        // 模型参数：与模型默认参数比较
        ModelParametersService.getModelParameters(providerName, modelId)
          .then((modelParams) => {
            if (modelParams) {
              const hasParameterChanges =
                currentParams.temperature !== modelParams.temperature ||
                currentParams.maxTokens !== modelParams.maxTokens ||
                currentParams.topP !== modelParams.topP ||
                currentParams.frequencyPenalty !==
                  modelParams.frequencyPenalty ||
                currentParams.presencePenalty !== modelParams.presencePenalty ||
                (currentParams as any).thinking !==
                  (modelParams as any).thinking ||
                (currentParams as any).streaming !==
                  (modelParams as any).streaming ||
                JSON.stringify(currentParams.stopSequences || []) !==
                  JSON.stringify(modelParams.stopSequences || []);
              setHasChanges(hasParameterChanges);
            } else {
              setHasChanges(false);
            }
          })
          .catch(() => setHasChanges(false));
        return; // 异步处理，直接返回
      case 'default':
      default:
        // 系统默认参数：与系统默认参数比较
        baseParams = DEFAULT_MODEL_PARAMETERS;
        break;
    }

    // 同步比较
    const hasParameterChanges =
      currentParams.temperature !== baseParams.temperature ||
      currentParams.maxTokens !== baseParams.maxTokens ||
      currentParams.topP !== baseParams.topP ||
      currentParams.frequencyPenalty !== baseParams.frequencyPenalty ||
      currentParams.presencePenalty !== baseParams.presencePenalty ||
      (currentParams as any).thinking !== (baseParams as any).thinking ||
      (currentParams as any).streaming !== (baseParams as any).streaming ||
      JSON.stringify(currentParams.stopSequences || []) !==
        JSON.stringify(baseParams.stopSequences || []);

    setHasChanges(hasParameterChanges);
  };

  // 监听参数变更
  useEffect(() => {
    checkForChanges(parameters);
  }, [parameters, stopSequences]);

  // 加载参数
  useEffect(() => {
    if (open && conversationId) {
      loadParameters();
    }
  }, [open, providerName, modelId, conversationId, currentParameters]);

  // 计算百分比工具
  const calcPercent = (value: number, min: number, max: number) => {
    if (max === min) return 0;
    return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  };

  // 智能类型转换
  const convertValue = (value: string, asString: boolean = false): any => {
    if (asString) return value;

    // 尝试转换为数字
    const numValue = parseFloat(value);
    if (!isNaN(numValue) && isFinite(numValue) && value.trim() !== '') {
      return numValue;
    }

    // 尝试转换为布尔值
    const lowerValue = value.toLowerCase().trim();
    if (lowerValue === 'true') return true;
    if (lowerValue === 'false') return false;

    // 默认为字符串
    return value;
  };

  // 生成预览JSON。The same two conversions the send path runs: a strict model bag,
  // then this conversation's patch, with the shared "switch this off" table on top.
  const generatePreviewJson = () => {
    const custom: Record<string, any> = {};
    customParameters.forEach((param) => {
      if (param.key && param.value !== '') {
        custom[param.key] = convertValue(param.value, param.asString);
      }
    });

    const sessionPatch = {
      ...parameters,
      stopSequences,
      advancedOptions: {
        ...((parameters as any).advancedOptions || {}),
        ...custom,
      },
    };

    const merged = modelParamsState
      ? mergeSessionParameterOptions(modelParamsState, sessionPatch)
      : ModelParametersService.convertToChatOptions(sessionPatch, 'session');
    return JSON.stringify(merged, null, 2);
  };

  // 更新预览JSON
  useEffect(() => {
    setPreviewJson(generatePreviewJson());
  }, [parameters, stopSequences, customParameters]);

  const loadParameters = async () => {
    try {
      // 优先级：当前会话参数 > 已保存的会话参数 > 模型默认参数 > 系统默认参数
      if (currentParameters) {
        setParameters(currentParameters);
        setStopSequences(currentParameters.stopSequences || []);
        setParameterSource('session');
        // 加载模型参数用于继承展示与预览合成
        const mp = await ModelParametersService.getModelParameters(
          providerName,
          modelId,
        );
        setModelParamsState(mp);
        // 计算未被会话覆盖的模型自定义参数
        const sessionAdv = currentParameters.advancedOptions || {};
        const inherited: CustomParameter[] = [];
        if (mp.advancedOptions && typeof mp.advancedOptions === 'object') {
          Object.entries(mp.advancedOptions).forEach(([key, value]) => {
            if (!(key in (sessionAdv as any))) {
              inherited.push({
                key,
                value: String(value),
                asString: typeof value === 'string',
              });
            }
          });
        }
        setModelInheritedParameters(inherited);
      } else {
        // 尝试加载已保存的会话参数
        const sessionParams =
          await ModelParametersService.getSessionParameters(conversationId);
        if (sessionParams) {
          setParameters(sessionParams);
          setStopSequences(sessionParams.stopSequences || []);
          setParameterSource('session');
          // 恢复自定义参数
          if (
            sessionParams.advancedOptions &&
            typeof sessionParams.advancedOptions === 'object'
          ) {
            const customParams: CustomParameter[] = [];
            Object.entries(sessionParams.advancedOptions).forEach(
              ([key, value]) => {
                // 检查是否应该强制作为字符串处理（如果是字符串且看起来像数字或布尔值）
                const stringValue = String(value);
                let asString = false;
                if (typeof value === 'string') {
                  const numValue = parseFloat(stringValue);
                  const isNumeric =
                    !isNaN(numValue) &&
                    isFinite(numValue) &&
                    stringValue.trim() !== '';
                  const isBoolean =
                    stringValue.toLowerCase() === 'true' ||
                    stringValue.toLowerCase() === 'false';
                  // 如果字符串看起来像数字或布尔值但被保存为字符串，标记为asString
                  asString = isNumeric || isBoolean;
                }
                customParams.push({ key, value: stringValue, asString });
              },
            );
            setCustomParameters(customParams);
          }
          const mp = await ModelParametersService.getModelParameters(
            providerName,
            modelId,
          );
          setModelParamsState(mp);
          // 仅作为未覆盖提示
          const inherited: CustomParameter[] = [];
          const sessionKeys = new Set(
            Object.keys(sessionParams.advancedOptions || {}),
          );
          if (mp.advancedOptions && typeof mp.advancedOptions === 'object') {
            Object.entries(mp.advancedOptions).forEach(([key, value]) => {
              if (!sessionKeys.has(key))
                inherited.push({
                  key,
                  value: String(value),
                  asString: typeof value === 'string',
                });
            });
          }
          setModelInheritedParameters(inherited);
        } else {
          // 尝试加载模型默认参数
          const modelParams = await ModelParametersService.getModelParameters(
            providerName,
            modelId,
          );
          if (modelParams && modelParams !== DEFAULT_MODEL_PARAMETERS) {
            setParameters(modelParams);
            setStopSequences(modelParams.stopSequences || []);
            setParameterSource('model');
            setModelParamsState(modelParams);
            // 自定义参数不直接写入，以避免无意中“覆盖”继承；展示为“继承自模型”的候选
            const inherited: CustomParameter[] = [];
            if (
              modelParams.advancedOptions &&
              typeof modelParams.advancedOptions === 'object'
            ) {
              Object.entries(modelParams.advancedOptions).forEach(
                ([key, value]) => {
                  inherited.push({
                    key,
                    value: String(value),
                    asString: typeof value === 'string',
                  });
                },
              );
            }
            setModelInheritedParameters(inherited);
          } else {
            setParameters(DEFAULT_MODEL_PARAMETERS);
            setStopSequences([]);
            setParameterSource('default');
            setModelParamsState(null);
            setModelInheritedParameters([]);
          }
        }
      }
    } catch (error) {
      console.error('加载参数失败:', error);
      setParameters(DEFAULT_MODEL_PARAMETERS);
      setStopSequences([]);
      setParameterSource('default');
      setModelParamsState(null);
      setModelInheritedParameters([]);
    }
  };

  // 即时应用参数（不关闭对话框）
  const handleApplyImmediate = async (params: ModelParameters) => {
    try {
      // 处理自定义参数
      const customOptions: Record<string, any> = {};
      customParameters.forEach((param) => {
        if (param.key && param.value !== '') {
          customOptions[param.key] = convertValue(param.value, param.asString);
        }
      });

      const sessionParams = {
        ...params,
        stopSequences,
        advancedOptions: customOptions,
      };

      // 保存会话参数到存储
      await ModelParametersService.setSessionParameters(
        conversationId,
        sessionParams,
      );

      // 通知父组件参数变更
      onParametersChange(sessionParams);
    } catch (error) {
      console.error('应用会话参数失败:', error);
    }
  };

  // 辅助函数：更新参数并即时应用
  const updateParameter = (key: string, value: any) => {
    const newParams = { ...parameters, [key]: value };
    setParameters(newParams);
    handleApplyImmediate(newParams);
  };

  const flagFor = (key: keyof ModelParameters) => MODEL_FLAG_BY_VALUE[key];

  /**
   * A slider or number field is a value the user chose: turning the value must also turn
   * the switch explicit, otherwise a session value equal to the default would be read as
   * "no opinion" and dropped while the control looks on.
   */
  const applyNumber = (
    key: keyof ModelParameters,
    raw: string,
    integer = false,
  ) => {
    const value = integer ? parseInt(raw, 10) || 0 : parseFloat(raw) || 0;
    const flag = flagFor(key);
    const next = Object.assign({}, parameters, { [key]: value });
    if (flag) Object.assign(next, { [flag]: true });
    setParameters(next);
    handleApplyImmediate(next);
  };

  const handleResetToModelDefault = async () => {
    try {
      const modelParams = await ModelParametersService.getModelParameters(
        providerName,
        modelId,
      );
      if (modelParams) {
        setParameters(modelParams);
        setStopSequences(modelParams.stopSequences || []);
        setParameterSource('model');
      } else {
        setParameters(DEFAULT_MODEL_PARAMETERS);
        setStopSequences([]);
        setParameterSource('default');
      }
    } catch (error) {
      console.error('重置到模型默认参数失败:', error);
      setParameters(DEFAULT_MODEL_PARAMETERS);
      setStopSequences([]);
      setParameterSource('default');
    }
  };

  const handleResetToSystemDefault = () => {
    setParameters(DEFAULT_MODEL_PARAMETERS);
    setStopSequences([]);
    setParameterSource('default');
  };

  const _handleClearSessionParameters = async () => {
    try {
      // 清除会话参数
      await ModelParametersService.removeSessionParameters(conversationId);

      // 清理为“完全不下发”的视觉状态：关闭所有开关，值显示为系统默认，仅作参考
      setParameters({
        ...DEFAULT_MODEL_PARAMETERS,
        enableTemperature: false,
        enableMaxTokens: false,
        enableTopP: false,
        enableFrequencyPenalty: false,
        enablePresencePenalty: false,
        enableStopSequences: false,
      } as any);
      setStopSequences([]);
      setParameterSource('default');
    } catch (error) {
      console.error('清除会话参数失败:', error);
      setParameters(DEFAULT_MODEL_PARAMETERS);
      setStopSequences([]);
      setParameterSource('default');
    }
  };

  // 自定义参数处理
  const addCustomParameter = () => {
    setCustomParameters((prev) => [
      ...prev,
      { key: '', value: '', asString: false },
    ]);
  };

  // 将“继承自模型”的某项添加为会话覆盖
  const adoptInheritedParameter = (p: CustomParameter) => {
    setCustomParameters((prev) => {
      if (prev.some((x) => x.key === p.key)) return prev;
      return [...prev, { ...p }];
    });
    // 添加后从“继承提示”中移除该项
    setModelInheritedParameters((prev) => prev.filter((x) => x.key !== p.key));
  };

  const removeCustomParameter = (index: number) => {
    setCustomParameters((prev) => prev.filter((_, i) => i !== index));
  };

  const updateCustomParameter = (
    index: number,
    field: keyof CustomParameter,
    value: string | boolean,
  ) => {
    setCustomParameters((prev) =>
      prev.map((param, i) =>
        i === index ? { ...param, [field]: value } : param,
      ),
    );
  };

  const getParameterSourceText = () => {
    switch (parameterSource) {
      case 'session':
        return t('settings.sessionParameters.source.session');
      case 'model':
        return t('settings.sessionParameters.source.model');
      case 'default':
        return t('settings.sessionParameters.source.default');
    }
  };

  const getParameterSourceColor = () => {
    switch (parameterSource) {
      case 'session':
        return 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-300';
      case 'model':
        return 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-300';
      case 'default':
        return 'bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
    }
  };

  // 旧的参数滑条已不再使用

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl w-[85vw] p-0 overflow-hidden bg-white dark:bg-slate-900 border-0 shadow-xl">
        {/* Header - 紧凑精致 */}
        <DialogHeader className="px-5 py-3 border-b border-slate-100 dark:border-slate-800/60">
          <div className="flex items-center gap-3">
            <div className="p-1.5 bg-slate-100 dark:bg-slate-800 rounded-md">
              <Settings className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <DialogTitle className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {t('settings.sessionParameters.title')}
                </DialogTitle>
                <span className="text-xs text-blue-600 dark:text-blue-400 font-medium">
                  {modelLabel || modelId}
                </span>
                <span
                  className={cn(
                    'text-[10px] px-1.5 py-0.5 rounded-md',
                    getParameterSourceColor(),
                  )}
                >
                  {getParameterSourceText()}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                {t('settings.sessionParameters.hintPrefix')}
                <span className="font-medium">
                  {t('settings.sessionParameters.hintEmphasis')}
                </span>
                {t('settings.sessionParameters.hintSuffix')}
              </p>
            </div>
          </div>
        </DialogHeader>

        {/* Content with Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)}>
          <div className="px-5 pt-2">
            <TabsList className="h-8 p-0.5 bg-slate-100/80 dark:bg-slate-800/60 rounded-md">
              <TabsTrigger
                value="prompt"
                className="px-4 py-1 text-xs rounded-md data-[state=active]:bg-white dark:data-[state=active]:bg-slate-700 data-[state=active]:shadow-sm"
              >
                {t('settings.sessionParameters.tabPrompt')}
              </TabsTrigger>
              <TabsTrigger
                value="params"
                className="px-4 py-1 text-xs rounded-md data-[state=active]:bg-white dark:data-[state=active]:bg-slate-700 data-[state=active]:shadow-sm"
              >
                {t('settings.sessionParameters.tabParams')}
              </TabsTrigger>
            </TabsList>
          </div>

          {/* 提示词页：左侧侧边栏 + 右侧编辑区 */}
          <TabsContent value="prompt" className="mt-0">
            <div className="px-5 pb-4 h-[60vh] flex gap-4">
              {/* Sidebar - 更精致 */}
              <div className="w-64 shrink-0 h-full border border-slate-200/60 dark:border-slate-700/40 rounded-lg overflow-hidden flex flex-col bg-slate-50/30 dark:bg-slate-800/20">
                {/* 搜索和筛选 */}
                <div className="p-2.5 border-b border-slate-200/60 dark:border-slate-700/40 space-y-2">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                    <Input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t(
                        'settings.sessionParameters.searchPlaceholder',
                      )}
                      className="pl-8 h-7 text-xs bg-white dark:bg-slate-800 border-slate-200/60 dark:border-slate-700/40 rounded-md"
                    />
                  </div>
                  <button
                    onClick={() => setShowFavoritesOnly(!showFavoritesOnly)}
                    className={cn(
                      'w-full flex items-center justify-center gap-1.5 px-2 py-1 text-[11px] rounded-md transition-colors',
                      showFavoritesOnly
                        ? 'bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400'
                        : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700/40',
                    )}
                  >
                    <Star
                      className={cn(
                        'w-3 h-3',
                        showFavoritesOnly && 'fill-amber-500',
                      )}
                    />
                    {showFavoritesOnly
                      ? t('settings.sessionParameters.favoritesOnly')
                      : t('settings.sessionParameters.showAll')}
                  </button>
                </div>

                {/* 提示词列表 */}
                <div className="flex-1 overflow-y-auto">
                  {filteredPrompts.length === 0 ? (
                    <div className="p-3 text-center text-[11px] text-slate-400">
                      {searchQuery
                        ? t('settings.sessionParameters.noMatchingPrompts')
                        : t('settings.sessionParameters.noPrompts')}
                    </div>
                  ) : (
                    filteredPrompts.map((p: any) => (
                      <button
                        key={p.id}
                        className={cn(
                          'w-full text-left px-2.5 py-2 text-xs transition-all border-l-2',
                          selectedPromptId === p.id
                            ? 'bg-blue-50/60 dark:bg-blue-900/10 border-l-blue-500 text-slate-700 dark:text-slate-200'
                            : 'border-l-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-100/60 dark:hover:bg-slate-700/30',
                        )}
                        onClick={() => {
                          setSelectedPromptId(p.id);
                          setSystemPromptText(p.content || '');
                          setPromptName(p.name || '');
                          setNameInvalid(false);
                        }}
                      >
                        <div className="flex items-center gap-1.5">
                          {p.isFavorite && (
                            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" />
                          )}
                          <span className="truncate font-medium">{p.name}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          {t('settings.sessionParameters.usageCount').replace(
                            '{0}',
                            () => String(p?.stats?.uses || 0),
                          )}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* Editor - 更精致 */}
              <div className="flex-1 h-full flex flex-col overflow-hidden">
                {/* 操作按钮组 */}
                <div className="flex items-center gap-2 mb-3">
                  <button
                    onClick={() => {
                      setSelectedPromptId(CUSTOM_VALUE);
                      setSystemPromptText('');
                      setPromptName('');
                      setNameInvalid(false);
                    }}
                    className={cn(
                      'flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md transition-colors',
                      selectedPromptId === CUSTOM_VALUE
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700',
                    )}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t('settings.sessionParameters.newPrompt')}
                  </button>
                  <button
                    onClick={() => {
                      setSelectedPromptId(NONE_VALUE);
                      setSystemPromptText('');
                      setPromptName('');
                      try {
                        updateConversation(conversationId, {
                          system_prompt_applied: null,
                        } as any);
                      } catch {
                        /* noop */
                      }
                    }}
                    className={cn(
                      'flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md transition-colors',
                      selectedPromptId === NONE_VALUE
                        ? 'bg-slate-600 text-white'
                        : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800',
                    )}
                  >
                    <X className="w-3.5 h-3.5" />
                    {t('settings.sessionParameters.noPrompt')}
                  </button>
                </div>

                {/* 名称输入 */}
                <div className="mb-2">
                  <Label className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1 block">
                    {t('settings.sessionParameters.promptNameLabel')}
                    {nameInvalid && (
                      <span className="text-red-500 ml-1">*</span>
                    )}
                  </Label>
                  <Input
                    value={promptName}
                    onChange={(e) => {
                      setPromptName(e.target.value);
                      if (nameInvalid && e.target.value.trim())
                        setNameInvalid(false);
                    }}
                    placeholder={t(
                      'settings.sessionParameters.promptNamePlaceholder',
                    )}
                    className={cn(
                      'h-8 text-sm border-slate-200/60 dark:border-slate-700/40 rounded-md',
                      nameInvalid && 'border-red-400 focus:border-red-400',
                    )}
                  />
                </div>

                {/* 内容输入 */}
                <div className="flex-1 flex flex-col overflow-hidden">
                  <Label className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    {t('settings.sessionParameters.systemPromptLabel')}
                  </Label>
                  <textarea
                    value={systemPromptText}
                    onChange={(e) => setSystemPromptText(e.target.value)}
                    className="w-full flex-1 resize-none rounded-md border border-slate-200/60 dark:border-slate-700/40 bg-white dark:bg-slate-800/50 p-2.5 text-sm text-slate-700 dark:text-slate-300 outline-none transition-all focus:border-blue-400 focus:ring-1 focus:ring-blue-400/20 placeholder:text-slate-400"
                    placeholder={t(
                      'settings.sessionParameters.systemPromptPlaceholder',
                    )}
                  />
                </div>

                {/* 底部按钮 */}
                <div className="flex items-center gap-2 mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60">
                  <button
                    onClick={handleSaveAndApply}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {t('settings.sessionParameters.saveAndApply')}
                  </button>
                  <span className="text-[11px] text-slate-400">
                    {t('settings.sessionParameters.applyToAllMessages')}
                  </span>
                </div>
              </div>
            </div>
          </TabsContent>

          {/* 参数页：精致设计 */}
          <TabsContent value="params" className="mt-0">
            <TooltipProvider>
              <div className="px-5 py-3 space-y-2 h-[60vh] overflow-y-auto">
                {/* Temperature */}
                <div className="flex items-center gap-2 py-1">
                  <Checkbox
                    checked={parameters.enableTemperature !== false}
                    onCheckedChange={(checked) =>
                      updateParameter('enableTemperature', Boolean(checked))
                    }
                    className="h-3.5 w-3.5"
                  />

                  <div className="flex items-center gap-1.5 w-36">
                    <Label
                      className={cn(
                        'text-xs',
                        parameters.enableTemperature === false
                          ? 'text-slate-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}
                    >
                      Temperature
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('settings.sessionParameters.temperatureHelp')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <input
                    type="range"
                    className={cn(
                      'flex-1 appearance-none h-1 rounded-full cursor-pointer',
                      'focus:outline-none',
                      '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3',
                      '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                      '[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-slate-300',
                      '[&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:transition-all',
                      'disabled:[&::-webkit-slider-thumb]:bg-slate-200 disabled:[&::-webkit-slider-thumb]:border-slate-300',
                    )}
                    min={MODEL_PARAMETER_LIMITS.temperature.min}
                    max={MODEL_PARAMETER_LIMITS.temperature.max}
                    step={MODEL_PARAMETER_LIMITS.temperature.step}
                    value={parameters.temperature || 0}
                    onChange={(e) => {
                      const newParams = {
                        ...parameters,
                        temperature: parseFloat(e.target.value),
                      };
                      setParameters(newParams);
                    }}
                    onMouseUp={(e) =>
                      applyNumber('temperature', e.currentTarget.value)
                    }
                    style={{
                      background:
                        parameters.enableTemperature === false
                          ? '#e2e8f0'
                          : `linear-gradient(to right, #94a3b8 0%, #94a3b8 ${calcPercent(parameters.temperature || 0, MODEL_PARAMETER_LIMITS.temperature.min, MODEL_PARAMETER_LIMITS.temperature.max)}%, #e2e8f0 ${calcPercent(parameters.temperature || 0, MODEL_PARAMETER_LIMITS.temperature.min, MODEL_PARAMETER_LIMITS.temperature.max)}%, #e2e8f0 100%)`,
                    }}
                    disabled={parameters.enableTemperature === false}
                  />

                  <Input
                    type="number"
                    className="w-16 h-6 text-xs text-center border-slate-200/60 dark:border-slate-700/40 rounded-md"
                    min={MODEL_PARAMETER_LIMITS.temperature.inputMin}
                    max={MODEL_PARAMETER_LIMITS.temperature.inputMax}
                    step={MODEL_PARAMETER_LIMITS.temperature.step}
                    value={parameters.temperature || 0}
                    onChange={(e) => {
                      const newParams = {
                        ...parameters,
                        temperature: parseFloat(e.target.value) || 0,
                      };
                      setParameters(newParams);
                    }}
                    onBlur={(e) => applyNumber('temperature', e.target.value)}
                    disabled={parameters.enableTemperature === false}
                  />
                </div>

                {/* Max Tokens */}
                <div className="flex items-center gap-2 py-1">
                  <Checkbox
                    checked={parameters.enableMaxTokens !== false}
                    onCheckedChange={(checked) =>
                      updateParameter('enableMaxTokens', Boolean(checked))
                    }
                    className="h-3.5 w-3.5"
                  />

                  <div className="flex items-center gap-1.5 w-36">
                    <Label
                      className={cn(
                        'text-xs',
                        parameters.enableMaxTokens === false
                          ? 'text-slate-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}
                    >
                      Max Tokens
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('settings.sessionParameters.maxTokensHelp')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <input
                    type="range"
                    className={cn(
                      'flex-1 appearance-none h-1 rounded-full cursor-pointer focus:outline-none',
                      '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3',
                      '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                      '[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-slate-300 [&::-webkit-slider-thumb]:shadow-sm',
                    )}
                    min={MODEL_PARAMETER_LIMITS.maxTokens.min}
                    max={MODEL_PARAMETER_LIMITS.maxTokens.max}
                    step={MODEL_PARAMETER_LIMITS.maxTokens.step}
                    value={parameters.maxTokens || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        maxTokens: parseFloat(e.target.value),
                      }))
                    }
                    onMouseUp={(e) =>
                      applyNumber('maxTokens', e.currentTarget.value, true)
                    }
                    style={{
                      background:
                        parameters.enableMaxTokens === false
                          ? '#e2e8f0'
                          : `linear-gradient(to right, #94a3b8 0%, #94a3b8 ${calcPercent(parameters.maxTokens || 0, MODEL_PARAMETER_LIMITS.maxTokens.min, MODEL_PARAMETER_LIMITS.maxTokens.max)}%, #e2e8f0 ${calcPercent(parameters.maxTokens || 0, MODEL_PARAMETER_LIMITS.maxTokens.min, MODEL_PARAMETER_LIMITS.maxTokens.max)}%, #e2e8f0 100%)`,
                    }}
                    disabled={parameters.enableMaxTokens === false}
                  />

                  <Input
                    type="number"
                    className="w-16 h-6 text-xs text-center border-slate-200/60 dark:border-slate-700/40 rounded-md"
                    min={MODEL_PARAMETER_LIMITS.maxTokens.inputMin}
                    max={MODEL_PARAMETER_LIMITS.maxTokens.inputMax}
                    step={MODEL_PARAMETER_LIMITS.maxTokens.step}
                    value={parameters.maxTokens || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        maxTokens: parseInt(e.target.value) || 0,
                      }))
                    }
                    onBlur={(e) =>
                      applyNumber('maxTokens', e.target.value, true)
                    }
                    disabled={parameters.enableMaxTokens === false}
                  />
                </div>

                {/* Top P */}
                <div className="flex items-center gap-2 py-1">
                  <Checkbox
                    checked={parameters.enableTopP !== false}
                    onCheckedChange={(checked) =>
                      updateParameter('enableTopP', Boolean(checked))
                    }
                    className="h-3.5 w-3.5"
                  />

                  <div className="flex items-center gap-1.5 w-36">
                    <Label
                      className={cn(
                        'text-xs',
                        parameters.enableTopP === false
                          ? 'text-slate-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}
                    >
                      Top P
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('settings.sessionParameters.topPHelp')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <input
                    type="range"
                    className={cn(
                      'flex-1 appearance-none h-1 rounded-full cursor-pointer focus:outline-none',
                      '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3',
                      '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                      '[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-slate-300 [&::-webkit-slider-thumb]:shadow-sm',
                    )}
                    min={MODEL_PARAMETER_LIMITS.topP.min}
                    max={MODEL_PARAMETER_LIMITS.topP.max}
                    step={MODEL_PARAMETER_LIMITS.topP.step}
                    value={parameters.topP || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        topP: parseFloat(e.target.value),
                      }))
                    }
                    onMouseUp={(e) =>
                      applyNumber('topP', e.currentTarget.value)
                    }
                    style={{
                      background:
                        parameters.enableTopP === false
                          ? '#e2e8f0'
                          : `linear-gradient(to right, #94a3b8 0%, #94a3b8 ${calcPercent(parameters.topP || 0, MODEL_PARAMETER_LIMITS.topP.min, MODEL_PARAMETER_LIMITS.topP.max)}%, #e2e8f0 ${calcPercent(parameters.topP || 0, MODEL_PARAMETER_LIMITS.topP.min, MODEL_PARAMETER_LIMITS.topP.max)}%, #e2e8f0 100%)`,
                    }}
                    disabled={parameters.enableTopP === false}
                  />

                  <Input
                    type="number"
                    className="w-16 h-6 text-xs text-center border-slate-200/60 dark:border-slate-700/40 rounded-md"
                    min={MODEL_PARAMETER_LIMITS.topP.inputMin}
                    max={MODEL_PARAMETER_LIMITS.topP.inputMax}
                    step={MODEL_PARAMETER_LIMITS.topP.step}
                    value={parameters.topP || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        topP: parseFloat(e.target.value) || 0,
                      }))
                    }
                    onBlur={(e) => applyNumber('topP', e.target.value)}
                    disabled={parameters.enableTopP === false}
                  />
                </div>

                {/* Frequency Penalty */}
                <div className="flex items-center gap-2 py-1">
                  <Checkbox
                    checked={parameters.enableFrequencyPenalty !== false}
                    onCheckedChange={(checked) =>
                      updateParameter(
                        'enableFrequencyPenalty',
                        Boolean(checked),
                      )
                    }
                    className="h-3.5 w-3.5"
                  />

                  <div className="flex items-center gap-1.5 w-36">
                    <Label
                      className={cn(
                        'text-xs',
                        parameters.enableFrequencyPenalty === false
                          ? 'text-slate-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}
                    >
                      Frequency Penalty
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('settings.sessionParameters.frequencyPenaltyHelp')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <input
                    type="range"
                    className={cn(
                      'flex-1 appearance-none h-1 rounded-full cursor-pointer focus:outline-none',
                      '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3',
                      '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                      '[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-slate-300 [&::-webkit-slider-thumb]:shadow-sm',
                    )}
                    min={MODEL_PARAMETER_LIMITS.frequencyPenalty.min}
                    max={MODEL_PARAMETER_LIMITS.frequencyPenalty.max}
                    step={MODEL_PARAMETER_LIMITS.frequencyPenalty.step}
                    value={parameters.frequencyPenalty || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        frequencyPenalty: parseFloat(e.target.value),
                      }))
                    }
                    onMouseUp={(e) =>
                      applyNumber('frequencyPenalty', e.currentTarget.value)
                    }
                    style={{
                      background:
                        parameters.enableFrequencyPenalty === false
                          ? '#e2e8f0'
                          : `linear-gradient(to right, #94a3b8 0%, #94a3b8 ${calcPercent(parameters.frequencyPenalty || 0, MODEL_PARAMETER_LIMITS.frequencyPenalty.min, MODEL_PARAMETER_LIMITS.frequencyPenalty.max)}%, #e2e8f0 ${calcPercent(parameters.frequencyPenalty || 0, MODEL_PARAMETER_LIMITS.frequencyPenalty.min, MODEL_PARAMETER_LIMITS.frequencyPenalty.max)}%, #e2e8f0 100%)`,
                    }}
                    disabled={parameters.enableFrequencyPenalty === false}
                  />

                  <Input
                    type="number"
                    className="w-16 h-6 text-xs text-center border-slate-200/60 dark:border-slate-700/40 rounded-md"
                    min={MODEL_PARAMETER_LIMITS.frequencyPenalty.inputMin}
                    max={MODEL_PARAMETER_LIMITS.frequencyPenalty.inputMax}
                    step={MODEL_PARAMETER_LIMITS.frequencyPenalty.step}
                    value={parameters.frequencyPenalty || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        frequencyPenalty: parseFloat(e.target.value) || 0,
                      }))
                    }
                    onBlur={(e) =>
                      applyNumber('frequencyPenalty', e.target.value)
                    }
                    disabled={parameters.enableFrequencyPenalty === false}
                  />
                </div>

                {/* Presence Penalty */}
                <div className="flex items-center gap-2 py-1">
                  <Checkbox
                    checked={parameters.enablePresencePenalty !== false}
                    onCheckedChange={(checked) =>
                      updateParameter('enablePresencePenalty', Boolean(checked))
                    }
                    className="h-3.5 w-3.5"
                  />

                  <div className="flex items-center gap-1.5 w-36">
                    <Label
                      className={cn(
                        'text-xs',
                        parameters.enablePresencePenalty === false
                          ? 'text-slate-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}
                    >
                      Presence Penalty
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('settings.sessionParameters.presencePenaltyHelp')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <input
                    type="range"
                    className={cn(
                      'flex-1 appearance-none h-1 rounded-full cursor-pointer focus:outline-none',
                      '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3',
                      '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                      '[&::-webkit-slider-thumb]:border [&::-webkit-slider-thumb]:border-slate-300 [&::-webkit-slider-thumb]:shadow-sm',
                    )}
                    min={MODEL_PARAMETER_LIMITS.presencePenalty.min}
                    max={MODEL_PARAMETER_LIMITS.presencePenalty.max}
                    step={MODEL_PARAMETER_LIMITS.presencePenalty.step}
                    value={parameters.presencePenalty || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        presencePenalty: parseFloat(e.target.value),
                      }))
                    }
                    onMouseUp={(e) =>
                      applyNumber('presencePenalty', e.currentTarget.value)
                    }
                    style={{
                      background:
                        parameters.enablePresencePenalty === false
                          ? '#e2e8f0'
                          : `linear-gradient(to right, #94a3b8 0%, #94a3b8 ${calcPercent(parameters.presencePenalty || 0, MODEL_PARAMETER_LIMITS.presencePenalty.min, MODEL_PARAMETER_LIMITS.presencePenalty.max)}%, #e2e8f0 ${calcPercent(parameters.presencePenalty || 0, MODEL_PARAMETER_LIMITS.presencePenalty.min, MODEL_PARAMETER_LIMITS.presencePenalty.max)}%, #e2e8f0 100%)`,
                    }}
                    disabled={parameters.enablePresencePenalty === false}
                  />

                  <Input
                    type="number"
                    className="w-16 h-6 text-xs text-center border-slate-200/60 dark:border-slate-700/40 rounded-md"
                    min={MODEL_PARAMETER_LIMITS.presencePenalty.inputMin}
                    max={MODEL_PARAMETER_LIMITS.presencePenalty.inputMax}
                    step={MODEL_PARAMETER_LIMITS.presencePenalty.step}
                    value={parameters.presencePenalty || 0}
                    onChange={(e) =>
                      setParameters((prev) => ({
                        ...prev,
                        presencePenalty: parseFloat(e.target.value) || 0,
                      }))
                    }
                    onBlur={(e) =>
                      applyNumber('presencePenalty', e.target.value)
                    }
                    disabled={parameters.enablePresencePenalty === false}
                  />
                </div>

                {/* Top K - 仅在Provider支持时显示 */}
                {providerSupport.topK && (
                  <div className="flex items-center gap-3">
                    <Checkbox
                      checked={parameters.enableTopK !== false}
                      onCheckedChange={(checked) =>
                        updateParameter('enableTopK', Boolean(checked))
                      }
                    />

                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Label
                        className={cn(
                          'text-sm font-medium',
                          parameters.enableTopK === false
                            ? 'text-slate-400'
                            : 'text-slate-700 dark:text-slate-300',
                        )}
                      >
                        Top K
                      </Label>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <HelpCircle className="w-4 h-4 text-slate-400 cursor-help" />
                        </TooltipTrigger>
                        <TooltipContent>
                          <p className="text-xs">
                            {t('settings.sessionParameters.topKHelp')}
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    </div>

                    <input
                      type="range"
                      className={cn(
                        'flex-1 max-w-48 appearance-none h-1.5 rounded-full cursor-pointer',
                        'focus:outline-none focus:ring-0',
                        '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4',
                        '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                        '[&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-blue-500',
                        '[&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:transition-all',
                        'disabled:[&::-webkit-slider-thumb]:bg-slate-300 disabled:[&::-webkit-slider-thumb]:border-slate-400',
                      )}
                      min={MODEL_PARAMETER_LIMITS.topK.min}
                      max={MODEL_PARAMETER_LIMITS.topK.max}
                      step={MODEL_PARAMETER_LIMITS.topK.step}
                      value={parameters.topK || 0}
                      onChange={(e) =>
                        setParameters((prev) => ({
                          ...prev,
                          topK: parseInt(e.target.value),
                        }))
                      }
                      onMouseUp={(e) =>
                        applyNumber('topK', e.currentTarget.value, true)
                      }
                      style={{
                        background:
                          parameters.enableTopK === false
                            ? '#d1d5db'
                            : `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${calcPercent(parameters.topK || 0, MODEL_PARAMETER_LIMITS.topK.min, MODEL_PARAMETER_LIMITS.topK.max)}%, #e5e7eb ${calcPercent(parameters.topK || 0, MODEL_PARAMETER_LIMITS.topK.min, MODEL_PARAMETER_LIMITS.topK.max)}%, #e5e7eb 100%)`,
                      }}
                      disabled={parameters.enableTopK === false}
                    />

                    <Input
                      type="number"
                      className="w-20 h-8 text-sm"
                      min={MODEL_PARAMETER_LIMITS.topK.inputMin}
                      max={MODEL_PARAMETER_LIMITS.topK.inputMax}
                      step={MODEL_PARAMETER_LIMITS.topK.step}
                      value={parameters.topK || 0}
                      onChange={(e) =>
                        setParameters((prev) => ({
                          ...prev,
                          topK: parseInt(e.target.value) || 0,
                        }))
                      }
                      onBlur={(e) => applyNumber('topK', e.target.value, true)}
                      disabled={parameters.enableTopK === false}
                    />
                  </div>
                )}

                {/* Min P - 仅在Provider支持时显示 */}
                {providerSupport.minP && (
                  <div className="flex items-center gap-3">
                    <Checkbox
                      checked={parameters.enableMinP !== false}
                      onCheckedChange={(checked) =>
                        updateParameter('enableMinP', Boolean(checked))
                      }
                    />

                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Label
                        className={cn(
                          'text-sm font-medium',
                          parameters.enableMinP === false
                            ? 'text-slate-400'
                            : 'text-slate-700 dark:text-slate-300',
                        )}
                      >
                        Min P
                      </Label>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <HelpCircle className="w-4 h-4 text-slate-400 cursor-help" />
                        </TooltipTrigger>
                        <TooltipContent>
                          <p className="text-xs">
                            {t('settings.sessionParameters.minPHelp')}
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    </div>

                    <input
                      type="range"
                      className={cn(
                        'flex-1 max-w-48 appearance-none h-1.5 rounded-full cursor-pointer',
                        'focus:outline-none focus:ring-0',
                        '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4',
                        '[&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white',
                        '[&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-blue-500',
                        '[&::-webkit-slider-thumb]:shadow-sm [&::-webkit-slider-thumb]:transition-all',
                        'disabled:[&::-webkit-slider-thumb]:bg-slate-300 disabled:[&::-webkit-slider-thumb]:border-slate-400',
                      )}
                      min={MODEL_PARAMETER_LIMITS.minP.min}
                      max={MODEL_PARAMETER_LIMITS.minP.max}
                      step={MODEL_PARAMETER_LIMITS.minP.step}
                      value={parameters.minP || 0}
                      onChange={(e) =>
                        setParameters((prev) => ({
                          ...prev,
                          minP: parseFloat(e.target.value),
                        }))
                      }
                      onMouseUp={(e) =>
                        applyNumber('minP', e.currentTarget.value)
                      }
                      style={{
                        background:
                          parameters.enableMinP === false
                            ? '#d1d5db'
                            : `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${calcPercent(parameters.minP || 0, MODEL_PARAMETER_LIMITS.minP.min, MODEL_PARAMETER_LIMITS.minP.max)}%, #e5e7eb ${calcPercent(parameters.minP || 0, MODEL_PARAMETER_LIMITS.minP.min, MODEL_PARAMETER_LIMITS.minP.max)}%, #e5e7eb 100%)`,
                      }}
                      disabled={parameters.enableMinP === false}
                    />

                    <Input
                      type="number"
                      className="w-20 h-8 text-sm"
                      min={MODEL_PARAMETER_LIMITS.minP.inputMin}
                      max={MODEL_PARAMETER_LIMITS.minP.inputMax}
                      step={MODEL_PARAMETER_LIMITS.minP.step}
                      value={parameters.minP || 0}
                      onChange={(e) =>
                        setParameters((prev) => ({
                          ...prev,
                          minP: parseFloat(e.target.value) || 0,
                        }))
                      }
                      onBlur={(e) => applyNumber('minP', e.target.value)}
                      disabled={parameters.enableMinP === false}
                    />
                  </div>
                )}

                {/* The old thinking boolean has no entry point here any more (#100): a
                    stored value is still honoured when it means something this model can
                    act on, and the level below is the only thing a user can now choose. */}

                {/* Thinking level: inherit the model, send nothing, or choose it here */}
                <div className="flex items-center gap-2 py-1">
                  <div className="flex items-center gap-1.5 w-36">
                    <Label className="text-xs text-slate-600 dark:text-slate-300">
                      {t('modelParams.thinkingLevel')}
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('modelParams.thinkingLevel.help')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <div className="flex-1 flex items-center justify-end gap-2">
                    {thinkingTiers.length === 0 && (
                      <span className="text-[11px] text-slate-400 dark:text-slate-500">
                        {t('modelParams.thinkingLevel.unverified')}
                      </span>
                    )}
                    <select
                      className="h-7 rounded-md border border-slate-300 bg-white px-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      value={thinkingChoice}
                      onChange={(e) => {
                        const next = withSessionThinkingChoice(
                          parameters,
                          e.target.value as SessionThinkingChoice,
                        );
                        setParameters(next);
                        handleApplyImmediate(next);
                      }}
                    >
                      <option value="inherit">
                        {t('modelParams.thinkingLevel.inherit')}
                      </option>
                      <option value="suppress">
                        {t('modelParams.thinkingLevel.suppress')}
                      </option>
                      {thinkingOptions.map((level) => (
                        <option key={level} value={level}>
                          {levelLabel(level)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Streaming */}
                <div className="flex items-center gap-2 py-1">
                  <Checkbox
                    checked={parameters.enableStreaming !== false}
                    onCheckedChange={(checked) =>
                      updateParameter('enableStreaming', Boolean(checked))
                    }
                    className="h-3.5 w-3.5"
                  />

                  <div className="flex items-center gap-1.5 w-36">
                    <Label
                      className={cn(
                        'text-xs',
                        parameters.enableStreaming === false
                          ? 'text-slate-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}
                    >
                      {t('settings.sessionParameters.streamingLabel')}
                    </Label>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
                      </TooltipTrigger>
                      <TooltipContent>
                        <p className="text-[11px]">
                          {t('settings.sessionParameters.streamingHelp')}
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  </div>

                  <div className="flex-1 flex items-center justify-end gap-2">
                    <span
                      className={cn(
                        'text-[11px]',
                        parameters.enableStreaming === false
                          ? 'text-slate-400'
                          : 'text-slate-500',
                      )}
                    >
                      {parameters.streaming
                        ? t('settings.sessionParameters.streamingEnabled')
                        : t('settings.sessionParameters.streamingDisabled')}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const newParams = {
                          ...parameters,
                          streaming: !parameters.streaming,
                        };
                        setParameters(newParams);
                        handleApplyImmediate(newParams);
                      }}
                      disabled={parameters.enableStreaming === false}
                      className={cn(
                        'px-2.5 py-1 text-[11px] rounded-md transition-colors',
                        parameters.streaming
                          ? 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400'
                          : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
                        parameters.enableStreaming === false &&
                          'opacity-50 cursor-not-allowed',
                      )}
                    >
                      {parameters.streaming
                        ? t('settings.sessionParameters.streamingOn')
                        : t('settings.sessionParameters.streamingOff')}
                    </button>
                  </div>
                </div>

                {/* Format - 仅在Provider支持时显示 */}
                {providerSupport.format && (
                  <div className="flex items-center gap-3">
                    <Checkbox
                      checked={parameters.enableFormat !== false}
                      onCheckedChange={(checked) =>
                        updateParameter('enableFormat', Boolean(checked))
                      }
                    />

                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <Label
                        className={cn(
                          'text-sm font-medium',
                          parameters.enableFormat === false
                            ? 'text-slate-400'
                            : 'text-slate-700 dark:text-slate-300',
                        )}
                      >
                        {t('settings.sessionParameters.formatLabel')}
                      </Label>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <HelpCircle className="w-4 h-4 text-slate-400 cursor-help" />
                        </TooltipTrigger>
                        <TooltipContent>
                          <p className="text-xs">
                            {t('settings.sessionParameters.formatHelp')}
                          </p>
                        </TooltipContent>
                      </Tooltip>
                    </div>

                    <div className="flex-1 max-w-48 flex items-center gap-2">
                      <select
                        value={parameters.format || 'none'}
                        onChange={(e) => {
                          const value = e.target.value;
                          const newParams = {
                            ...parameters,
                            format: value === 'none' ? undefined : value,
                            enableFormat: value !== 'none',
                          };
                          setParameters(newParams);
                          handleApplyImmediate(newParams);
                        }}
                        disabled={parameters.enableFormat === false}
                        className={cn(
                          'ml-auto px-3 py-1.5 text-sm border rounded-md w-full',
                          parameters.enableFormat === false
                            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed dark:bg-slate-800 dark:border-slate-700'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600',
                        )}
                      >
                        <option value="none">
                          {t('settings.sessionParameters.formatAny')}
                        </option>
                        <option value="json">JSON</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* 自定义参数 */}
                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/60 space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                      {t('settings.sessionParameters.customParametersLabel')}
                    </Label>
                    <button
                      type="button"
                      onClick={addCustomParameter}
                      className="flex items-center gap-1 px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      {t('settings.sessionParameters.addParameter')}
                    </button>
                  </div>

                  {customParameters.map((param, index) => (
                    <div
                      key={index}
                      className="flex items-center gap-2 p-2 bg-slate-50/50 dark:bg-slate-800/30 rounded-md"
                    >
                      <Input
                        placeholder={t(
                          'settings.sessionParameters.parameterNamePlaceholder',
                        )}
                        value={param.key}
                        onChange={(e) =>
                          updateCustomParameter(index, 'key', e.target.value)
                        }
                        className="w-28 h-6 text-xs border-slate-200/60 dark:border-slate-700/40 rounded-md"
                      />
                      <Input
                        placeholder={t(
                          'settings.sessionParameters.parameterValuePlaceholder',
                        )}
                        value={param.value}
                        onChange={(e) =>
                          updateCustomParameter(index, 'value', e.target.value)
                        }
                        className="flex-1 h-6 text-xs border-slate-200/60 dark:border-slate-700/40 rounded-md"
                      />
                      <div className="flex items-center gap-1.5">
                        <Checkbox
                          checked={param.asString}
                          onCheckedChange={(checked) =>
                            updateCustomParameter(
                              index,
                              'asString',
                              Boolean(checked),
                            )
                          }
                          className="h-3 w-3"
                        />
                        <span className="text-[10px] text-slate-400 whitespace-nowrap">
                          {t('settings.sessionParameters.asString')}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeCustomParameter(index)}
                        className="p-1 text-slate-400 hover:text-red-500 transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}

                  {modelInheritedParameters.length > 0 && (
                    <div className="mt-2">
                      <span className="text-[10px] text-slate-400">
                        {t('settings.sessionParameters.inheritedFromModel')}
                      </span>
                      <div className="mt-1 space-y-1">
                        {modelInheritedParameters.map((p) => (
                          <div
                            key={p.key}
                            className="flex items-center justify-between text-[11px] px-2 py-1.5 bg-slate-50/50 dark:bg-slate-800/20 rounded-md"
                          >
                            <div className="truncate">
                              <span className="font-medium text-slate-600 dark:text-slate-300 mr-1.5">
                                {p.key}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400">
                                {p.value}
                              </span>
                            </div>
                            <button
                              onClick={() => adoptInheritedParameter(p)}
                              className="text-[10px] text-blue-500 hover:text-blue-600"
                            >
                              {t('settings.sessionParameters.override')}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* 预览JSON */}
                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/60 space-y-1.5">
                  <Label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    {t('settings.sessionParameters.previewLabel')}
                  </Label>
                  <div className="p-2 bg-slate-50/50 dark:bg-slate-800/30 rounded-md">
                    <pre className="text-[10px] text-slate-600 dark:text-slate-400 whitespace-pre-wrap overflow-auto max-h-32 font-mono">
                      {previewJson}
                    </pre>
                  </div>
                  <p className="text-[10px] text-slate-400">
                    {t('settings.sessionParameters.previewHelp')}
                  </p>
                </div>
              </div>
            </TooltipProvider>
          </TabsContent>
        </Tabs>

        {/* Footer - 精致紧凑 */}
        <DialogFooter className="px-5 py-2 border-t border-slate-100 dark:border-slate-800/60 bg-slate-50/30 dark:bg-slate-800/10">
          <div className="flex items-center gap-1.5 w-full">
            {activeTab === 'params' ? (
              <>
                <button
                  onClick={handleResetToModelDefault}
                  className="flex items-center gap-1 px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  {t('settings.sessionParameters.resetToModelDefault')}
                </button>
                <button
                  onClick={handleResetToSystemDefault}
                  className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                >
                  {t('settings.sessionParameters.resetToSystemDefault')}
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => setSystemPromptText('')}
                  className="flex items-center gap-1 px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  {t('settings.sessionParameters.resetPrompt')}
                </button>
                <button
                  onClick={() => {
                    window.open('/prompts', '_blank');
                  }}
                  className="flex items-center gap-1 px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors"
                >
                  <Settings className="w-3 h-3" />
                  {t('settings.sessionParameters.manageSavedPrompts')}
                </button>
              </>
            )}
            <div className="flex-1" />
            <span className="text-[10px] text-slate-400">
              {activeTab === 'params'
                ? t('settings.sessionParameters.paramsLiveHint')
                : t('settings.sessionParameters.promptSaveHint')}
            </span>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
