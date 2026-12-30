/**
 * The model panel's baseline surface (#140): the lead fields - thinking, temperature,
 * max output and streaming - come first, the rest hides behind the same native Advanced
 * disclosure the session panel uses, and the max-output row says which of its three
 * states it is in: automatic (nothing sent, the server decides), explicitly not sent,
 * or a manual value. This renders the real dialog over a storage double and checks the
 * structure, the capability gates and the copy in both locales; the load derivation and
 * the preview are exported as pure functions so they can be checked against the send
 * path's own assembly without a DOM. Opening and disclosing the panel must not write.
 */
import React, { createElement, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import { DEFAULT_MODEL_PARAMETERS } from '@/types/model-params';
import type { ModelParameters } from '@/types/model-params';
import { resolveAdvancedOptions } from '@/lib/chat/advancedParameterMerge';
import {
  ModelParametersDialog,
  buildModelPreviewOptions,
  deriveModelDialogState,
  maxTokensState,
  withMaxTokensState,
} from '../ModelParametersDialog';
import { AndroidChatNavigationContext } from '../androidChatNavigation';

const localeState = vi.hoisted(() => ({ locale: 'en' as Locale }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (select: (state: typeof localeState) => unknown) =>
    select(localeState),
}));

// The dialog and its tooltips are portal- or state-bound Radix pieces a static render
// never opens; plain elements keep the copy under test inline.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogContent: ({
    children,
    ...props
  }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('div', props, children),
  DialogHeader: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogTitle: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogDescription: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogFooter: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
}));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: PropsWithChildren) =>
    createElement(React.Fragment, {}, children),
  Tooltip: ({ children }: PropsWithChildren) =>
    createElement(React.Fragment, {}, children),
  TooltipTrigger: ({ children }: PropsWithChildren) =>
    createElement('span', {}, children),
  TooltipContent: () => null,
}));

// The dialog, its load effect and the preview chain import this module; a static render
// never runs the load effect, but the import chain must stay inert outside the app.
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getModelParameters: () => Promise.resolve(null),
      setModelParameters: vi.fn(() => true),
      removeModelParameters: vi.fn(() => true),
      getSessionParameters: () => Promise.resolve(null),
      setSessionParameters: vi.fn(() => true),
      removeSessionParameters: vi.fn(() => true),
    },
  },
}));

beforeAll(() => vi.stubGlobal('React', React));

function render(providerName = 'openai') {
  return renderToStaticMarkup(
    createElement(ModelParametersDialog, {
      open: true,
      onOpenChange: vi.fn(),
      providerName,
      modelId: 'gpt-4o',
      modelLabel: 'GPT-4o',
    }),
  );
}

describe('the model parameters panel', () => {
  it('renders the mobile full-height layout and wrapped parameter rows inside Android navigation', () => {
    const html = renderToStaticMarkup(
      createElement(
        AndroidChatNavigationContext.Provider,
        {
          value: {
            showConversations: vi.fn(),
            openModelSettings: vi.fn(),
            openSettings: vi.fn(),
          },
        },
        createElement(ModelParametersDialog, {
          open: true,
          onOpenChange: vi.fn(),
          providerName: 'openai',
          modelId: 'gpt-4o',
          modelLabel: 'GPT-4o',
        }),
      ),
    );
    expect(html).toContain('data-mobile-dialog="model"');
    expect(html).toContain('data-param-row');
    expect(html).toContain('w-[calc(100dvw-0.75rem)]');
  });

  it('leads with the four managed fields and folds the rest into Advanced', () => {
    localeState.locale = 'en';
    const html = render();
    const order = [
      'Thinking level',
      'Temperature',
      'Max Tokens',
      'Stream responses',
      'Advanced',
    ];
    let cursor = -1;
    for (const label of order) {
      const at = html.indexOf(label);
      expect(at, `missing "${label}"`).toBeGreaterThan(cursor);
      cursor = at;
    }
    // The folded fields and the preview live inside the disclosure.
    for (const label of [
      'Context Window',
      'Top P',
      'Custom parameters',
      'Parameter preview',
    ]) {
      expect(html.indexOf(label)).toBeGreaterThan(html.indexOf('Advanced'));
    }
  });

  it('keeps the advanced section an accessible native disclosure', () => {
    const html = render();
    expect(html).toContain('<details');
    expect(html).toContain('<summary');
  });

  it('localizes the baseline copy in English', () => {
    localeState.locale = 'en';
    const html = render();
    expect(html).toContain('Advanced');
    // A fresh baseline holds no max-output opinion, so the row's three-way select
    // sits on "Automatic" and names the other two states.
    expect(html).toContain('>Automatic</option>');
    expect(html).toContain('>Manual</option>');
    expect(html).toContain('>Not sent</option>');
    expect(html).toContain('Parameter preview');
    expect(html).toContain('Reset to system defaults');
    expect(translate('en', 'modelParams.advancedSection')).toBe('Advanced');
    expect(translate('en', 'modelParams.maxTokensAutomatic')).toBe('Automatic');
    expect(translate('en', 'modelParams.maxTokensManual')).toBe('Manual');
    expect(translate('en', 'modelParams.maxTokensNotSent')).toBe('Not sent');
  });

  it('localizes the baseline copy in Chinese', () => {
    localeState.locale = 'zh';
    const html = render();
    const order = ['思考等级', '流式响应', '高级选项'];
    let cursor = -1;
    for (const label of order) {
      const at = html.indexOf(label);
      expect(at, `missing "${label}"`).toBeGreaterThan(cursor);
      cursor = at;
    }
    expect(html).toContain('>自动</option>');
    expect(html).toContain('>手动</option>');
    expect(html).toContain('>不下发</option>');
    expect(translate('zh', 'modelParams.advancedSection')).toBe('高级选项');
    expect(translate('zh', 'modelParams.maxTokensAutomatic')).toBe('自动');
    expect(translate('zh', 'modelParams.maxTokensManual')).toBe('手动');
    expect(translate('zh', 'modelParams.maxTokensNotSent')).toBe('不下发');
    localeState.locale = 'en';
  });

  it('hides the fields the provider does not support', () => {
    localeState.locale = 'en';
    const openai = render('openai');
    expect(openai).not.toContain('Top K');
    expect(openai).not.toContain('Min P');
    expect(openai).not.toContain('Output format');
    expect(openai).toContain('Stop Sequences');
    const ollama = render('ollama');
    expect(ollama).toContain('Top K');
    expect(ollama).toContain('Min P');
    expect(ollama).toContain('Output format');
  });

  it('previews the baseline through the send path assembly', () => {
    localeState.locale = 'en';
    const html = render();
    // The fresh baseline sends only what its explicit switches choose: streaming.
    expect(html).toContain('&quot;streaming&quot;: true');
  });
});

describe('the max-output three-way state', () => {
  it('moves between automatic, manual and not-sent without touching the value', () => {
    const bag = {
      ...DEFAULT_MODEL_PARAMETERS,
      maxTokens: 4096,
    } as ModelParameters;
    const manual = withMaxTokensState(bag, 'manual');
    expect(manual.enableMaxTokens).toBe(true);
    expect(manual.maxTokens).toBe(4096);

    const notSent = withMaxTokensState(manual, 'notSent');
    expect(notSent.enableMaxTokens).toBe(false);
    expect(notSent.maxTokens).toBe(4096);

    // Automatic removes the property itself - not a false, not an undefined
    // leftover: the bag goes back to saying nothing about output length.
    const automatic = withMaxTokensState(notSent, 'automatic');
    expect('enableMaxTokens' in automatic).toBe(false);
    expect(automatic.maxTokens).toBe(4096);
    expect(maxTokensState(automatic)).toBe('automatic');
    expect(maxTokensState(manual)).toBe('manual');
    expect(maxTokensState(notSent)).toBe('notSent');
  });
});

describe('the preview applies the output budget like the send path', () => {
  const base = DEFAULT_MODEL_PARAMETERS;

  it('clamps a manual limit to the smaller of the user and provider windows', () => {
    expect(
      buildModelPreviewOptions(
        {
          ...base,
          enableMaxTokens: true,
          maxTokens: 8192,
          contextWindow: 4096,
        },
        [],
        {},
      ).maxTokens,
    ).toBe(4096);
    // The provider-reported window counts too, and the smaller of the two wins.
    const observed = buildModelPreviewOptions(
      {
        ...base,
        enableMaxTokens: true,
        maxTokens: 8192,
        contextWindow: 8192,
        observedContextWindow: 2048,
      },
      [],
      {},
    );
    expect(observed.maxTokens).toBe(2048);
    expect(observed.contextWindowTokens).toBe(2048);
  });

  it('lets an explicit refusal forbid an advanced-JSON maxTokens', () => {
    const refused = buildModelPreviewOptions(
      { ...base, enableMaxTokens: false },
      [],
      { maxTokens: 500 },
    );
    expect('maxTokens' in refused).toBe(false);
  });

  it('lets automatic carry an advanced-JSON maxTokens, clamped to the window', () => {
    // Automatic removes only the enableMaxTokens property: a maxTokens written
    // in the advanced JSON is still the user's own value and goes on the wire.
    const auto = buildModelPreviewOptions(
      { ...base, enableMaxTokens: undefined, contextWindow: 256 },
      [],
      { maxTokens: 500 },
    );
    expect(auto.maxTokens).toBe(256);
    expect(auto.contextWindowTokens).toBe(256);
  });

  it('keeps the inherited window visible without sending a maxTokens of its own', () => {
    const auto = buildModelPreviewOptions(
      { ...base, contextWindow: 4096 },
      [],
      {},
    );
    expect('maxTokens' in auto).toBe(false);
    expect(auto.contextWindowTokens).toBe(4096);
  });
});

describe('the max-output row states', () => {
  it('tells automatic, explicitly not sent and manual apart', () => {
    expect(maxTokensState({} as ModelParameters)).toBe('automatic');
    expect(
      maxTokensState({
        ...DEFAULT_MODEL_PARAMETERS,
        enableMaxTokens: undefined,
        maxTokens: 4096,
      } as ModelParameters),
    ).toBe('automatic');
    expect(
      maxTokensState({
        ...DEFAULT_MODEL_PARAMETERS,
        enableMaxTokens: false,
      } as ModelParameters),
    ).toBe('notSent');
    expect(
      maxTokensState({
        ...DEFAULT_MODEL_PARAMETERS,
        enableMaxTokens: true,
        maxTokens: 4096,
      } as ModelParameters),
    ).toBe('manual');
  });
});

describe('the load derivation and the preview', () => {
  it('derives a fresh baseline without completing it into stored opinions', () => {
    const fresh = deriveModelDialogState(null);
    expect(fresh.parameters).toEqual(DEFAULT_MODEL_PARAMETERS);
    expect(fresh.stopSequences).toEqual([]);
    expect(fresh.customParameters).toEqual([]);
    expect(fresh.advancedJsonText).toBe('{}');
    expect(fresh.saved).toBeNull();
  });

  it('derives stored rows, stops and advanced JSON from a bag', () => {
    const bag = {
      ...DEFAULT_MODEL_PARAMETERS,
      enableTemperature: true,
      temperature: 0.9,
      stopSequences: ['END'],
      advancedOptions: { temperature: 1, session_knob: 'on' },
    } as ModelParameters;
    const derived = deriveModelDialogState(bag);
    expect(derived.parameters).toEqual(bag);
    expect(derived.saved).toBe(bag);
    expect(derived.stopSequences).toEqual(['END']);
    // One source per saved key: the managed key stays in the raw editor, the custom
    // key becomes a row and is never also in the editor.
    expect(derived.customParameters.map((p) => p.key)).toEqual([
      'session_knob',
    ]);
    expect(derived.customParameters[0]?.asString).toBe(true);
    expect(derived.advancedJsonText).toBe(
      JSON.stringify({ temperature: 1 }, null, 2),
    );
  });

  it('previews exactly what the send path would assemble', () => {
    const base = DEFAULT_MODEL_PARAMETERS;
    // Automatic: a value with no switch is the stored default, never sent.
    expect(
      buildModelPreviewOptions(
        { ...base, enableMaxTokens: undefined, maxTokens: 4096 },
        [],
        {},
      ).maxTokens,
    ).toBeUndefined();
    // Explicitly not sent: the refusal removes the option.
    expect(
      buildModelPreviewOptions(
        { ...base, enableMaxTokens: false, maxTokens: 4096 },
        [],
        {},
      ).maxTokens,
    ).toBeUndefined();
    // Manual: the switch puts the value on the wire.
    expect(
      buildModelPreviewOptions(
        { ...base, enableMaxTokens: true, maxTokens: 4096 },
        [],
        {},
      ).maxTokens,
    ).toBe(4096);
    expect(
      buildModelPreviewOptions(
        { ...base, enableTemperature: true, temperature: 0.7 },
        [],
        {},
      ).temperature,
    ).toBe(0.7);
    // Streaming false is a choice like any other, not an absence.
    expect(
      buildModelPreviewOptions(
        { ...base, enableStreaming: true, streaming: false },
        [],
        {},
      ).streaming,
    ).toBe(false);
  });

  it('keeps the advanced JSON types the user wrote', () => {
    const opts = buildModelPreviewOptions(DEFAULT_MODEL_PARAMETERS, [], {
      budget: '1024',
      ratio: 0.5,
      enabled: true,
      list: ['a'],
    });
    expect(opts.budget).toBe('1024');
    expect(opts.ratio).toBe(0.5);
    expect(opts.enabled).toBe(true);
    expect(opts.list).toEqual(['a']);
  });
});

describe('the advanced JSON round-trips without corruption', () => {
  it('derives nested, null and look-alike values without coercing them', () => {
    const bag = {
      ...DEFAULT_MODEL_PARAMETERS,
      advancedOptions: {
        nested: { a: 1 },
        nothing: null,
        knob: '03',
      },
    } as ModelParameters;
    const derived = deriveModelDialogState(bag);
    const byKey = Object.fromEntries(
      derived.customParameters.map((p) => [p.key, p]),
    );
    // The old String(value) derivation showed '{a: 1}' as '[object Object]' and
    // null as 'null'; the row must carry the value, not a coerced copy of it.
    expect(byKey.nested?.value).toBe('{"a":1}');
    expect(byKey.nothing?.value).toBe('null');
    expect(byKey.knob?.value).toBe('03');
    // Load -> merge (the save/preview path) restores the stored bag value for value.
    const resolved = resolveAdvancedOptions(
      derived.advancedJsonText,
      derived.customParameters,
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.advanced).toEqual({
      nested: { a: 1 },
      nothing: null,
      knob: '03',
    });
  });

  it('keeps the model carrier in the editor and untouched by unrelated edits', () => {
    const bag = {
      ...DEFAULT_MODEL_PARAMETERS,
      advancedOptions: {
        thinkingCarrier: { field: 'enable_thinking' },
        temperature: 0.4,
      },
    } as ModelParameters;
    const derived = deriveModelDialogState(bag);
    // The carrier and the managed key are the editor's - the one source for them.
    expect(derived.advancedJsonText).toContain('thinkingCarrier');
    expect(derived.customParameters).toEqual([]);
    const resolved = resolveAdvancedOptions(
      derived.advancedJsonText,
      derived.customParameters,
    );
    expect(resolved.advanced.thinkingCarrier).toEqual({
      field: 'enable_thinking',
    });
    expect(resolved.advanced.temperature).toBe(0.4);
  });

  it('refuses non-object advanced JSON instead of overwriting the bag', () => {
    // An array used to pass `typeof parsed === 'object'` and merge as index keys;
    // null used to erase the stored advancedOptions entirely.
    expect(resolveAdvancedOptions('[1,2]', []).ok).toBe(false);
    expect(resolveAdvancedOptions('null', []).ok).toBe(false);
    expect(resolveAdvancedOptions('5', []).ok).toBe(false);
    expect(resolveAdvancedOptions('{}', []).ok).toBe(true);
  });
});
