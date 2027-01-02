/**
 * Web search availability: one fail-closed derivation shared by intent
 * signals and the execution gate.
 *
 * Effective only when the store has hydrated, the chosen mode is smart or
 * prefer, offline mode is off, and the conversation's provider is configured.
 * A missing credential is reported separately (`unconfigured`) so callers
 * keep their existing credential classification instead of a generic denial.
 */

import type { WebSearchConfig } from '@/store/webSearchStore';
import {
  isMissingRequiredCredentials,
  listAllProviders,
  type ProviderConfigKeys,
} from './registry';

export type WebSearchModeSignal = 'smart' | 'prefer';

export type WebSearchUnavailableReason =
  | 'unhydrated'
  | 'off'
  | 'offline'
  | 'unconfigured';

export interface WebSearchAvailability {
  /** Mode only when web search is effectively available; otherwise undefined. */
  mode: WebSearchModeSignal | undefined;
  enabled: boolean;
  /** Set only when disabled; `unconfigured` means mode is on but credentials are missing. */
  reason?: WebSearchUnavailableReason;
}

export interface WebSearchAvailabilityInput {
  mode: unknown;
  initialized: boolean;
  offline: boolean;
  /** Conversation provider, already falling back to the global provider. */
  providerToUse: string | undefined | null;
  keys: ProviderConfigKeys;
}

export function resolveWebSearchAvailability(
  input: WebSearchAvailabilityInput,
): WebSearchAvailability {
  if (input.initialized !== true)
    return { mode: undefined, enabled: false, reason: 'unhydrated' };
  if (input.mode !== 'smart' && input.mode !== 'prefer') {
    return { mode: undefined, enabled: false, reason: 'off' };
  }
  if (input.offline === true)
    return { mode: undefined, enabled: false, reason: 'offline' };
  const provider = input.providerToUse;
  const known = listAllProviders().find((id) => id === provider);
  if (!known) {
    return { mode: undefined, enabled: false, reason: 'unconfigured' };
  }
  if (isMissingRequiredCredentials(known, input.keys)) {
    return { mode: undefined, enabled: false, reason: 'unconfigured' };
  }
  return { mode: input.mode, enabled: true };
}

export function webSearchForChat(
  cfg: WebSearchConfig & {
    initialized: boolean;
    getConversationProvider(id: string): WebSearchConfig['provider'];
  },
  network: { initialized: boolean; offline: boolean },
  conversationId?: string,
) {
  const provider =
    (conversationId && cfg.getConversationProvider?.(conversationId)) ||
    cfg.provider;
  const availability = resolveWebSearchAvailability({
    mode: cfg.mode,
    initialized: cfg.initialized && network.initialized,
    offline: network.offline,
    providerToUse: provider,
    keys: cfg,
  });
  return { ...availability, provider };
}
