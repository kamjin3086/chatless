import { getToolCallStrategy, resolveToolTrack, type ToolTrack } from '@/lib/llm/types/tool-capability';
import { probeEvidence, type ProbeEvidence } from '@/lib/llm/nativeProbe';
import { getModelConfig } from '@/lib/llm/config/tool-call-config';
import { toolRoute, type ToolAdapter } from '@/lib/llm/toolRoute';
import type { PreferenceResolution } from '@/store/toolCallPreferences';
import type { RenderMode } from '@/lib/mcp/pipeline/context/ConversationEventLog';

export type AgentToolCapability = {
  track: ToolTrack;
  useNativeTools: boolean;
  renderMode: RenderMode;
  strategy: ReturnType<typeof getToolCallStrategy>;
};

const nativeAdapters = new Set<ToolAdapter>([
  'openai', 'openai-compatible', 'deepseek', 'anthropic', 'gemini',
]);

export function decideProtocol(
  adapter: ToolAdapter,
  wireModel: string,
  preference: PreferenceResolution,
  verification: ProbeEvidence = 'unverified',
) {
  const { strategy: requested, scope } = preference;
  const serializer = nativeAdapters.has(adapter);
  const model = getModelConfig(wireModel)?.capability;
  if (requested === 'native' && (!serializer || model === 'none')) {
    throw new Error('Native tools unavailable on this route. Choose Prompt or another adapter.');
  }

  function choose(): [ToolTrack, string] {
    if (requested !== 'auto') return [requested, 'preference'];
    if (model === 'none') return ['disabled', 'model_rule'];
    if (!serializer) return ['prompt', 'text_adapter'];
    if (verification === 'unsupported') return ['prompt', 'probe'];
    if (verification === 'verified') return ['native', 'probe'];
    if (model === 'prompt') return ['prompt', 'model_rule'];
    return ['native', 'adapter'];
  }

  const [track, reason] = choose();
  const useNativeTools = track === 'native';
  const renderMode: RenderMode = useNativeTools ? 'tool_role' : 'text_wrapper';
  return Object.freeze({
    adapter, requested, scope, track, reason, verification, useNativeTools, renderMode,
    strategy: Object.freeze({
      useNative: useNativeTools,
      usePromptInjection: track === 'prompt',
      maxTools: 0,
      parallelToolCalls: false,
      streamingToolCalls: useNativeTools,
      source: scope === 'auto' ? 'config' as const : 'user' as const,
      note: reason,
    }),
  });
}
export type ProtocolDecision = ReturnType<typeof decideProtocol>;

export async function resolveRunProtocol(provider: string, model: string, options: Record<string, unknown>) {
  const { useToolCallPreferences: store } = await import('@/store/toolCallPreferences');
  const route = await toolRoute(provider, model, options);
  await store.getState().ensureReady();
  const prefs = store.getState();
  if (prefs.status !== 'ready') {
    throw new Error('Tool settings unavailable. Retry loading settings before sending.');
  }
  const decision = decideProtocol(
    route.adapter, route.wireModel, prefs.resolvePreference(provider, model), probeEvidence(provider, route),
  );
  return Object.freeze({ ...decision, assertRoute: route.assertRoute });
}

// Two-argument callers only have a static preview. Agent requests always supply options.
export function resolveAgentToolCapability(provider: string, model: string, options: Record<string, unknown>): ReturnType<typeof resolveRunProtocol>;
export function resolveAgentToolCapability(provider: string, model: string): AgentToolCapability;
export function resolveAgentToolCapability(provider: string, model: string, options?: Record<string, unknown>) {
  if (options) return resolveRunProtocol(provider, model, options);
  const track = resolveToolTrack(provider, model);
  const strategy = getToolCallStrategy(provider, model);
  return {
    track,
    useNativeTools: track === 'native',
    renderMode: track === 'native' ? 'tool_role' as const : 'text_wrapper' as const,
    strategy,
  };
}
