import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  cfg: {
    mode: 'smart' as string,
    initialized: true,
    provider: 'duckduckgo' as string,
    apiKeyGoogle: '',
    cseIdGoogle: '',
    apiKeyBing: '',
    apiKeyOllama: '',
    apiKeyTavily: '',
    apiKeyBrave: '',
    searxngBaseUrl: '',
    getConversationProvider: (id?: string) =>
      id === 'conv-brave' ? 'brave' : undefined,
  },
  offline: false,
}));
vi.mock('@/store/webSearchStore', () => ({
  useWebSearchStore: { getState: () => state.cfg },
}));
vi.mock('@/store/networkPreferences', () => ({
  useNetworkPreferences: {
    getState: () => ({ initialized: true, offline: state.offline }),
  },
}));

import { detectIntentSignals, makeInjectionDecision } from '../intentDetector';

beforeEach(() => {
  state.offline = false;
  state.cfg.mode = 'smart';
  state.cfg.initialized = true;
  state.cfg.provider = 'duckduckgo';
  state.cfg.apiKeyBrave = '';
});

describe('detectIntentSignals web search', () => {
  it('derives mode/enabled from hydrated store and conversation provider', () => {
    expect(detectIntentSignals('hello')).toMatchObject({
      webSearchEnabled: true,
      webSearchMode: 'smart',
    });
    expect(detectIntentSignals('hello', 'conv-brave')).toMatchObject({
      webSearchEnabled: false,
      webSearchMode: undefined,
    });
    state.cfg.apiKeyBrave = 'k';
    expect(detectIntentSignals('hello', 'conv-brave')).toMatchObject({
      webSearchEnabled: true,
      webSearchMode: 'smart',
    });
    expect(makeInjectionDecision(detectIntentSignals('hello'))).toMatchObject({
      shouldInject: true,
      reason: 'web_search_enabled',
    });
  });
  it('fails closed when unhydrated, off, or offline', () => {
    state.cfg.initialized = false;
    expect(detectIntentSignals('hello')).toMatchObject({
      webSearchEnabled: false,
      webSearchMode: undefined,
    });
    state.cfg.initialized = true;
    state.cfg.mode = 'off';
    expect(detectIntentSignals('hello')).toMatchObject({
      webSearchEnabled: false,
    });
    state.cfg.mode = 'prefer';
    state.offline = true;
    expect(detectIntentSignals('hello')).toMatchObject({
      webSearchEnabled: false,
      webSearchMode: undefined,
    });
  });
});
