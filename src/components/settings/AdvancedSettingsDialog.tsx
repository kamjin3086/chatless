"use client";

import React, { useState, useEffect } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { 
  Globe, AlertTriangle, Loader2, Wrench, Zap, MessageSquare, Ban, Settings2, Info, RotateCcw
} from "lucide-react";
import type { ProviderWithStatus } from "@/hooks/useProviderManagement";
import { useToolCallPreferences } from "@/store/toolCallPreferences";
import {useRef} from 'react';
import {toolRoute} from '@/lib/llm/toolRoute';
import {probeNativeTools,probeEvidence,type ProbeResult} from '@/lib/llm/nativeProbe';
import {decideProtocol,type ProtocolDecision} from '@/lib/mcp/agentLoop/resolveAgentToolCapability';
import { type ToolCallStrategy } from "@/lib/llm/config/tool-call-config";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/useTranslation";
import type { TranslationKey } from "@/i18n/types";

interface AdvancedSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: ProviderWithStatus;
  onPreferenceChange?: (providerName: string, preferences: { useBrowserRequest?: boolean }) => Promise<void>;
}

// 策略选项
const STRATEGY_OPTIONS: { value: ToolCallStrategy; labelKey: TranslationKey; icon: React.ReactNode }[] = [
  {
    value: 'auto',
    labelKey: 'settings.advancedProvider.strategy.auto',
    icon: <Settings2 className="w-3.5 h-3.5" />,
  },
  {
    value: 'native',
    labelKey: 'settings.advancedProvider.strategy.native',
    icon: <Zap className="w-3.5 h-3.5" />,
  },
  {
    value: 'prompt',
    labelKey: 'settings.advancedProvider.strategy.prompt',
    icon: <MessageSquare className="w-3.5 h-3.5" />,
  },
  {
    value: 'disabled',
    labelKey: 'settings.advancedProvider.strategy.disabled',
    icon: <Ban className="w-3.5 h-3.5" />,
  },
];

const scopes = {
  model: 'settings.protocol.scope.model',
  provider: 'settings.protocol.scope.provider',
  global: 'settings.protocol.scope.global',
  legacy: 'settings.protocol.scope.legacy',
  auto: 'settings.protocol.scope.auto',
} as const;
export function ProtocolStatus({
  decision: d,
}: { decision: ProtocolDecision }) {
  const t = useTranslation();
  return (
    <div role="status" className="text-xs leading-5 break-words">
      <p>
        {t('settings.protocol.effective')}{' '}
        <strong>{t(`settings.advancedProvider.strategy.${d.track}`)}</strong> ·{' '}
        {t(scopes[d.scope])}
      </p>
      <p className="text-muted-foreground">
        {d.adapter} ·{' '}
        {d.verification === 'verified'
          ? t('settings.protocol.verified')
          : d.verification === 'unsupported'
            ? t('settings.protocol.unsupported')
            : t('settings.protocol.unverified')}
      </p>
      {d.reason === 'model_rule' && <p>{t('settings.protocol.exception')}</p>}
    </div>
  );
}

const outcomes = {
  verified: 'settings.protocol.verified',
  unsupported: 'settings.protocol.unsupported',
  partial: 'settings.protocol.partial',
  inconclusive: 'settings.protocol.inconclusive',
} as const;
function ToolProtocolPreview({
  provider,
  models,
}: { provider: string; models: string[] }) {
  const t = useTranslation();
  const prefs = useToolCallPreferences();
  const [model, setModel] = useState('');
  const selected = models.includes(model) ? model : '';
  const [route, setRoute] = useState<Awaited<
    ReturnType<typeof toolRoute>
  > | null>();
  const [result, setResult] = useState<ProbeResult>();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (selected)
      void toolRoute(provider, selected, {}).then(
        (next) => {
          if (live) setRoute(next);
        },
        () => {
          if (live) setRoute(null);
        },
      );
    return () => {
      live = false;
      active.current?.abort();
      active.current = null;
    };
  }, [provider, selected]);
  const preference = prefs.resolvePreference(provider, selected);
  let decision;
  try {
    if (route)
      decision = decideProtocol(
        route.adapter,
        route.wireModel,
        preference,
        probeEvidence(provider, route),
      );
  } catch {
    /* Show an unavailable route, not a downgraded preference. */
  }
  const test = async () => {
    if (!route || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResult(undefined);
    try {
      const outcome = await probeNativeTools(
        provider,
        selected,
        route,
        controller.signal,
      );
      if (active.current === controller) setResult(outcome);
    } catch {
      if (active.current === controller) setResult('inconclusive');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <div className="space-y-2 min-w-0 text-xs">
      {preference.scope === 'legacy' && !decision && (
        <p role="alert">{t('settings.protocol.scope.legacy')}</p>
      )}
      {models.length > 0 && (
        <select
          aria-label={t('settings.protocol.model')}
          value={selected}
          disabled={busy}
          className="w-full min-w-0 h-11 px-2 rounded-md border bg-background"
          onChange={(e) => {
            setRoute(undefined);
            setResult(undefined);
            setModel(e.target.value);
          }}
        >
          <option value="">{t('settings.protocol.model')}</option>
          {models.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      )}
      {selected &&
        route !== undefined &&
        (decision ? (
          <ProtocolStatus decision={decision} />
        ) : (
          <p role="alert">{t('settings.protocol.blocked')}</p>
        ))}
      {selected &&
        route?.adapter === 'openai-compatible' &&
        decision &&
        decision.track !== 'disabled' && (
          <>
            <p className="text-muted-foreground break-all">
              {t('settings.protocol.warning').replace('{host}', route.host)}
            </p>
            <button
              type="button"
              className="border rounded-md min-h-11 px-3"
              onClick={() => (busy ? active.current?.abort() : void test())}
            >
              {busy
                ? t('settings.protocol.cancel')
                : t('settings.protocol.probe')}
            </button>
            {result && <p role="status">{t(outcomes[result])}</p>}
          </>
        )}
    </div>
  );
}

export function AdvancedSettingsDialog({
  open,
  onOpenChange,
  provider,
  onPreferenceChange,
}: AdvancedSettingsDialogProps) {
  const [isUpdating, setIsUpdating] = useState(false);
  const [browserMode, setBrowserMode] = useState<boolean>(provider.preferences?.useBrowserRequest ?? false);
  const t = useTranslation();

  // 工具调用偏好
  const { 
    providerOverrides, resolvePreference,
    setProviderOverride, 
    removeProviderOverride,
    status, ensureReady, initialized: prefsInitialized
  } = useToolCallPreferences();

  const providerId = provider.name;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const currentOverride = providerOverrides[providerId];
  const hasOverride = currentOverride?.enabled;
  const basePreference = resolvePreference(providerId);
  const effectiveStrategy = basePreference.scope === 'legacy' ? undefined : basePreference.strategy;

  useEffect(() => {
    if (open) {
      void ensureReady();
      setBrowserMode(provider.preferences?.useBrowserRequest ?? false);
    }
  }, [open, provider.preferences?.useBrowserRequest, providerId, ensureReady]);

  const handleStrategyChange = async (strategy?: ToolCallStrategy) => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const ok = strategy
        ? await setProviderOverride(providerId, { strategy, enabled: true })
        : await removeProviderOverride(providerId);
      setFailed(!ok);
      console.debug('[ToolPreferences] save',{acknowledged:ok,scope:'provider'});
    } finally {
      setSaving(false);
    }
  };

  const handleBrowserRequestToggle = async (checked: boolean) => {
    if (!onPreferenceChange || isUpdating) return;

    setIsUpdating(true);
    try {
      const repoName = provider.aliases?.[0] || provider.name;
      setBrowserMode(checked); // 先本地回显
      await onPreferenceChange(repoName, { useBrowserRequest: checked });
      // 不再在此处触发“立即检查”，避免弹窗被打断或列表刷新
      // 该偏好仅在发起网络请求时读取生效
    } catch (error) {
      console.error('Failed to update preference:', error);
      // 回滚本地显示
      setBrowserMode((prev)=>!prev);
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px] max-h-[85dvh] overflow-y-auto overflow-x-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe className="w-5 h-5 text-slate-500 dark:text-slate-400" />
            {t('settings.advancedProvider.title').replace('{name}', provider.name)}
          </DialogTitle>
          <DialogDescription>
            {t('settings.advancedProvider.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* 浏览器请求模式设置 */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-medium text-slate-800 dark:text-slate-100">{t('settings.advancedProvider.browserMode')}</h3>
                  {isUpdating && (
                    <Loader2 className="w-3 h-3 animate-spin text-sky-500" />
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t('settings.advancedProvider.browserModeHint')}
                </p>
              </div>
              <Switch
                checked={browserMode}
                onCheckedChange={handleBrowserRequestToggle}
                disabled={isUpdating}
                size="md"
              />
            </div>

            {/* 跨域警告 - 仅在启用时显示 */}
            {provider.preferences?.useBrowserRequest && (
              <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 flex-shrink-0" />
                  <div className="text-xs text-amber-700 dark:text-amber-300">
                    <div className="font-medium mb-1">{t('settings.advancedProvider.warningTitle')}</div>
                    <ul className="space-y-0.5 text-amber-600 dark:text-amber-400">
                      <li>• {t('settings.advancedProvider.warningCors')}</li>
                      <li>• {t('settings.advancedProvider.warningProxy')}</li>
                      <li>• {t('settings.advancedProvider.warningWhenToEnable')}</li>
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 工具调用策略设置 */}
          <div className="border-t pt-4 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  <h3 className="text-sm font-medium text-slate-800 dark:text-slate-100">{t('settings.advancedProvider.toolCallStrategy')}</h3>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">{t('settings.protocol.default')}</p>
              {status==='error'&&<button onClick={()=>void ensureReady()}>{t('settings.protocol.readFailed')}</button>}
              {failed&&<p role="alert">{t('settings.protocol.saveFailed')}</p>}
            </div>

            {/* 策略选择器 */}
            {prefsInitialized && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {STRATEGY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    disabled={saving}
                    aria-pressed={effectiveStrategy === option.value}
                    onClick={() => handleStrategyChange(option.value)}
                    className={cn(
                      'flex flex-col items-center p-2 rounded-lg border text-center transition-all',
                      effectiveStrategy === option.value
                        ? 'glass-chip-active border-sky-400/60 bg-sky-50 dark:bg-sky-900/20'
                        : 'border-slate-300/80 dark:border-slate-600/60 bg-white/60 dark:bg-white/5 hover:border-slate-400/80 dark:hover:border-slate-500'
                    )}
                  >
                    <span
                      className={cn(
                        'p-1.5 rounded-md mb-1',
                        effectiveStrategy === option.value
                          ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                      )}
                    >
                      {option.icon}
                    </span>
                    <span className={cn(
                      'text-[11px] font-medium',
                      effectiveStrategy === option.value
                        ? 'text-sky-700 dark:text-sky-300'
                        : 'text-slate-600 dark:text-slate-300'
                    )}>{t(option.labelKey)}</span>
                  </button>
                ))}
              </div>
            )}

            {open&&prefsInitialized&&<ToolProtocolPreview key={providerId} provider={providerId} models={(provider.models??[]).map(model=>model.name)}/>}
            {/* 覆盖提示 */}
            {hasOverride && (
              <div className="flex items-center justify-between p-2 rounded-lg bg-sky-50 dark:bg-sky-900/20 border border-sky-200/70 dark:border-sky-800/40">
                <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-sky-300">
                  <Info className="w-3.5 h-3.5" />
                  <span>{t('settings.advancedProvider.overridden')}</span>
                </div>
                <button
                  disabled={saving} onClick={() => void handleStrategyChange()}
                  className="flex items-center gap-1 text-xs text-sky-600 hover:text-sky-800 dark:text-sky-400 dark:hover:text-sky-200"
                >
                  <RotateCcw className="w-3 h-3" />
                  {t('settings.advancedProvider.reset')}
                </button>
              </div>
            )}

            {/* 功能说明 */}
            <div className="text-[10px] text-slate-500 dark:text-slate-400 space-y-1">
              <p>• <strong>{t('settings.advancedProvider.strategy.native')}</strong>{t('settings.advancedProvider.noteNative')}</p>
              <p>• <strong>{t('settings.advancedProvider.strategy.prompt')}</strong>{t('settings.advancedProvider.notePrompt')}</p>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
