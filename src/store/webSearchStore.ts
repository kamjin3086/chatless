import { create } from 'zustand';
import { listAllProviders } from '@/lib/websearch/registry';
import StorageUtil from '@/lib/storage';

export type WebSearchMode = 'off' | 'smart' | 'prefer';

export type SearchProvider =
  | 'google' | 'bing' | 'ollama' | 'duckduckgo' | 'custom_scrape'
  | 'tavily' | 'brave' | 'searxng';

type ConversationProviderMap = Record<string, SearchProvider | undefined>;

export interface WebSearchConfig {
  mode: WebSearchMode;
  modeChosen: boolean;
  isWebSearchEnabled: boolean;
  autoAuthorizeWebSearch: boolean;
  provider: SearchProvider;
  apiKeyGoogle: string;
  cseIdGoogle: string;
  apiKeyBing: string;
  apiKeyOllama: string;
  apiKeyTavily: string;
  apiKeyBrave: string;
  searxngBaseUrl: string;
  ddgLimit: number;
  ddgKl: string;
  ddgAcceptLanguage: string;
  ddgSafe: boolean;
  ddgSite: string;
  ollamaMaxResults: number;
  tavilyMaxResults: number;
  tavilySearchDepth: 'basic' | 'advanced' | 'fast' | 'ultra-fast';
  tavilyTopic: 'general' | 'news' | 'finance';
  tavilyIncludeDomains: string;
  tavilyExcludeDomains: string;
  braveCount: number;
  braveCountry: string;
  braveSearchLang: string;
  braveSafeSearch: 'off' | 'moderate' | 'strict';
  braveExtraSnippets: boolean;
  searxngLimit: number;
  searxngLanguage: string;
  searxngCategories: string;
  searxngSafeSearch: 0 | 1 | 2;
  searxngTimeRange: '' | 'day' | 'month' | 'year';
  fetchMaxContentChars: number;
  fetchMaxLinks: number;
  fetchUseReadability: boolean;
  conversationProviders: ConversationProviderMap;
}

interface WebSearchState extends WebSearchConfig {
  initialized: boolean;
  setMode: (mode: WebSearchMode) => Promise<boolean>;
  toggleWebSearch: (enabled: boolean) => Promise<boolean>;
  setAutoAuthorizeWebSearch: (enabled: boolean) => void;
  setSearchProvider: (provider: SearchProvider) => void;
  setGoogleCredentials: (apiKey: string, cseId: string) => void;
  setBingCredentials: (apiKey: string) => void;
  setOllamaApiKey: (apiKey: string) => void;
  setDdgAdvanced: (opts: Partial<Pick<WebSearchConfig, 'ddgLimit'|'ddgKl'|'ddgAcceptLanguage'|'ddgSafe'|'ddgSite'>>) => void;
  setOllamaAdvanced: (opts: Partial<Pick<WebSearchConfig, 'ollamaMaxResults'>>) => void;
  setTavilyConfig: (opts: Partial<Pick<WebSearchConfig, 'apiKeyTavily'|'tavilyMaxResults'|'tavilySearchDepth'|'tavilyTopic'|'tavilyIncludeDomains'|'tavilyExcludeDomains'>>) => void;
  setBraveConfig: (opts: Partial<Pick<WebSearchConfig, 'apiKeyBrave'|'braveCount'|'braveCountry'|'braveSearchLang'|'braveSafeSearch'|'braveExtraSnippets'>>) => void;
  setSearxngConfig: (opts: Partial<Pick<WebSearchConfig, 'searxngBaseUrl'|'searxngLimit'|'searxngLanguage'|'searxngCategories'|'searxngSafeSearch'|'searxngTimeRange'>>) => void;
  setFetchAdvanced: (opts: Partial<Pick<WebSearchConfig, 'fetchMaxContentChars'|'fetchMaxLinks'>>) => void;
  setFetchReadability: (enabled: boolean) => void;
  setConversationProvider: (conversationId: string, provider: SearchProvider | undefined) => void;
  getConversationProvider: (conversationId: string) => SearchProvider;
  getAvailableProviders: () => SearchProvider[];
  _save: () => Promise<boolean>;
  _load: () => Promise<void>;
}

const STORE_FILE = 'web-search-settings.json';
const STORE_KEY = 'web_search_config';

const defaultConfig: WebSearchConfig = {
  mode: 'off',
  modeChosen: false,
  isWebSearchEnabled: false,
  autoAuthorizeWebSearch: true,
  provider: 'duckduckgo',
  apiKeyGoogle: '', cseIdGoogle: '', apiKeyBing: '', apiKeyOllama: '',
  apiKeyTavily: '', apiKeyBrave: '', searxngBaseUrl: '',
  ddgLimit: 5, ddgKl: '', ddgAcceptLanguage: '', ddgSafe: false, ddgSite: '',
  ollamaMaxResults: 5,
  tavilyMaxResults: 5, tavilySearchDepth: 'basic', tavilyTopic: 'general',
  tavilyIncludeDomains: '', tavilyExcludeDomains: '',
  braveCount: 5, braveCountry: '', braveSearchLang: '',
  braveSafeSearch: 'moderate', braveExtraSnippets: false,
  searxngLimit: 5, searxngLanguage: 'all', searxngCategories: 'general',
  searxngSafeSearch: 0, searxngTimeRange: '',
  fetchMaxContentChars: 2000, fetchMaxLinks: 50, fetchUseReadability: true,
  conversationProviders: {},
};

function isWebSearchMode(value: unknown): value is WebSearchMode {
  return value === 'off' || value === 'smart' || value === 'prefer';
}

// A legacy boolean is an explicit choice. Never guess consent or switch recipients
// on malformed data, including a damaged per-chat provider selection.
function resolvePersistedMode(saved: Record<string, unknown>): Pick<WebSearchConfig, 'mode' | 'modeChosen' | 'isWebSearchEnabled'> {
  const off = {mode: 'off' as const, modeChosen: true, isWebSearchEnabled: false};
  if (saved.modeChosen === false) return {...off, modeChosen:false};
  if (saved.modeChosen !== undefined && saved.modeChosen !== true) return off;
  if (saved.provider !== undefined && !SEARCH_PROVIDERS.includes(saved.provider as SearchProvider)) return off;
  const overrides = saved.conversationProviders;
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) ||
    Object.values(overrides).some(provider => !SEARCH_PROVIDERS.includes(provider)))) return off;
  if (saved.autoAuthorizeWebSearch !== undefined && typeof saved.autoAuthorizeWebSearch !== 'boolean') return off;
  const legacy = saved.isWebSearchEnabled;
  if (saved.mode === undefined && legacy === undefined) return {...off, modeChosen: saved.modeChosen === true};
  const mode = saved.mode === undefined ? (legacy === true ? 'smart' : 'off') : saved.mode;
  if (!isWebSearchMode(mode) || (legacy !== undefined && legacy !== (mode !== 'off'))) return off;
  return { mode, modeChosen:true, isWebSearchEnabled: mode !== 'off' };
}

const SEARCH_PROVIDERS = listAllProviders();
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T): T =>
  (typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : fallback);

// Pick only known, correctly typed fields from persisted data, so raw
// values (functions, wrong-typed primitives, unknown keys) never enter state.
function sanitizePersistedConfig(saved: Record<string, unknown>): Omit<WebSearchConfig, 'mode' | 'modeChosen' | 'isWebSearchEnabled'> {
  const conversationProviders: ConversationProviderMap = Object.create(null);
  if (saved.conversationProviders && typeof saved.conversationProviders === 'object' && !Array.isArray(saved.conversationProviders)) {
    for (const [id, provider] of Object.entries(saved.conversationProviders as Record<string, unknown>)) {
      if (typeof id === 'string' && id && SEARCH_PROVIDERS.includes(provider as SearchProvider)) {
        conversationProviders[id] = provider as SearchProvider;
      }
    }
  }
  return {
    autoAuthorizeWebSearch: bool(saved.autoAuthorizeWebSearch, defaultConfig.autoAuthorizeWebSearch),
    provider: oneOf(saved.provider, SEARCH_PROVIDERS, defaultConfig.provider),
    apiKeyGoogle: str(saved.apiKeyGoogle, ''), cseIdGoogle: str(saved.cseIdGoogle, ''),
    apiKeyBing: str(saved.apiKeyBing, ''), apiKeyOllama: str(saved.apiKeyOllama, ''),
    apiKeyTavily: str(saved.apiKeyTavily, ''), apiKeyBrave: str(saved.apiKeyBrave, ''),
    searxngBaseUrl: str(saved.searxngBaseUrl, ''),
    ddgLimit: num(saved.ddgLimit, defaultConfig.ddgLimit), ddgKl: str(saved.ddgKl, ''),
    ddgAcceptLanguage: str(saved.ddgAcceptLanguage, ''), ddgSafe: bool(saved.ddgSafe, false),
    ddgSite: str(saved.ddgSite, ''),
    ollamaMaxResults: num(saved.ollamaMaxResults, defaultConfig.ollamaMaxResults),
    tavilyMaxResults: num(saved.tavilyMaxResults, defaultConfig.tavilyMaxResults),
    tavilySearchDepth: oneOf(saved.tavilySearchDepth, ['basic', 'advanced', 'fast', 'ultra-fast'] as const, 'basic'),
    tavilyTopic: oneOf(saved.tavilyTopic, ['general', 'news', 'finance'] as const, 'general'),
    tavilyIncludeDomains: str(saved.tavilyIncludeDomains, ''), tavilyExcludeDomains: str(saved.tavilyExcludeDomains, ''),
    braveCount: num(saved.braveCount, defaultConfig.braveCount), braveCountry: str(saved.braveCountry, ''),
    braveSearchLang: str(saved.braveSearchLang, ''),
    braveSafeSearch: oneOf(saved.braveSafeSearch, ['off', 'moderate', 'strict'] as const, 'moderate'),
    braveExtraSnippets: bool(saved.braveExtraSnippets, false),
    searxngLimit: num(saved.searxngLimit, defaultConfig.searxngLimit),
    searxngLanguage: str(saved.searxngLanguage, 'all'), searxngCategories: str(saved.searxngCategories, 'general'),
    searxngSafeSearch: (saved.searxngSafeSearch === 0 || saved.searxngSafeSearch === 1 || saved.searxngSafeSearch === 2 ? saved.searxngSafeSearch : 0),
    searxngTimeRange: oneOf(saved.searxngTimeRange, ['', 'day', 'month', 'year'] as const, ''),
    fetchMaxContentChars: num(saved.fetchMaxContentChars, defaultConfig.fetchMaxContentChars),
    fetchMaxLinks: num(saved.fetchMaxLinks, defaultConfig.fetchMaxLinks),
    fetchUseReadability: bool(saved.fetchUseReadability, true),
    conversationProviders,
  };
}

// Snapshot only the persisted config fields, so functions and state-only
// keys can never leak into a JSON write.
function snapshotConfig(state: WebSearchState): WebSearchConfig {
  return Object.fromEntries(
    (Object.keys(defaultConfig) as (keyof WebSearchConfig)[]).map(key => [key, state[key]]),
  ) as unknown as WebSearchConfig;
}

export const useWebSearchStore = create<WebSearchState>((set, get) => {
  // Serializes every write; each write snapshots state when it executes, so
  // a queued save can never overwrite a mode committed by an earlier write.
  let writeQueue: Promise<unknown> = Promise.resolve();
  const enqueueWrite = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = writeQueue.then(fn, fn);
    writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  let loadPromise: Promise<void> | null = null;

  let mutationEpoch = 0;
  const pendingPatches: Partial<WebSearchConfig>[] = [];
  const savePatch = (patch: Partial<WebSearchConfig>) => {
    if (!get().initialized) {
      // Queue only while hydration is in flight so a late read cannot
      // clobber the edit; once a load has failed, drop it rather than
      // overwriting persisted credentials with defaults.
      if (loadPromise) pendingPatches.push(patch);
      return;
    }
    mutationEpoch++;
    set(patch);
    void get()._save();
  };
  return {
    ...defaultConfig,
    initialized: false,
    setMode: async (mode) => {
      if (!isWebSearchMode(mode)) return false;
      if (!get().initialized) await get()._load();
      if (!get().initialized) return false;
      return enqueueWrite(async () => {
        const next: WebSearchConfig = {
          ...snapshotConfig(get()),
          mode,
          modeChosen: true,
          isWebSearchEnabled: mode !== 'off',
        };
        let acknowledged: boolean;
        try {
          acknowledged = await StorageUtil.setItem<WebSearchConfig>(STORE_KEY, next, STORE_FILE);
        } catch {
          console.error('Failed to save web search settings');
          return false;
        }
        if (!acknowledged) return false;
        // Publish only after acknowledgement; a failed write leaves the
        // previous mode in place and is not carried into the next write.
        mutationEpoch++;
        set({ mode, modeChosen: true, isWebSearchEnabled: mode !== 'off', initialized: true });
        return true;
      });
    },
    // Acknowledged path, like setMode: publish only after the write is
    // confirmed, so a failed write leaves the previous mode in place.
    toggleWebSearch: (isWebSearchEnabled) =>
      get().setMode(isWebSearchEnabled ? (get().mode !== 'off' ? get().mode : 'smart') : 'off'),
    setAutoAuthorizeWebSearch: (autoAuthorizeWebSearch) => savePatch({ autoAuthorizeWebSearch }),
    setSearchProvider: (provider) => savePatch({ provider }),
    setGoogleCredentials: (apiKeyGoogle, cseIdGoogle) => savePatch({ apiKeyGoogle, cseIdGoogle }),
    setBingCredentials: (apiKeyBing) => savePatch({ apiKeyBing }),
    setOllamaApiKey: (apiKeyOllama) => savePatch({ apiKeyOllama }),
    setDdgAdvanced: savePatch,
    setOllamaAdvanced: savePatch,
    setTavilyConfig: savePatch,
    setBraveConfig: savePatch,
    setSearxngConfig: savePatch,
    setFetchAdvanced: savePatch,
    setFetchReadability: (fetchUseReadability) => savePatch({ fetchUseReadability }),
    setConversationProvider: (conversationId, provider) => {
      const conversationProviders = { ...get().conversationProviders };
      if (provider) conversationProviders[conversationId] = provider;
      else delete conversationProviders[conversationId];
      savePatch({ conversationProviders });
    },
    getConversationProvider: (conversationId) => {
      const { conversationProviders, provider } = get();
      return Object.hasOwn(conversationProviders, conversationId) ? conversationProviders[conversationId] ?? provider : provider;
    },
    getAvailableProviders: () => {
      const s = get();
      const providers: SearchProvider[] = ['duckduckgo', 'custom_scrape'];
      if (s.apiKeyGoogle && s.cseIdGoogle) providers.push('google');
      if (s.apiKeyBing) providers.push('bing');
      if (s.apiKeyOllama) providers.push('ollama');
      if (s.apiKeyTavily) providers.push('tavily');
      if (s.apiKeyBrave) providers.push('brave');
      if (s.searxngBaseUrl) providers.push('searxng');
      return providers;
    },
    _save: () => {
      if (!get().initialized) return Promise.resolve(false);
      return enqueueWrite(async () => {
        if (!get().initialized) return false;
        try {
          return await StorageUtil.setItem<WebSearchConfig>(STORE_KEY, snapshotConfig(get()), STORE_FILE);
        } catch {
          console.error('Failed to save web search settings');
          return false;
        }
      });
    },
    _load: () => {
      if (loadPromise) return loadPromise;
      const epochAtStart = mutationEpoch;
      loadPromise = (async () => {
        try {
          const saved = await StorageUtil.getItemStrict<Record<string, unknown>>(STORE_KEY, STORE_FILE);
          if (mutationEpoch !== epochAtStart) return; // a write landed while reading; keep it
          const base = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null;
          set(base ? { ...defaultConfig, ...sanitizePersistedConfig(base), ...resolvePersistedMode(base), initialized: true } : { ...defaultConfig, initialized: true });
          if (pendingPatches.length) {
            const queued = pendingPatches.splice(0);
            for (const patch of queued) set(patch);
            mutationEpoch++;
            void get()._save();
          }
        } catch {
          pendingPatches.length = 0;
          console.error('Failed to load web search settings');
          set({ initialized: false });
        } finally {
          loadPromise = null;
        }
      })();
      return loadPromise;
    },
  };
});

void useWebSearchStore.getState()._load().catch(() => {
  console.error('Failed to load web search settings');
});
