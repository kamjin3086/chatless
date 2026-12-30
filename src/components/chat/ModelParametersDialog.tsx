'use client';

import { useState, useEffect, useMemo, type CSSProperties } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import {
  X,
  Plus,
  RotateCcw,
  Settings,
  Check,
  HelpCircle,
  ChevronDown,
} from 'lucide-react';
import { ModelParametersService } from '@/lib/model-parameters';
import type { ModelParameters } from '@/types/model-params';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_LIMITS,
} from '@/types/model-params';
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
  thinkingCacheNotice,
  validateThinkingRequest,
} from '@/lib/chat/thinkingRequestValidation';
import {
  resolveAdvancedOptions,
  rowsFromAdvancedOptions,
  type CustomParameterRow,
} from '@/lib/chat/advancedParameterMerge';
import { useTranslation } from '@/i18n/useTranslation';
import { useAndroidChatNavigation } from './androidChatNavigation';
import { cn } from '@/lib/utils';
import type { TranslationKey } from '@/i18n/types';

// 自定义参数接口: the shared row shape. `raw` keeps a loaded value verbatim
// until the row's text is edited, so opaque JSON survives the dialog.
type CustomParameter = CustomParameterRow;

function calcPercent(value: number, min: number, max: number) {
  if (max === min) return 0;
  return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
}

/**
 * The max-output row's three states. On the wire automatic and a refusal look alike -
 * neither puts `max_tokens` on it - but the bag keeps them apart, and an unchecked box
 * alone cannot say which one the baseline is in.
 */
export type MaxTokensState = 'automatic' | 'notSent' | 'manual';

export function maxTokensState(parameters: ModelParameters): MaxTokensState {
  if (parameters.enableMaxTokens === true) return 'manual';
  if (parameters.enableMaxTokens === false) return 'notSent';
  return 'automatic';
}

/**
 * The three-way state's write side. Manual turns the switch on, not-sent turns it
 * off, and automatic removes the property itself - not a false, not an undefined
 * leftover - so the bag goes back to saying nothing about output length and the
 * advanced JSON's maxTokens (if any) is what the send path decides from.
 */
export function withMaxTokensState(
  parameters: ModelParameters,
  state: MaxTokensState,
): ModelParameters {
  const next: ModelParameters = { ...parameters };
  if (state === 'manual') next.enableMaxTokens = true;
  else if (state === 'notSent') next.enableMaxTokens = false;
  else delete next.enableMaxTokens;
  return next;
}

/** Keys that stay in the raw JSON editor and never become custom rows: the managed
 * fields the controls own, and the model's thinking-carrier declaration. Each of
 * them has the editor as its one source, so a structured declaration is edited
 * where it can stay structured (#128) and no row can ever overwrite it. */
const JSON_ONLY_ADVANCED_KEYS = [
  'temperature',
  'maxTokens',
  'topP',
  'topK',
  'minP',
  'frequencyPenalty',
  'presencePenalty',
  'stopSequences',
  'thinkingCarrier',
];

/**
 * The dialog state a stored bag becomes. Pure on purpose: the load effect is the service
 * read plus this derivation, so opening the panel cannot write an opinion the user did
 * not make. A null bag - nothing stored - starts from the system defaults with no custom
 * rows, the same starting point the dialog has always shown.
 */
export function deriveModelDialogState(bag: ModelParameters | null): {
  parameters: ModelParameters;
  saved: ModelParameters | null;
  stopSequences: string[];
  customParameters: CustomParameter[];
  advancedJsonText: string;
} {
  if (!bag) {
    return {
      parameters: DEFAULT_MODEL_PARAMETERS,
      saved: null,
      stopSequences: [],
      customParameters: [],
      advancedJsonText: '{}',
    };
  }
  const adv = bag.advancedOptions || {};
  // One source per saved key: the JSON-only keys stay in the raw editor, every
  // other key becomes a value-faithful row and is never also in the editor, so a
  // row edit cannot overwrite a JSON edit and a deleted row cannot resurrect from
  // it. The rows carry the stored value, so an opaque value survives untouched.
  const jsonOnly: Record<string, any> = {};
  for (const [key, value] of Object.entries(adv)) {
    if (JSON_ONLY_ADVANCED_KEYS.includes(key)) jsonOnly[key] = value;
  }
  const customParameters = rowsFromAdvancedOptions(adv).filter(
    (row) => !JSON_ONLY_ADVANCED_KEYS.includes(row.key),
  );
  return {
    parameters: bag,
    saved: bag,
    stopSequences: bag.stopSequences || [],
    customParameters,
    advancedJsonText: JSON.stringify(jsonOnly, null, 2),
  };
}

/**
 * The preview is the send path's own assembly of exactly what this dialog would write -
 * the managed switches plus the advanced JSON and custom rows as one merged bag - so an
 * unset switch cannot look enabled here, a field cannot be previewed but never sent, and
 * the JSON types the user wrote survive into the preview untouched. The output budget
 * converges on top, exactly as the send path does: a refusal forbids the option no matter
 * what the advanced JSON says, a manual value is clamped to the effective window, and the
 * window itself stays visible for the context manager.
 */
export function buildModelPreviewOptions(
  parameters: ModelParameters,
  stopSequences: string[],
  advanced: Record<string, any>,
): Record<string, any> {
  const options = ModelParametersService.convertToChatOptions({
    ...parameters,
    stopSequences,
    advancedOptions: advanced,
  });
  return ModelParametersService.applyOutputBudget(
    options,
    ModelParametersService.resolveBudgetParameters(parameters, null),
  );
}

function ParamHelp({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" className="max-w-xs">
        <p>{text}</p>
      </TooltipContent>
    </Tooltip>
  );
}

function sliderTrackStyle(
  enabled: boolean,
  value: number,
  min: number,
  max: number,
): CSSProperties {
  const pct = calcPercent(value, min, max);
  if (!enabled) return { background: 'rgba(148, 163, 184, 0.22)' };
  return {
    background: `linear-gradient(to right, var(--glass-accent) 0%, var(--glass-accent) ${pct}%, rgba(148, 163, 184, 0.22) ${pct}%, rgba(148, 163, 184, 0.22) 100%)`,
  };
}

function ParamSliderRow({
  enabled,
  onEnabledChange,
  label,
  help,
  min,
  max,
  step,
  value,
  onChange,
  inputMin,
  inputMax,
}: {
  /** Omit `onEnabledChange` for a parameter that has no on/off state. */
  enabled?: boolean;
  onEnabledChange?: (v: boolean) => void;
  label: string;
  help: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  inputMin: number;
  inputMax: number;
}) {
  // Only an explicit switch is on. A stored bag with no switch is "not chosen", and
  // showing it as on made the dialog look like it would send a default it would not.
  const on = onEnabledChange ? enabled === true : true;
  return (
    <div data-param-row className="flex items-center gap-2.5 min-w-0">
      {onEnabledChange ? (
        <Checkbox
          checked={on}
          onCheckedChange={(checked) => onEnabledChange(Boolean(checked))}
        />
      ) : (
        <span className="w-4 shrink-0" aria-hidden />
      )}
      <div className="flex items-center gap-1.5 w-44 shrink-0 min-w-0">
        <Label className="text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
          {label}
        </Label>
        <ParamHelp text={help} />
      </div>
      <input
        type="range"
        className="param-slider flex-1 min-w-0 h-1.5 rounded-full appearance-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={!on}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={sliderTrackStyle(on, value, min, max)}
      />
      <Input
        type="number"
        className="w-[4.75rem] h-7 shrink-0 px-2 text-xs tabular-nums"
        min={inputMin}
        max={inputMax}
        step={step}
        value={value}
        disabled={!on}
        onChange={(e) => onChange(parseFloat(e.target.value || '0'))}
      />
    </div>
  );
}

/**
 * The max-output row: a three-way state select replaces the old checkbox, because an
 * unchecked box cannot tell "the server decides" (automatic) from "never send" (a
 * refusal) - and the two are different bags on the wire. The slider and number input
 * stay, but only a manual choice makes them live.
 */
function ParamMaxTokensRow({
  state,
  onStateChange,
  label,
  help,
  options,
  min,
  max,
  step,
  value,
  onChange,
  inputMin,
  inputMax,
}: {
  state: MaxTokensState;
  onStateChange: (state: MaxTokensState) => void;
  label: string;
  help: string;
  options: { value: MaxTokensState; label: string }[];
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  inputMin: number;
  inputMax: number;
}) {
  const on = state === 'manual';
  return (
    <div data-param-row className="flex items-center gap-2.5 min-w-0">
      <select
        aria-label={label}
        value={state}
        onChange={(e) => onStateChange(e.target.value as MaxTokensState)}
        className="h-7 w-24 shrink-0 rounded-md border border-slate-300 bg-white px-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <div className="flex items-center gap-1.5 w-44 shrink-0 min-w-0">
        <Label className="text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
          {label}
        </Label>
        <ParamHelp text={help} />
      </div>
      <input
        type="range"
        className="param-slider flex-1 min-w-0 h-1.5 rounded-full appearance-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={!on}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={sliderTrackStyle(on, value, min, max)}
      />
      <Input
        type="number"
        className="w-[4.75rem] h-7 shrink-0 px-2 text-xs tabular-nums"
        min={inputMin}
        max={inputMax}
        step={step}
        value={value}
        disabled={!on}
        onChange={(e) => onChange(parseFloat(e.target.value || '0'))}
      />
    </div>
  );
}

function ParamToggleRow({
  enabled,
  onEnabledChange,
  label,
  help,
  value,
  onValueChange,
}: {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  label: string;
  help: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
}) {
  return (
    <div data-param-row className="flex items-center gap-2.5 min-w-0">
      <Checkbox
        checked={enabled}
        onCheckedChange={(checked) => onEnabledChange(Boolean(checked))}
      />
      <div className="flex items-center gap-1.5 w-44 shrink-0 min-w-0">
        <Label className="text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
          {label}
        </Label>
        <ParamHelp text={help} />
      </div>
      <div className="flex-1" />
      <Switch
        size="sm"
        checked={value}
        onCheckedChange={onValueChange}
        disabled={!enabled}
      />
    </div>
  );
}

/**
 * Same row shape as the toggles and sliders, with a dropdown instead of a switch. Used
 * by the thinking level, whose choices come from the mapping table rather than a slider
 * range; `unavailableHint` replaces the control when nothing has been verified for this
 * provider and model.
 */
function ParamSelectRow({
  enabled,
  onEnabledChange,
  label,
  help,
  value,
  options,
  onValueChange,
  unavailableHint,
}: {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  label: string;
  help: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onValueChange: (v: string) => void;
  unavailableHint?: string;
}) {
  return (
    <div data-param-row className="flex items-center gap-2.5 min-w-0">
      <Checkbox
        checked={enabled}
        onCheckedChange={(checked) => onEnabledChange(Boolean(checked))}
      />
      <div className="flex items-center gap-1.5 w-44 shrink-0 min-w-0">
        <Label className="text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
          {label}
        </Label>
        <ParamHelp text={help} />
      </div>
      <div className="flex-1" />
      {unavailableHint ? (
        <span className="text-xs text-slate-400 dark:text-slate-500">
          {unavailableHint}
        </span>
      ) : (
        <select
          className="h-8 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          disabled={!enabled}
          value={value}
          onChange={(e) => onValueChange(e.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

interface ModelParametersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerName: string;
  modelId: string;
  modelLabel?: string;
}

export function ModelParametersDialog({
  open,
  onOpenChange,
  providerName,
  modelId,
  modelLabel,
}: ModelParametersDialogProps) {
  const t = useTranslation();
  const android = Boolean(useAndroidChatNavigation());
  const [parameters, setParameters] = useState<ModelParameters>(
    DEFAULT_MODEL_PARAMETERS,
  );
  const [stopSequences, setStopSequences] = useState<string[]>([]);
  const [newStopSequence, setNewStopSequence] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [customParameters, setCustomParameters] = useState<CustomParameter[]>(
    [],
  );
  const [savedParameters, setSavedParameters] =
    useState<ModelParameters | null>(null);
  const [advancedEditorOpen, setAdvancedEditorOpen] = useState(false);
  const [advancedJsonText, setAdvancedJsonText] = useState<string>('{}');
  const [advancedJsonError, setAdvancedJsonError] = useState<string>('');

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

  // 加载保存的参数
  useEffect(() => {
    if (open && providerName && modelId) {
      loadModelParameters();
    }
  }, [open, providerName, modelId]);

  // Compare editor state, not just numeric values: an unchanged value can
  // still move from automatic to manual or explicitly not sent.
  const baseline = useMemo(
    () => deriveModelDialogState(savedParameters),
    [savedParameters],
  );
  const hasChanges =
    JSON.stringify(parameters) !== JSON.stringify(baseline.parameters) ||
    JSON.stringify(stopSequences) !== JSON.stringify(baseline.stopSequences) ||
    JSON.stringify(customParameters) !==
      JSON.stringify(baseline.customParameters) ||
    advancedJsonText !== baseline.advancedJsonText;

  const loadModelParameters = async () => {
    if (!providerName || !modelId) {
      return;
    }

    try {
      // The same bag a send reads: cleaned at the storage boundary, migrated once, and null
      // when nothing is stored, so a hand-edited value the wire drops is no longer shown as a
      // choice (#144). A value that cleaned to nothing still sits next to an enabled switch -
      // that paired representation is #140, not this read.
      const savedParams = await ModelParametersService.getModelParametersOrNull(
        providerName,
        modelId,
      );
      // The derivation is pure and the read above is the only service call: opening the
      // panel never writes an opinion the user did not make.
      const state = deriveModelDialogState(savedParams);
      setParameters(state.parameters);
      setStopSequences(state.stopSequences);
      setSavedParameters(state.saved);
      setAdvancedJsonText(state.advancedJsonText);
      setCustomParameters(state.customParameters);
    } catch (error) {
      console.error('加载模型参数失败:', error);
      setParameters(DEFAULT_MODEL_PARAMETERS);
      setStopSequences([]);
      setSavedParameters(null);
      setCustomParameters([]);
    }
  };

  const handleSave = async () => {
    setIsLoading(true);
    try {
      // The one merge the preview uses too. Malformed or non-object JSON is
      // refused here with the reason already on screen, and nothing is written
      // over what is stored.
      const resolved = resolveAdvancedOptions(
        advancedJsonText,
        customParameters,
      );
      if (!resolved.ok) {
        setAdvancedJsonError(
          resolved.error === 'notAnObject'
            ? t('modelParams.advancedMustBeObject')
            : resolved.detail || t('modelParams.invalidJson'),
        );
        setIsLoading(false);
        return;
      }
      setAdvancedJsonError('');

      const configToSave = {
        ...parameters,
        stopSequences,
        advancedOptions: resolved.advanced,
      };
      // A combination this API refuses is refused here, with the reason already on screen
      // next to the control. Nothing is clamped, lowered or dropped on the way in: the
      // user changes one of the two values, or accepts the consequence.
      const blocking = validateThinkingRequest({
        providerName,
        modelId,
        level: effectiveThinkingLevel,
        maxOutputTokens: parameters.maxTokens,
        advanced: configToSave.advancedOptions,
      });
      if (blocking?.kind === 'blocked') {
        setIsLoading(false);
        return;
      }
      // What is written is what this dialog read (cleaned) plus what the user changed here: a
      // hand-edited value the boundary rejected is not written back. Round-tripping it would
      // restore the split #144 removed. The save goes through the service so the bag reaches
      // storage in the versioned shape every reader decodes (#173) - a direct store write
      // would put an unversioned bag back into a store that now speaks v2.
      await ModelParametersService.setModelParameters(
        providerName,
        modelId,
        configToSave,
      );
      onOpenChange(false);
    } catch (error) {
      console.error('保存模型参数失败:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleReset = () => {
    setParameters(DEFAULT_MODEL_PARAMETERS);
    setStopSequences([]);
    setSavedParameters(null);
    setAdvancedJsonText('{}');
    setCustomParameters([]);
  };

  const handleClearSession = () => {
    setParameters(DEFAULT_MODEL_PARAMETERS);
    setStopSequences([]);
    setSavedParameters(null);
    setAdvancedJsonText('{}');
    setCustomParameters([]);
  };

  const addStopSequence = () => {
    if (
      newStopSequence.trim() &&
      !stopSequences.includes(newStopSequence.trim())
    ) {
      setStopSequences([...stopSequences, newStopSequence.trim()]);
      setParameters((prev) => ({ ...prev, enableStopSequences: true }));
      setNewStopSequence('');
    }
  };

  const removeStopSequence = (index: number) => {
    setStopSequences(stopSequences.filter((_, i) => i !== index));
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addStopSequence();
    }
  };

  // The request as it would go out: a level here plus whatever the raw JSON and the
  // custom rows add. The advisory below reads this, and saving refuses the same thing the
  // screen says, so the two can never disagree.
  const effectiveThinkingLevel: ThinkingLevel =
    parameters.enableThinkingLevel === true
      ? (parameters.thinkingLevel ?? 'auto')
      : 'auto';
  const pendingAdvanced = useMemo(
    () => resolveAdvancedOptions(advancedJsonText, customParameters).advanced,
    [advancedJsonText, customParameters],
  );
  // #128: the tier list follows the same bag the send reads. A declaration in the
  // advanced JSON names the field this endpoint reads, so the picker offers the tiers
  // that field can express; with none, an endpoint the table has never met still gets
  // the generic tiers, and one the table declined stays empty.
  const declaredCarrier = activeThinkingCarrier(
    providerName,
    modelId,
    pendingAdvanced.thinkingCarrier,
  );
  const thinkingTiers = supportedThinkingLevels(
    providerName,
    modelId,
    declaredCarrier,
  );
  const levelLabel = (level: ThinkingLevel) => {
    if (declaredCarrier?.field === 'enable_thinking') {
      if (level === 'off') return t('thinkingCarrier.off');
      if (level === 'medium') return t('thinkingCarrier.on');
    }
    return level === 'auto'
      ? t('modelParams.thinkingLevel.auto')
      : t(`thinkingLevel.${level}` as TranslationKey);
  };
  const thinkingIssue = useMemo(
    () =>
      validateThinkingRequest({
        providerName,
        modelId,
        level: effectiveThinkingLevel,
        maxOutputTokens: parameters.maxTokens,
        advanced: pendingAdvanced,
      }),
    [
      providerName,
      modelId,
      effectiveThinkingLevel,
      parameters.maxTokens,
      pendingAdvanced,
    ],
  );
  const thinkingCacheHint = useMemo(
    () =>
      thinkingCacheNotice({
        providerName,
        modelId,
        level: effectiveThinkingLevel,
      }),
    [providerName, modelId, effectiveThinkingLevel],
  );

  const addCustomParameter = () => {
    setCustomParameters((prev) => [
      ...prev,
      { key: '', value: '', asString: false },
    ]);
  };

  const updateCustomParameter = (
    index: number,
    field: keyof CustomParameter,
    value: any,
  ) => {
    setCustomParameters((prev) =>
      prev.map((param, i) => {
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
    setCustomParameters((prev) => prev.filter((_, i) => i !== index));
  };

  // The max-output row names the state the bag is in: an unchecked box alone cannot tell
  // "the server decides" from "the user refused".
  const maxTokensRowState = maxTokensState(parameters);

  // 生成预览JSON。Use the same assembly the send path uses, so an unset switch cannot
  // look enabled here, a field cannot be previewed but never sent, and the preview shows
  // the advanced JSON and custom rows exactly as this dialog would save them.
  const previewJson = buildModelPreviewOptions(
    parameters,
    stopSequences,
    pendingAdvanced,
  );

  // Watch the advanced JSON with the same refusal the save applies, so the message
  // under the editor and the save can never disagree.
  useEffect(() => {
    const resolved = resolveAdvancedOptions(advancedJsonText, customParameters);
    if (resolved.ok) {
      setAdvancedJsonError('');
    } else if (resolved.error === 'notAnObject') {
      setAdvancedJsonError(t('modelParams.advancedMustBeObject'));
    } else {
      setAdvancedJsonError(resolved.detail || t('modelParams.invalidJson'));
    }
  }, [advancedJsonText, customParameters, t]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-mobile-dialog={android ? 'model' : undefined}
        className={cn(
          'grid-cols-1 max-w-4xl p-0 overflow-hidden',
          android
            ? 'flex h-[calc(100dvh-0.75rem)] max-h-[calc(100dvh-0.75rem)] w-[calc(100dvw-0.75rem)] max-w-none flex-col gap-0 rounded-2xl'
            : 'max-h-[95dvh]',
        )}
      >
        {/* Header */}
        <DialogHeader
          className={cn(
            'border-b border-slate-200/40 dark:border-slate-700/40',
            android ? 'shrink-0 px-4 py-3' : 'px-5 py-3.5',
          )}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <Settings className="w-4 h-4 mt-0.5 shrink-0 text-slate-500 dark:text-slate-400" />
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold text-slate-800 dark:text-slate-100">
                {t('modelParams.title')}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t('modelParams.description')}
              </DialogDescription>
              <p
                className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate"
                title={modelLabel || modelId}
              >
                {modelLabel || modelId}
                {hasChanges ? ` · ${t('modelParams.modified')}` : ''}
              </p>
              <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                {t('modelParams.defaultsHelp')}
              </p>
            </div>
          </div>
        </DialogHeader>

        {/* Content */}
        <TooltipProvider delayDuration={200}>
          <div
            className={
              android
                ? 'min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3'
                : 'px-3 sm:px-5 py-3 space-y-2.5 max-h-[min(60vh,calc(95dvh-13rem))] overflow-y-auto max-sm:[&_.flex]:flex-wrap max-sm:[&_.param-slider]:min-w-[45%] max-sm:[&_.w-44]:w-36'
            }
          >
            {/* No thinking-boolean row: #100 retired its entry point, and a value left
                over from before is translated on read (src/lib/chat/thinkingScope). */}

            {/* Thinking level: nothing sent = the model decides; an unverified model is
                told so rather than offered tiers */}
            <ParamSelectRow
              enabled={parameters.enableThinkingLevel === true}
              onEnabledChange={(v) =>
                setParameters((prev) => ({
                  ...prev,
                  enableThinkingLevel: v,
                }))
              }
              label={t('modelParams.thinkingLevel')}
              help={t('modelParams.thinkingLevel.help')}
              value={parameters.thinkingLevel ?? 'auto'}
              options={[
                { value: 'auto', label: levelLabel('auto') },
                ...thinkingTiers.map((level) => ({
                  value: level,
                  label: levelLabel(level),
                })),
              ]}
              onValueChange={(v) =>
                setParameters((prev) => ({
                  ...prev,
                  thinkingLevel: v as ThinkingLevel,
                }))
              }
              unavailableHint={
                thinkingTiers.length === 0
                  ? t('modelParams.thinkingLevel.unverified')
                  : undefined
              }
            />
            {thinkingIssue?.kind === 'blocked' && (
              <p className="text-xs text-rose-500">
                {t(thinkingIssue.key as TranslationKey)}
              </p>
            )}
            {thinkingIssue?.kind === 'warn' && (
              <p className="text-xs text-amber-500">
                {t(thinkingIssue.key as TranslationKey)}
              </p>
            )}
            {thinkingCacheHint && (
              <p className="text-xs text-slate-400">
                {t(thinkingCacheHint as TranslationKey)}
              </p>
            )}
            <ParamSliderRow
              enabled={parameters.enableTemperature === true}
              onEnabledChange={(v) =>
                setParameters((prev) => ({ ...prev, enableTemperature: v }))
              }
              label="Temperature"
              help={t('modelParams.temperatureHelp')}
              min={MODEL_PARAMETER_LIMITS.temperature.min}
              max={MODEL_PARAMETER_LIMITS.temperature.max}
              step={MODEL_PARAMETER_LIMITS.temperature.step}
              value={parameters.temperature || 0}
              onChange={(v) =>
                setParameters((prev) => ({ ...prev, temperature: v }))
              }
              inputMin={MODEL_PARAMETER_LIMITS.temperature.inputMin}
              inputMax={MODEL_PARAMETER_LIMITS.temperature.inputMax}
            />
            <ParamMaxTokensRow
              state={maxTokensRowState}
              onStateChange={(state) =>
                setParameters((prev) => withMaxTokensState(prev, state))
              }
              label="Max Tokens"
              help={t('modelParams.maxTokensHelp')}
              options={[
                {
                  value: 'automatic',
                  label: t('modelParams.maxTokensAutomatic'),
                },
                { value: 'manual', label: t('modelParams.maxTokensManual') },
                {
                  value: 'notSent',
                  label: t('modelParams.maxTokensNotSent'),
                },
              ]}
              min={MODEL_PARAMETER_LIMITS.maxTokens.min}
              max={MODEL_PARAMETER_LIMITS.maxTokens.max}
              step={MODEL_PARAMETER_LIMITS.maxTokens.step}
              value={parameters.maxTokens || 0}
              onChange={(v) =>
                setParameters((prev) => ({ ...prev, maxTokens: Math.round(v) }))
              }
              inputMin={MODEL_PARAMETER_LIMITS.maxTokens.inputMin}
              inputMax={MODEL_PARAMETER_LIMITS.maxTokens.inputMax}
            />
            <ParamToggleRow
              enabled={(parameters as any).enableStreaming !== false}
              onEnabledChange={(v) =>
                setParameters(
                  (prev) => ({ ...prev, enableStreaming: v }) as any,
                )
              }
              label={t('modelParams.stream')}
              help={t('modelParams.streamHelp')}
              value={(parameters as any).streaming !== false}
              onValueChange={(v) =>
                setParameters((prev) => ({ ...prev, streaming: v }) as any)
              }
            />
            <details className="group mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60">
              <summary className="flex items-center gap-1.5 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden text-xs font-medium text-slate-600 dark:text-slate-300 py-1">
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 transition-transform group-open:rotate-180" />
                {t('modelParams.advancedSection')}
              </summary>
              <div className="space-y-2 pt-2">
                <ParamSliderRow
                  label="Context Window"
                  help={t('modelParams.contextWindowHelp')}
                  min={MODEL_PARAMETER_LIMITS.contextWindow.min}
                  max={MODEL_PARAMETER_LIMITS.contextWindow.max}
                  step={MODEL_PARAMETER_LIMITS.contextWindow.step}
                  value={parameters.contextWindow || 0}
                  onChange={(v) =>
                    setParameters((prev) => ({
                      ...prev,
                      contextWindow: Math.round(v) || undefined,
                    }))
                  }
                  inputMin={MODEL_PARAMETER_LIMITS.contextWindow.inputMin}
                  inputMax={MODEL_PARAMETER_LIMITS.contextWindow.inputMax}
                />
                {typeof parameters.observedContextWindow === 'number' &&
                  parameters.observedContextWindow > 0 && (
                    <div className="px-3 pb-2 text-[10px] text-slate-400 dark:text-slate-500">
                      {t('modelParams.observedContextWindow').replace(
                        '{0}',
                        parameters.observedContextWindow.toLocaleString(),
                      )}
                      {parameters.contextWindow &&
                      parameters.contextWindow !==
                        parameters.observedContextWindow
                        ? ` · ${t('modelParams.effectiveContextWindow').replace('{0}', Math.min(parameters.contextWindow, parameters.observedContextWindow).toLocaleString())}`
                        : ''}
                    </div>
                  )}
                <ParamSliderRow
                  enabled={parameters.enableTopP === true}
                  onEnabledChange={(v) =>
                    setParameters((prev) => ({ ...prev, enableTopP: v }))
                  }
                  label="Top P"
                  help={t('modelParams.topPHelp')}
                  min={MODEL_PARAMETER_LIMITS.topP.min}
                  max={MODEL_PARAMETER_LIMITS.topP.max}
                  step={MODEL_PARAMETER_LIMITS.topP.step}
                  value={parameters.topP || 0}
                  onChange={(v) =>
                    setParameters((prev) => ({ ...prev, topP: v }))
                  }
                  inputMin={MODEL_PARAMETER_LIMITS.topP.inputMin}
                  inputMax={MODEL_PARAMETER_LIMITS.topP.inputMax}
                />
                {providerSupport.topK && (
                  <ParamSliderRow
                    enabled={(parameters as any).enableTopK === true}
                    onEnabledChange={(v) =>
                      setParameters(
                        (prev) => ({ ...prev, enableTopK: v }) as any,
                      )
                    }
                    label="Top K"
                    help={t('modelParams.topKHelp')}
                    min={MODEL_PARAMETER_LIMITS.topK.min}
                    max={MODEL_PARAMETER_LIMITS.topK.max}
                    step={MODEL_PARAMETER_LIMITS.topK.step}
                    value={(parameters as any).topK || 0}
                    onChange={(v) =>
                      setParameters(
                        (prev) => ({ ...prev, topK: Math.round(v) }) as any,
                      )
                    }
                    inputMin={MODEL_PARAMETER_LIMITS.topK.inputMin}
                    inputMax={MODEL_PARAMETER_LIMITS.topK.inputMax}
                  />
                )}
                {providerSupport.minP && (
                  <ParamSliderRow
                    enabled={(parameters as any).enableMinP === true}
                    onEnabledChange={(v) =>
                      setParameters(
                        (prev) => ({ ...prev, enableMinP: v }) as any,
                      )
                    }
                    label="Min P"
                    help={t('modelParams.minPHelp')}
                    min={MODEL_PARAMETER_LIMITS.minP.min}
                    max={MODEL_PARAMETER_LIMITS.minP.max}
                    step={MODEL_PARAMETER_LIMITS.minP.step}
                    value={(parameters as any).minP || 0}
                    onChange={(v) =>
                      setParameters((prev) => ({ ...prev, minP: v }) as any)
                    }
                    inputMin={MODEL_PARAMETER_LIMITS.minP.inputMin}
                    inputMax={MODEL_PARAMETER_LIMITS.minP.inputMax}
                  />
                )}
                <ParamSliderRow
                  enabled={parameters.enableFrequencyPenalty === true}
                  onEnabledChange={(v) =>
                    setParameters((prev) => ({
                      ...prev,
                      enableFrequencyPenalty: v,
                    }))
                  }
                  label="Frequency Penalty"
                  help={t('modelParams.frequencyPenaltyHelp')}
                  min={MODEL_PARAMETER_LIMITS.frequencyPenalty.min}
                  max={MODEL_PARAMETER_LIMITS.frequencyPenalty.max}
                  step={MODEL_PARAMETER_LIMITS.frequencyPenalty.step}
                  value={parameters.frequencyPenalty || 0}
                  onChange={(v) =>
                    setParameters((prev) => ({ ...prev, frequencyPenalty: v }))
                  }
                  inputMin={MODEL_PARAMETER_LIMITS.frequencyPenalty.inputMin}
                  inputMax={MODEL_PARAMETER_LIMITS.frequencyPenalty.inputMax}
                />
                <ParamSliderRow
                  enabled={parameters.enablePresencePenalty === true}
                  onEnabledChange={(v) =>
                    setParameters((prev) => ({
                      ...prev,
                      enablePresencePenalty: v,
                    }))
                  }
                  label="Presence Penalty"
                  help={t('modelParams.presencePenaltyHelp')}
                  min={MODEL_PARAMETER_LIMITS.presencePenalty.min}
                  max={MODEL_PARAMETER_LIMITS.presencePenalty.max}
                  step={MODEL_PARAMETER_LIMITS.presencePenalty.step}
                  value={parameters.presencePenalty || 0}
                  onChange={(v) =>
                    setParameters((prev) => ({ ...prev, presencePenalty: v }))
                  }
                  inputMin={MODEL_PARAMETER_LIMITS.presencePenalty.inputMin}
                  inputMax={MODEL_PARAMETER_LIMITS.presencePenalty.inputMax}
                />

                {/* Format - 仅在Provider支持时显示 */}
                {providerSupport.format && (
                  <div
                    data-param-row
                    className="flex items-center gap-2.5 min-w-0"
                  >
                    <Checkbox
                      checked={(parameters as any).enableFormat === true}
                      onCheckedChange={(checked) =>
                        setParameters(
                          (prev) =>
                            ({
                              ...prev,
                              enableFormat: Boolean(checked),
                            }) as any,
                        )
                      }
                    />
                    <div className="flex items-center gap-1.5 w-44 shrink-0">
                      <Label className="text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {t('modelParams.format')}
                      </Label>
                      <ParamHelp text={t('modelParams.formatHelp')} />
                    </div>
                    <div className="flex-1" />
                    <select
                      value={(parameters as any).format || 'none'}
                      onChange={(e) =>
                        setParameters(
                          (prev) =>
                            ({
                              ...prev,
                              format:
                                e.target.value === 'none'
                                  ? undefined
                                  : e.target.value,
                            }) as any,
                        )
                      }
                      disabled={(parameters as any).enableFormat !== true}
                      className="h-7 px-2 text-xs rounded-md border border-slate-200/70 dark:border-slate-600/50 bg-transparent text-slate-700 dark:text-slate-200 disabled:opacity-40"
                    >
                      <option value="none">{t('modelParams.formatAny')}</option>
                      <option value="json">JSON</option>
                    </select>
                  </div>
                )}

                <div className="flex items-center gap-2.5 min-w-0">
                  <Checkbox
                    checked={parameters.enableStopSequences === true}
                    onCheckedChange={(checked) =>
                      setParameters((prev) => ({
                        ...prev,
                        enableStopSequences: Boolean(checked),
                      }))
                    }
                  />
                  <div className="flex items-center gap-1.5 w-44 shrink-0">
                    <Label className="text-sm font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      Stop Sequences
                    </Label>
                    <ParamHelp text={t('modelParams.stopSequencesHelp')} />
                  </div>
                  <Input
                    value={newStopSequence}
                    onChange={(e) => setNewStopSequence(e.target.value)}
                    onKeyPress={handleKeyPress}
                    placeholder={t('modelParams.stopSequencePlaceholder')}
                    className="flex-1 h-7 min-w-0 text-xs"
                    disabled={parameters.enableStopSequences !== true}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={addStopSequence}
                    disabled={
                      parameters.enableStopSequences !== true ||
                      !newStopSequence.trim()
                    }
                    className="h-7 w-7 p-0 shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                  </Button>
                </div>
                {stopSequences.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pl-[calc(1rem+0.625rem+11rem)]">
                    {stopSequences.map((sequence, index) => (
                      <Badge
                        key={index}
                        variant="secondary"
                        className="flex items-center gap-1 bg-slate-100/80 text-slate-600 dark:bg-white/10 dark:text-slate-300"
                      >
                        <span className="text-xs">{sequence}</span>
                        <button
                          onClick={() => removeStopSequence(index)}
                          className="ml-0.5 text-slate-400 hover:text-rose-500 transition-colors"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t('modelParams.customParameters')}
                    </Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={addCustomParameter}
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" />
                      {t('provider.models.add')}
                    </Button>
                  </div>
                  {customParameters.map((param, index) => (
                    <div
                      key={index}
                      className="flex items-center gap-2 min-w-0"
                    >
                      <Input
                        placeholder={t('modelParams.customParameterName')}
                        value={param.key}
                        onChange={(e) =>
                          updateCustomParameter(index, 'key', e.target.value)
                        }
                        className="w-32 h-7 text-xs shrink-0"
                      />
                      <Input
                        placeholder={t('modelParams.customParameterValue')}
                        value={param.value}
                        onChange={(e) =>
                          updateCustomParameter(index, 'value', e.target.value)
                        }
                        className="flex-1 h-7 min-w-0 text-xs"
                      />
                      <label className="flex items-center gap-1.5 shrink-0 text-xs text-slate-500">
                        <Checkbox
                          checked={param.asString}
                          onCheckedChange={(checked) =>
                            updateCustomParameter(
                              index,
                              'asString',
                              Boolean(checked),
                            )
                          }
                        />
                        {t('modelParams.customParameterString')}
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => removeCustomParameter(index)}
                        className="h-7 w-7 p-0 text-slate-400 hover:text-rose-500"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                </div>

                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {t('modelParams.preview')}
                    </Label>
                    <span className="text-[10px] uppercase tracking-wide text-slate-400">
                      JSON
                    </span>
                  </div>
                  <pre className="text-[11px] leading-5 p-2.5 rounded-lg border border-slate-200/40 dark:border-slate-700/40 bg-transparent overflow-auto max-h-24 text-slate-600 dark:text-slate-300">
                    {JSON.stringify(previewJson, null, 2)}
                  </pre>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Label className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        {t('modelParams.advanced')}
                      </Label>
                      <ParamHelp text={t('modelParams.advancedHelp')} />
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => setAdvancedEditorOpen((v) => !v)}
                    >
                      {advancedEditorOpen
                        ? t('modelParams.collapseAdvanced')
                        : t('modelParams.expandAdvanced')}
                    </Button>
                  </div>
                  {advancedEditorOpen && (
                    <textarea
                      value={advancedJsonText === '{}' ? '' : advancedJsonText}
                      onChange={(e) =>
                        setAdvancedJsonText(
                          e.target.value && e.target.value.trim().length > 0
                            ? e.target.value
                            : '{}',
                        )
                      }
                      className="w-full h-32 text-xs font-mono p-2.5 rounded-lg border border-slate-200/50 dark:border-slate-700/50 bg-transparent"
                      placeholder={`{\n  "generationConfig": { "thinkingConfig": { "thinkingBudget": 1024 } }\n}`}
                    />
                  )}
                  {advancedJsonError ? (
                    <p className="text-xs text-rose-500">
                      {t('modelParams.invalidJsonDetail').replace(
                        '{0}',
                        () => advancedJsonError,
                      )}
                    </p>
                  ) : (
                    <p className="text-xs text-slate-400">
                      {t('modelParams.advancedMergeHelp')}
                    </p>
                  )}
                </div>
              </div>
            </details>
          </div>
        </TooltipProvider>

        <DialogFooter
          className={cn(
            'glass-dialog-footer border-t border-slate-200/40 dark:border-slate-700/40',
            android ? 'shrink-0 px-4 py-3' : 'px-5 py-3',
          )}
        >
          <div className="flex flex-wrap items-center gap-2 w-full min-w-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleReset}
              className="h-8 text-xs text-slate-600 dark:text-slate-300"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
              {t('modelParams.resetDefaults')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleClearSession}
              className="h-8 text-xs text-slate-600 dark:text-slate-300"
            >
              {t('modelParams.clear')}
            </Button>
            <div className="flex-1" />
            <Button
              onClick={handleSave}
              disabled={isLoading}
              className="h-8 glass-btn-accent"
            >
              {isLoading ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  {t('provider.models.saving')}
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  {t('provider.models.apply')}
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
