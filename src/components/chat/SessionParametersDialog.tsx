'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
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
  ChevronDown,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { ModelParametersService } from '@/lib/model-parameters';
import type {
  ModelParameterPatch,
  ModelParameters,
} from '@/types/model-params';
import { MODEL_PARAMETER_LIMITS } from '@/types/model-params';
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
import {
  findModelParameterRow,
  loadSessionParameterState,
  pickCustomChoiceValue,
  sessionFieldView,
  withSessionFieldChoice,
  type SessionFieldChoice,
  type SessionFieldView,
} from '@/lib/chat/sessionParameterScope';
import { mergeSessionParameterOptions } from '@/lib/chat/sendParameterMerge';
import {
  displayTextForStoredValue,
  rowsFromAdvancedOptions,
  rowsToAdvancedOptions,
  type CustomParameterRow,
} from '@/lib/chat/advancedParameterMerge';
import { useTranslation } from '@/i18n/useTranslation';
import { useAndroidChatNavigation } from './androidChatNavigation';
import type { TranslationKey } from '@/i18n/types';

/** One row of the custom-parameter editor. `raw` keeps a loaded value verbatim
 * until the row's text is edited, so opaque JSON survives the dialog. */
type CustomParameter = CustomParameterRow;

type NumberFieldLimits =
  (typeof MODEL_PARAMETER_LIMITS)[keyof typeof MODEL_PARAMETER_LIMITS];

/** The sparse patch as it is stored: managed fields plus the custom rows, absent when
 * there are none - a session with no custom parameters carries no advancedOptions key.
 * Exported for the test that pins the save/preview merge at the component boundary. */
export function patchForStorage(
  patch: ModelParameterPatch,
  rows: CustomParameter[],
): ModelParameterPatch {
  const custom = rowsToAdvancedOptions(rows);
  const next: ModelParameterPatch = { ...patch };
  if (Object.keys(custom).length > 0) {
    next.advancedOptions = custom;
  } else {
    delete next.advancedOptions;
  }
  return next;
}

/**
 * The preview the send path would produce for this conversation: the merge of the model
 * baseline and the stored-shaped patch, then the output budget converging on top - the
 * same two steps `useChatActions` runs at send time, so a previewed limit is the limit
 * that goes out, a refusal forbids the option whatever the JSON says, and the effective
 * window (user value and provider report, smaller wins) stays visible.
 */
export function buildSessionPreviewOptions(
  model: ModelParameterPatch | null | undefined,
  patch: ModelParameterPatch,
  rows: CustomParameter[],
): Record<string, any> {
  const bag = patchForStorage(patch, rows);
  const merged = mergeSessionParameterOptions(model ?? {}, bag);
  return ModelParametersService.applyOutputBudget(
    merged,
    ModelParametersService.resolveBudgetParameters(model ?? {}, bag),
  );
}

function calcPercent(value: number, min: number, max: number) {
  if (max === min) return 0;
  return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
}

interface SessionParametersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerName: string;
  modelId: string;
  modelLabel?: string;
  conversationId: string; // 会话ID
  /** The sparse patch the conversation now says; the parent keeps it for sends. */
  onParametersChange: (parameters: ModelParameterPatch) => void;
  currentParameters?: ModelParameterPatch;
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
  const t = useTranslation();
  const android = Boolean(useAndroidChatNavigation());

  // The conversation's own opinions, sparse: a field with no entry here follows the
  // model. `patchRef` is the latest complete patch, so two quick edits cannot lose
  // the first one to a stale render closure.
  const [patch, setPatchState] = useState<ModelParameterPatch>(
    currentParameters ?? {},
  );
  const patchRef = useRef(patch);
  const [customParameters, setCustomParameters] = useState<CustomParameter[]>(
    () => rowsFromAdvancedOptions(currentParameters?.advancedOptions),
  );
  const customParametersRef = useRef(customParameters);
  // The model's bag is the baseline every inherited value is read from. Null until
  // the first load answers; fields then show the row defaults and no model source.
  const [modelParamsState, setModelParamsState] =
    useState<ModelParameters | null>(null);
  // A drag or a typing burst edits a draft; the write happens when the edit ends
  // (pointer up / keyboard / blur), and always from the latest complete patch. The ref
  // mirrors the state so two ending gestures in one tick commit once, not twice.
  const [editorDraft, setEditorDraft] = useState<{
    valueKey: string;
    value: string;
  } | null>(null);
  const editorDraftRef = useRef<{ valueKey: string; value: string } | null>(
    null,
  );
  const [newStopSequence, setNewStopSequence] = useState('');

  // The draft's one setter and one clearer: the ref is what ending gestures read, so
  // it is updated synchronously and never re-synced from state (a re-render must not
  // resurrect a draft a commit just retired).
  const updateEditorDraft = (valueKey: string, value: string) => {
    const draft = { valueKey, value };
    editorDraftRef.current = draft;
    setEditorDraft(draft);
  };
  const clearEditorDraft = () => {
    editorDraftRef.current = null;
    setEditorDraft(null);
  };

  const commitGeneration = useRef(0);
  // Bumped by every load start, every commit and every reset, so a slow answer from
  // an older conversation, model or edit lands nowhere.
  const loadGeneration = useRef(0);
  // The identity (conversation + model) whose bags are on screen. The parameter
  // surface stays disabled until a load for the current identity has answered, so a
  // reopen or a switch can never be edited against the previous identity's state.
  const identityKey = `${conversationId}\u0000${providerName}\u0000${modelId}`;
  const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
  const ready = loadedIdentity === identityKey;
  // The last identity the dialog loaded, to tell a switch (wipe the screen state)
  // from a reopen of the same identity (keep it, but revalidate).
  const previousIdentityRef = useRef<string | null>(null);

  // One write path for every control: store the sparse patch, then hand the parent
  // the same patch. The generation counter makes a superseded write's notification
  // drop instead of racing a newer one to the screen. A pending load is retired too:
  // an edit that outranks it must not be overwritten by a slow read of the old state.
  const handleApplyImmediate = (nextPatch: ModelParameterPatch) => {
    patchRef.current = nextPatch;
    setPatchState(nextPatch);
    const generation = ++commitGeneration.current;
    ++loadGeneration.current;
    const toStore = patchForStorage(nextPatch, customParametersRef.current);
    void ModelParametersService.setSessionParameters(conversationId, toStore)
      .then(() => {
        if (generation === commitGeneration.current)
          onParametersChange(toStore);
      })
      .catch((error) => {
        console.error('应用会话参数失败:', error);
      });
  };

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
  const thinkingChoice = readSessionThinkingChoice(patch);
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

  // Load when opened, and when the conversation or model changes underneath an open
  // dialog. The dependency list deliberately omits `currentParameters`: every write
  // in this dialog updates it, and reloading on it would clobber in-flight edits.
  //
  // Starting a load always closes the gate and retires pending notifications: the
  // parameter surface is disabled until this identity's bags arrive, a write started
  // for the previous identity cannot notify the parent afterwards, and an uncommitted
  // draft dies with the edit that made it. A switch also wipes the screen state, so
  // the previous conversation's values are never shown under the new one.
  useEffect(() => {
    if (!open || !conversationId) return;
    const generation = ++loadGeneration.current;
    ++commitGeneration.current;
    setLoadedIdentity(null);
    clearEditorDraft();
    if (previousIdentityRef.current !== identityKey) {
      patchRef.current = {};
      setPatchState({});
      customParametersRef.current = [];
      setCustomParameters([]);
      setModelParamsState(null);
    }
    previousIdentityRef.current = identityKey;
    let cancelled = false;
    loadSessionParameterState({ conversationId, providerName, modelId })
      .then(({ patch: stored, model }) => {
        if (cancelled || generation !== loadGeneration.current) return;
        const { advancedOptions, ...managed } = stored;
        const rows = rowsFromAdvancedOptions(advancedOptions);
        patchRef.current = managed;
        setPatchState(managed);
        customParametersRef.current = rows;
        setCustomParameters(rows);
        setModelParamsState(model);
        setLoadedIdentity(identityKey);
      })
      .catch((error) => {
        console.error('加载参数失败:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [open, conversationId, providerName, modelId, identityKey]);

  // The whole conversation back to inheritance: the stored record is removed, not
  // overwritten with a copy of the model or system defaults. The load generation is
  // bumped too, so a pending load cannot resurrect what the reset just cleared.
  const handleResetToInheritance = () => {
    if (!ready) return;
    const generation = ++commitGeneration.current;
    ++loadGeneration.current;
    const empty: ModelParameterPatch = {};
    patchRef.current = empty;
    setPatchState(empty);
    customParametersRef.current = [];
    setCustomParameters([]);
    clearEditorDraft();
    void ModelParametersService.removeSessionParameters(conversationId)
      .then(() => {
        if (generation === commitGeneration.current) onParametersChange(empty);
      })
      .catch((error) => {
        console.error('清除会话参数失败:', error);
      });
  };

  const commitCustomParameters = (rows: CustomParameter[]) => {
    customParametersRef.current = rows;
    setCustomParameters(rows);
    handleApplyImmediate(patchRef.current);
  };

  const addCustomParameter = () => {
    commitCustomParameters([
      ...customParametersRef.current,
      { key: '', value: '', asString: false },
    ]);
  };

  const updateCustomParameter = (
    index: number,
    field: keyof CustomParameter,
    value: string | boolean,
  ) => {
    commitCustomParameters(
      customParametersRef.current.map((param, i) => {
        if (i !== index) return param;
        const next: CustomParameter = { ...param, [field]: value };
        // A text or type edit replaces the stored value: from here the row stores
        // what its text converts to, never the value it was loaded with.
        if (field === 'value' || field === 'asString') delete next.raw;
        return next;
      }),
    );
  };

  const removeCustomParameter = (index: number) => {
    commitCustomParameters(
      customParametersRef.current.filter((_, i) => i !== index),
    );
  };

  // Adopt a model custom option as this conversation's own override.
  const adoptInheritedParameter = (p: CustomParameter) => {
    if (customParametersRef.current.some((x) => x.key === p.key)) return;
    commitCustomParameters([...customParametersRef.current, { ...p }]);
  };

  // Model custom options the conversation has not adopted. The thinking carrier is
  // the model's declaration, not a session override (#128): adopting it would store
  // something the send path strips anyway.
  const modelInheritedParameters = useMemo<CustomParameter[]>(() => {
    const modelAdvanced = modelParamsState?.advancedOptions;
    if (!modelAdvanced || typeof modelAdvanced !== 'object') return [];
    const sessionKeys = new Set(
      customParameters.filter((p) => p.key).map((p) => p.key),
    );
    const inherited: CustomParameter[] = [];
    for (const [key, value] of Object.entries(modelAdvanced)) {
      if (key === 'thinkingCarrier') continue;
      if (sessionKeys.has(key)) continue;
      // Adopting a model option carries the model's value verbatim until it is
      // edited, so an opaque value is not stringified on the way in.
      inherited.push({
        key,
        value: displayTextForStoredValue(value),
        asString: typeof value === 'string',
        raw: value,
      });
    }
    return inherited;
  }, [modelParamsState, customParameters]);

  // The preview is derived, never stored: it is always the merge of the current model
  // baseline and the current sparse patch, converged by the same output budget the send
  // path applies, so it cannot go stale against a write and shows the limit that would
  // actually go out.
  const previewJson = useMemo(
    () =>
      JSON.stringify(
        buildSessionPreviewOptions(modelParamsState, patch, customParameters),
        null,
        2,
      ),
    [modelParamsState, patch, customParameters],
  );

  const managedRow = (valueKey: string) => {
    const row = findModelParameterRow(valueKey);
    if (!row) throw new Error(`Unknown managed parameter: ${valueKey}`);
    return row;
  };

  const displayedPatch = useMemo(
    () => patchForStorage(patch, customParameters),
    [patch, customParameters],
  );
  const fieldView = (valueKey: string): SessionFieldView =>
    sessionFieldView(modelParamsState, displayedPatch, managedRow(valueKey));

  // The choice select: following, choosing or refusing. Choosing "custom" pins the
  // value currently on screen - the conversation's own latest edit when it committed
  // one while the panel was open, not the model's inherited value - so the
  // conversation keeps what it was showing.
  const handleFieldChoice = (
    valueKey: string,
    choice: SessionFieldChoice,
    customValue?: unknown,
  ) => {
    const row = managedRow(valueKey);
    clearEditorDraft();
    const nextValue =
      choice === 'custom'
        ? pickCustomChoiceValue(
            row,
            modelParamsState,
            patchForStorage(patchRef.current, customParametersRef.current),
            customValue,
          )
        : undefined;
    handleApplyImmediate(
      withSessionFieldChoice(patchRef.current, row, choice, nextValue),
    );
  };

  // A value edit is always an explicit opinion: it pins the field as this
  // conversation's own, replacing whatever it followed or refused before.
  const handleFieldValue = (valueKey: string, value: unknown) => {
    handleApplyImmediate(
      withSessionFieldChoice(
        patchRef.current,
        managedRow(valueKey),
        'custom',
        value,
      ),
    );
  };

  const choiceSelect = (
    label: string,
    value: SessionFieldChoice,
    onChoice: (choice: SessionFieldChoice) => void,
  ) => (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChoice(e.target.value as SessionFieldChoice)}
      className="h-7 w-28 shrink-0 rounded-md border border-slate-300 bg-white px-1.5 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
    >
      <option value="inherit">
        {t('settings.sessionParameters.choiceFollow')}
      </option>
      <option value="custom">
        {t('settings.sessionParameters.choiceCustom')}
      </option>
      <option value="suppress">
        {t('settings.sessionParameters.choiceDoNotSend')}
      </option>
    </select>
  );

  const sourceTag = (view: SessionFieldView) => {
    if (view.source === 'none') return null;
    const key: TranslationKey =
      view.source === 'session'
        ? 'settings.sessionParameters.source.session'
        : view.source === 'model'
          ? 'settings.sessionParameters.source.model'
          : 'settings.sessionParameters.source.default';
    return (
      <span className="text-[10px] text-slate-400 dark:text-slate-500 whitespace-nowrap">
        {t(key)}
      </span>
    );
  };

  const fieldLabel = (label: string, help: string, refused: boolean) => (
    <div className="flex items-center gap-1.5 w-28 shrink-0">
      <Label
        className={cn(
          'text-xs',
          refused ? 'text-slate-400' : 'text-slate-600 dark:text-slate-300',
        )}
      >
        {label}
      </Label>
      <Tooltip>
        <TooltipTrigger asChild>
          <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
        </TooltipTrigger>
        <TooltipContent>
          <p className="text-[11px]">{help}</p>
        </TooltipContent>
      </Tooltip>
    </div>
  );

  const numberEditor = (
    valueKey: string,
    view: SessionFieldView,
    limits: NumberFieldLimits,
    integer: boolean,
  ) => {
    const row = managedRow(valueKey);
    const refused = view.source === 'none';
    const shown =
      editorDraft && editorDraft.valueKey === valueKey
        ? editorDraft.value
        : String(view.value ?? row.defaultValue ?? 0);
    const shownNumber = Number(shown) || 0;
    // The commit reads the ref, not the state: two ending gestures in one tick
    // (pointer up then blur) commit the draft once, and a draft retired by a choice
    // change cannot be resurrected by a late blur.
    const commitDraft = () => {
      const draft = editorDraftRef.current;
      if (!draft || draft.valueKey !== valueKey) return;
      editorDraftRef.current = null;
      setEditorDraft(null);
      const parsed = integer
        ? parseInt(draft.value, 10)
        : parseFloat(draft.value);
      if (!Number.isFinite(parsed)) return;
      handleFieldValue(valueKey, integer ? Math.round(parsed) : parsed);
    };
    return (
      <>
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
          min={limits.min}
          max={limits.max}
          step={limits.step}
          value={shownNumber}
          disabled={refused}
          onChange={(e) => updateEditorDraft(valueKey, e.target.value)}
          onPointerUp={commitDraft}
          onKeyUp={commitDraft}
          onBlur={commitDraft}
          style={{
            background: refused
              ? '#e2e8f0'
              : `linear-gradient(to right, #94a3b8 0%, #94a3b8 ${calcPercent(shownNumber, limits.min, limits.max)}%, #e2e8f0 ${calcPercent(shownNumber, limits.min, limits.max)}%, #e2e8f0 100%)`,
          }}
        />
        <Input
          type="number"
          className="w-20 h-7 text-xs"
          min={limits.inputMin}
          max={limits.inputMax}
          step={limits.step}
          value={shown}
          disabled={refused}
          onChange={(e) => updateEditorDraft(valueKey, e.target.value)}
          onBlur={commitDraft}
        />
      </>
    );
  };

  const managedNumberField = (
    valueKey: string,
    label: string,
    help: string,
    limits: NumberFieldLimits,
    integer = false,
    automaticLabel?: string,
  ) => {
    const view = fieldView(valueKey);
    return (
      <div data-session-param-row className="flex items-center gap-2 py-1">
        {choiceSelect(label, view.choice, (choice) =>
          handleFieldChoice(valueKey, choice),
        )}
        {fieldLabel(label, help, view.source === 'none')}
        {numberEditor(valueKey, view, limits, integer)}
        {automaticLabel && view.choice === 'inherit' && view.sendsNothing && (
          <span className="text-[10px] text-slate-400 whitespace-nowrap">
            {automaticLabel}
          </span>
        )}
        {sourceTag(view)}
      </div>
    );
  };

  const streamingField = () => {
    const view = fieldView('streaming');
    const refused = view.source === 'none';
    // A refusal sends nothing, so it is never "On": the disabled toggle says so.
    const streamingOn = view.source !== 'none' && view.value !== false;
    return (
      <div data-session-param-row className="flex items-center gap-2 py-1">
        {choiceSelect(
          t('settings.sessionParameters.streamingLabel'),
          view.choice,
          (choice) => handleFieldChoice('streaming', choice),
        )}
        {fieldLabel(
          t('settings.sessionParameters.streamingLabel'),
          t('settings.sessionParameters.streamingHelp'),
          refused,
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => handleFieldValue('streaming', !streamingOn)}
          disabled={refused}
          className={cn(
            'px-2.5 py-1 text-[11px] rounded-md transition-colors',
            streamingOn
              ? 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400'
              : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
            refused && 'opacity-50 cursor-not-allowed',
          )}
        >
          {refused
            ? t('settings.sessionParameters.choiceDoNotSend')
            : streamingOn
              ? t('settings.sessionParameters.streamingOn')
              : t('settings.sessionParameters.streamingOff')}
        </button>
        {sourceTag(view)}
      </div>
    );
  };

  const thinkingField = () => (
    <div data-session-param-row className="flex items-center gap-2 py-1">
      <div className="flex items-center gap-1.5 w-28 shrink-0">
        <Label className="text-xs text-slate-600 dark:text-slate-300">
          {t('modelParams.thinkingLevel')}
        </Label>
        <Tooltip>
          <TooltipTrigger asChild>
            <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
          </TooltipTrigger>
          <TooltipContent>
            <p className="text-[11px]">{t('modelParams.thinkingLevel.help')}</p>
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="flex-1 flex flex-wrap items-center justify-end gap-2">
        {thinkingTiers.length === 0 && (
          <span className="text-[11px] text-slate-400 dark:text-slate-500">
            {t('modelParams.thinkingLevel.unverified')}
          </span>
        )}
        <select
          aria-label={t('modelParams.thinkingLevel')}
          className="h-7 rounded-md border border-slate-300 bg-white px-2 text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          value={thinkingChoice}
          onChange={(e) => {
            const next = withSessionThinkingChoice(
              patchRef.current,
              e.target.value as SessionThinkingChoice,
            );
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
  );

  const stopSequencesField = () => {
    const view = fieldView('stopSequences');
    const refused = view.source === 'none';
    const stops = Array.isArray(view.value) ? (view.value as string[]) : [];
    const addStopSequence = () => {
      const stop = newStopSequence.trim();
      if (!stop) return;
      setNewStopSequence('');
      handleFieldValue('stopSequences', [...stops, stop]);
    };
    return (
      <div className="flex items-start gap-2 py-1">
        {choiceSelect('Stop sequences', view.choice, (choice) =>
          handleFieldChoice('stopSequences', choice),
        )}
        <div className="flex items-center gap-1.5 w-28 shrink-0 pt-1">
          <Label
            className={cn(
              'text-xs',
              refused ? 'text-slate-400' : 'text-slate-600 dark:text-slate-300',
            )}
          >
            Stop sequences
          </Label>
          <Tooltip>
            <TooltipTrigger asChild>
              <HelpCircle className="w-3 h-3 text-slate-400 cursor-help" />
            </TooltipTrigger>
            <TooltipContent>
              <p className="text-[11px]">
                {t('modelParams.stopSequencesHelp')}
              </p>
            </TooltipContent>
          </Tooltip>
        </div>
        <div className="flex-1 min-w-0 max-md:basis-full space-y-1">
          <div className="flex items-center gap-1.5">
            <Input
              value={newStopSequence}
              onChange={(e) => setNewStopSequence(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addStopSequence();
                }
              }}
              placeholder={t('modelParams.stopSequencePlaceholder')}
              className="flex-1 h-7 min-w-0 text-xs"
              disabled={refused}
            />
            <button
              type="button"
              onClick={addStopSequence}
              disabled={refused || !newStopSequence.trim()}
              className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 disabled:opacity-40 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {stops.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {stops.map((sequence, index) => (
                <span
                  key={`${sequence}-${index}`}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100/80 text-slate-600 dark:bg-white/10 dark:text-slate-300"
                >
                  <span className="text-[11px]">{sequence}</span>
                  <button
                    type="button"
                    onClick={() =>
                      handleFieldValue(
                        'stopSequences',
                        stops.filter((_, i) => i !== index),
                      )
                    }
                    className="ml-0.5 text-slate-400 hover:text-rose-500 transition-colors"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        {sourceTag(view)}
      </div>
    );
  };

  const formatField = () => {
    const view = fieldView('format');
    return (
      <div data-session-param-row className="flex items-center gap-2 py-1">
        {choiceSelect(
          t('settings.sessionParameters.formatLabel'),
          view.choice,
          (choice) => handleFieldChoice('format', choice, 'json'),
        )}
        {fieldLabel(
          t('settings.sessionParameters.formatLabel'),
          t('settings.sessionParameters.formatHelp'),
          view.source === 'none',
        )}
        <div className="flex-1" />
        {view.choice === 'custom' && (
          <span className="text-[11px] text-slate-500">
            {String(view.value)}
          </span>
        )}
        {sourceTag(view)}
      </div>
    );
  };

  const customParametersSection = () => (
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
          className="flex flex-wrap items-center gap-2 p-2 bg-slate-50/50 dark:bg-slate-800/30 rounded-md"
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
                updateCustomParameter(index, 'asString', Boolean(checked))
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
  );

  const previewSection = () => (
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
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-mobile-dialog={android ? 'session' : undefined}
        className={cn(
          'grid-cols-1 max-w-4xl p-0 overflow-hidden bg-white dark:bg-slate-900 border-0 shadow-xl',
          android
            ? 'flex h-[calc(100dvh-1rem)] max-h-[calc(100dvh-1rem)] w-[calc(100dvw-1rem)] max-w-none flex-col gap-0 rounded-2xl'
            : 'w-[96vw] sm:w-[85vw]',
        )}
      >
        {/* Header - 紧凑精致 */}
        <DialogHeader
          className={cn(
            'border-b border-slate-100 dark:border-slate-800/60',
            android ? 'shrink-0 px-4 py-3' : 'px-5 py-3',
          )}
        >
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
        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as any)}
          className={android ? 'flex min-h-0 flex-1 flex-col' : undefined}
        >
          <div className={android ? 'shrink-0 px-4 pt-3' : 'px-5 pt-2'}>
            <TabsList
              className={cn(
                'h-8 p-0.5 bg-slate-100/80 dark:bg-slate-800/60 rounded-md',
                android && 'h-11 w-full',
              )}
            >
              <TabsTrigger
                value="prompt"
                className={cn(
                  'rounded-md data-[state=active]:bg-white dark:data-[state=active]:bg-slate-700 data-[state=active]:shadow-sm',
                  android
                    ? 'min-h-10 flex-1 px-4 py-2 text-sm'
                    : 'px-4 py-1 text-xs',
                )}
              >
                {t('settings.sessionParameters.tabPrompt')}
              </TabsTrigger>
              <TabsTrigger
                value="params"
                className={cn(
                  'rounded-md data-[state=active]:bg-white dark:data-[state=active]:bg-slate-700 data-[state=active]:shadow-sm',
                  android
                    ? 'min-h-10 flex-1 px-4 py-2 text-sm'
                    : 'px-4 py-1 text-xs',
                )}
              >
                {t('settings.sessionParameters.tabParams')}
              </TabsTrigger>
            </TabsList>
          </div>

          {/* 提示词页：左侧侧边栏 + 右侧编辑区 */}
          <TabsContent
            value="prompt"
            className={
              android
                ? 'mt-0 flex min-h-0 flex-1 flex-col overflow-hidden'
                : 'mt-0'
            }
          >
            <div
              className={
                android
                  ? 'flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 pb-3'
                  : 'px-5 pb-4 h-[60vh] flex gap-4'
              }
            >
              {/* Sidebar - 更精致 */}
              <div
                className={cn(
                  'shrink-0 border border-slate-200/60 dark:border-slate-700/40 rounded-lg overflow-hidden flex flex-col bg-slate-50/30 dark:bg-slate-800/20',
                  android ? 'h-44 w-full' : 'w-64 h-full',
                )}
              >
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
                      className={cn(
                        'pl-8 bg-white dark:bg-slate-800 border-slate-200/60 dark:border-slate-700/40 rounded-md',
                        android ? 'h-11 text-base' : 'h-7 text-xs',
                      )}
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
              <div
                className={
                  android
                    ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                    : 'flex-1 h-full flex flex-col overflow-hidden'
                }
              >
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

          {/* Parameters tab: the lead fields first, the rest behind a disclosure */}
          <TabsContent
            value="params"
            className={
              android
                ? 'mt-0 flex min-h-0 flex-1 flex-col overflow-hidden'
                : 'mt-0'
            }
          >
            <TooltipProvider>
              {/* Until a load for the current identity answers, the whole parameter
                  surface is inert: no edit and no reset can land against the previous
                  identity's state. The prompt tab stays outside this gate. */}
              <fieldset disabled={!ready} className="min-w-0 border-0 p-0 m-0">
                <div
                  className={cn(
                    'px-3 sm:px-5 py-3 space-y-2 overflow-y-auto',
                    android
                      ? 'min-h-0 flex-1 px-4 max-md:[&_input[type=range]]:min-w-[45%]'
                      : 'h-[min(60vh,calc(100dvh-13rem))] max-md:[&_div.py-1]:flex-wrap max-md:[&_input[type=range]]:min-w-[45%]',
                  )}
                >
                  {thinkingField()}
                  {managedNumberField(
                    'temperature',
                    'Temperature',
                    t('settings.sessionParameters.temperatureHelp'),
                    MODEL_PARAMETER_LIMITS.temperature,
                  )}
                  {managedNumberField(
                    'maxTokens',
                    'Max Tokens',
                    t('settings.sessionParameters.maxTokensHelp'),
                    MODEL_PARAMETER_LIMITS.maxTokens,
                    true,
                    t('settings.sessionParameters.maxTokensAutomatic'),
                  )}
                  {streamingField()}

                  <details className="group mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60">
                    <summary className="flex items-center gap-1.5 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden text-xs font-medium text-slate-600 dark:text-slate-300 py-1">
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 transition-transform group-open:rotate-180" />
                      {t('settings.sessionParameters.advancedSection')}
                    </summary>
                    <div className="space-y-2 pt-2">
                      {managedNumberField(
                        'topP',
                        'Top P',
                        t('settings.sessionParameters.topPHelp'),
                        MODEL_PARAMETER_LIMITS.topP,
                      )}
                      {providerSupport.topK &&
                        managedNumberField(
                          'topK',
                          'Top K',
                          t('settings.sessionParameters.topKHelp'),
                          MODEL_PARAMETER_LIMITS.topK,
                          true,
                        )}
                      {providerSupport.minP &&
                        managedNumberField(
                          'minP',
                          'Min P',
                          t('settings.sessionParameters.minPHelp'),
                          MODEL_PARAMETER_LIMITS.minP,
                        )}
                      {managedNumberField(
                        'frequencyPenalty',
                        'Frequency Penalty',
                        t('settings.sessionParameters.frequencyPenaltyHelp'),
                        MODEL_PARAMETER_LIMITS.frequencyPenalty,
                      )}
                      {managedNumberField(
                        'presencePenalty',
                        'Presence Penalty',
                        t('settings.sessionParameters.presencePenaltyHelp'),
                        MODEL_PARAMETER_LIMITS.presencePenalty,
                      )}
                      {stopSequencesField()}
                      {providerSupport.format && formatField()}
                      {customParametersSection()}
                      {previewSection()}
                    </div>
                  </details>
                </div>
              </fieldset>
            </TooltipProvider>
          </TabsContent>
        </Tabs>

        {/* Footer - 精致紧凑 */}
        <DialogFooter
          className={cn(
            'border-t border-slate-100 dark:border-slate-800/60 bg-slate-50/30 dark:bg-slate-800/10',
            android ? 'shrink-0 flex-wrap gap-2 px-4 py-3' : 'px-5 py-2',
          )}
        >
          <div className="flex items-center gap-1.5 w-full">
            {activeTab === 'params' ? (
              <button
                onClick={handleResetToInheritance}
                disabled={!ready}
                className="flex items-center gap-1 px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
              >
                <RotateCcw className="w-3 h-3" />
                {t('settings.sessionParameters.resetToInheritance')}
              </button>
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
