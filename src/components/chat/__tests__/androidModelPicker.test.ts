/**
 * The phone's model chooser (#286): loading and settled-empty are different
 * states, the per-provider count line is the desktop one read on the phone, and
 * that line is the entry to the enablement panel. The search keeps matching the
 * provider model id - the id the panel shows - next to the phone's labels.
 */
import React, {
  createElement,
  type ComponentProps,
  type PropsWithChildren,
} from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { translate } from '@/i18n';
import type { Locale, TranslationKey } from '@/i18n/types';
import type { ProviderMetadata } from '@/lib/metadata/types';
import { AndroidModelPicker } from '../AndroidModelPicker';
import { chooserModelMatches } from '../modelChooserPanel';
import { ModelSelector } from '../ModelSelector';
import { ModelEnablementDialog } from '@/components/settings/ModelEnablementDialog';

const mocks = vi.hoisted(() => ({ locale: 'zh' as Locale }));

vi.mock('@/store/localeStore', () => {
  const getState = () => ({
    locale: mocks.locale,
    t: (key: TranslationKey) => translate(getState().locale, key),
  });
  return {
    useLocaleStore: Object.assign(
      (selector: (state: ReturnType<typeof getState>) => unknown) =>
        selector(getState()),
      { getState },
    ),
  };
});

// The picker body lives in a Radix Dialog that a static render never opens;
// flatten the dialog so its children render inline.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogTrigger: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogContent: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  DialogTitle: ({ children }: PropsWithChildren) =>
    createElement('h2', {}, children),
}));

const androidNav = { openModelSettings: () => {} };
vi.mock('../androidChatNavigation', () => ({
  useAndroidChatNavigation: () => androidNav,
}));
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getLastSelectedModelPair: vi.fn(async () => null),
      getRecentModels: vi.fn(async () => []),
      setLastSelectedModelPair: vi.fn(),
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/components/settings/ModelEnablementDialog', () => ({
  ModelEnablementDialog: vi.fn(() => null),
}));

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  mocks.locale = 'zh';
});

const zh = (key: TranslationKey) => translate('zh', key);
const countLine = (enabled: number, total: number) =>
  zh('modelEnablement.panel.count')
    .replace('{0}', String(enabled))
    .replace('{1}', String(total));

const onModel: ProviderMetadata['models'][number] = {
  name: 'gpt-x',
  label: 'GPT X',
  aliases: [],
};
const otherModel: ProviderMetadata['models'][number] = {
  name: 'gpt-y',
  label: 'GPT Y',
  aliases: [],
};
const offModel: ProviderMetadata['models'][number] = {
  name: 'gpt-off',
  label: 'GPT Off',
  aliases: [],
  enabled: false,
};
const offProvider: ProviderMetadata = {
  name: 'Off',
  displayName: 'Turned Down',
  api_base_url: 'http://localhost',
  requiresApiKey: false,
  models: [offModel],
};

function renderPicker(
  props: Partial<ComponentProps<typeof AndroidModelPicker>> = {},
) {
  return renderToStaticMarkup(
    createElement(AndroidModelPicker, {
      trigger: createElement('button', {}, 'pick'),
      models: [],
      recent: [],
      selection: null,
      query: '',
      loading: false,
      onQueryChange: vi.fn(),
      onOpenChange: vi.fn(),
      onSelect: vi.fn(),
      onSettings: vi.fn(),
      onOpenPanel: vi.fn(),
      defaultIdentifier: null,
      onSetDefault: vi.fn(),
      ...props,
    }),
  );
}

describe("the phone's model chooser", () => {
  it('reads loading while the list is still being read', () => {
    const html = renderPicker({ loading: true });
    expect(html).toContain(zh('modelChooser.loadingModels'));
    // Not a second empty: the settled strings stay out while loading.
    expect(html).not.toContain(zh('androidChat.noModels'));
  });

  it('shows the no-models line only once the list has settled', () => {
    const html = renderPicker();
    expect(html).toContain(zh('androidChat.noModels'));
    expect(html).not.toContain(zh('modelChooser.loadingModels'));
  });

  it('tells a visible provider with nothing enabled apart by its count line', () => {
    const html = renderPicker({
      // The offered subset: the provider stands there with no pickable row.
      models: [{ ...offProvider, models: [] }],
      enablementCounts: { Off: { enabled: 0, total: 1 } },
    });
    expect(html).toContain('data-enablement-provider="Off"');
    expect(html).toContain(countLine(0, 1));
    expect(html).not.toContain(zh('modelChooser.loadingModels'));
    expect(html).not.toContain(zh('androidChat.noModels'));
  });

  it('counts over the full list and shows the enabled rows beside it', () => {
    const html = renderPicker({
      models: [{ ...offProvider, name: 'On', models: [onModel] }],
      enablementCounts: { On: { enabled: 1, total: 2 } },
    });
    expect(html).toContain(countLine(1, 2));
    expect(html).toContain('GPT X');
  });
});

describe('the default-model star in the phone chooser', () => {
  const onProvider: ProviderMetadata = {
    ...offProvider,
    name: 'On',
    models: [onModel, otherModel],
  };

  it('fills the star on the default row and leaves the rest hollow', () => {
    const html = renderPicker({
      models: [onProvider],
      defaultIdentifier: 'On/gpt-x',
    });
    expect(html).toContain('data-default-state="default"');
    expect(html.match(/data-default-state="unset"/g)).toHaveLength(1);
    expect(html).toContain(`aria-label="${zh('modelChooser.clearDefault')}"`);
    expect(html).toContain(`aria-label="${zh('modelChooser.setDefault')}"`);
    // The star rides its row, between this row's label and the next one's.
    const first = html.indexOf('GPT X');
    const star = html.indexOf('data-default-state="default"');
    const second = html.indexOf('GPT Y');
    expect(star).toBeGreaterThan(first);
    expect(star).toBeLessThan(second);
  });

  it('shows the star always visible, as a sibling the row cannot swallow', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../AndroidModelPicker.tsx'),
      'utf8',
    );
    expect(source).toMatch(/<DefaultStarButton/);
    // No hover reveal on the phone: the hollow star is a touch target too.
    expect(source).toMatch(/alwaysVisible/);
    // The star's toggle names nothing but onSetDefault: no selection, no
    // dialog close, and no shared star internals re-implemented here.
    const start = source.indexOf('<DefaultStarButton');
    const starJsx = source.slice(start, source.indexOf('/>', start));
    expect(starJsx).toContain('onSetDefault');
    expect(starJsx).not.toContain('onSelect');
    expect(starJsx).not.toContain('changeOpen');
  });

  it('hands the shared default toggle and the current default into the picker', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../ModelSelector.tsx'),
      'utf8',
    );
    expect(source).toMatch(
      /<AndroidModelPicker[\s\S]*?defaultIdentifier=\{globalDefaultModel\}[\s\S]*?onSetDefault=\{handleSetDefault\}/,
    );
  });
});

describe('the phone chooser search', () => {
  it('matches the provider model id on the phone too', () => {
    expect(chooserModelMatches('gpt-off', offProvider, offModel, true)).toBe(
      true,
    );
    expect(chooserModelMatches('off', offProvider, offModel, false)).toBe(true);
  });

  it('matches the friendlier spellings only on the phone', () => {
    expect(
      chooserModelMatches('turned down', offProvider, offModel, true),
    ).toBe(true);
    expect(chooserModelMatches('gpt off', offProvider, offModel, true)).toBe(
      true,
    );
    expect(
      chooserModelMatches('turned down', offProvider, offModel, false),
    ).toBe(false);
  });
});

describe('the phone chooser hands the panel to the full-screen surface', () => {
  function renderAndroidSelector(loading = false) {
    const allMetadata = [
      { ...offProvider, name: 'On', models: [onModel, { ...offModel }] },
      offProvider,
    ];
    return renderToStaticMarkup(
      createElement(ModelSelector, {
        currentModelId: null,
        allMetadata,
        catalogMetadata: allMetadata,
        onModelChange: vi.fn(),
        loading,
      }),
    );
  }

  it('renders the enablement dialog on the phone branch', () => {
    renderAndroidSelector();
    const props = vi.mocked(ModelEnablementDialog).mock.lastCall?.[0];
    if (!props)
      throw new Error('the phone branch did not render ModelEnablementDialog');
    expect(props.open).toBe(false);
    // Fed every visible provider with its full rows, like the desktop entry.
    expect(props.providers.map((p) => p.name)).toEqual(['On', 'Off']);
  });

  it('passes the loading split and the desktop counts into the picker', () => {
    // The real picker renders inline (the dialog is flattened above), so what
    // the chooser hands it is readable straight from the markup.
    expect(renderAndroidSelector(true)).toContain(
      zh('modelChooser.loadingModels'),
    );
    const settled = renderAndroidSelector();
    expect(settled).not.toContain(zh('modelChooser.loadingModels'));
    expect(settled).toContain(countLine(1, 2));
    expect(settled).toContain(countLine(0, 1));
    expect(settled).toContain('GPT X');
    expect(settled).not.toContain('GPT Off');
  });
});
