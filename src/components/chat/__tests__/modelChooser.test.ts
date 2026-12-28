import React, { createElement, isValidElement } from 'react';
import type { ComponentProps, MouseEvent, PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { Locale } from '@/i18n/types';
import type { ProviderMetadata } from '@/lib/metadata/types';
import { selectPickableModels } from '@/lib/provider/modelPickerVisibility';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ModelList } from '../ModelList';
import type { ModelEnablementCounts } from '@/components/modelEnablementCounts';
import { ModelSelectItem } from '../ModelSelectItem';
import { DefaultStarButton } from '../DefaultStarButton';
import { ModelSelectContent } from '../ModelSelectContent';
import { ModelSelector } from '../ModelSelector';
import { ModelEnablementDialog } from '@/components/settings/ModelEnablementDialog';
import { RecentModelsList } from '../RecentModelsList';

const mocks = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  setLastSelectedModelPair: vi.fn(),
  setDefaultModelPair: vi.fn(),
  removeDefaultModelPair: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/store/localeStore', () => {
  const getState = () => ({ locale: mocks.locale });
  return {
    useLocaleStore: Object.assign(
      (selector: (state: ReturnType<typeof getState>) => Locale) =>
        selector(getState()),
      { getState },
    ),
  };
});
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      setLastSelectedModelPair: mocks.setLastSelectedModelPair,
      getDefaultModelPair: async () => null,
      setDefaultModelPair: mocks.setDefaultModelPair,
      removeDefaultModelPair: mocks.removeDefaultModelPair,
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: mocks.toast }));
vi.mock('@/components/settings/ModelEnablementDialog', () => ({
  ModelEnablementDialog: vi.fn(() => null),
}));

// Render the portalled copy in Node while keeping the chooser components and tabs real.
vi.mock('@/components/ui/select', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/select')>()),
  SelectContent: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  SelectGroup: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
  SelectItem: ({ children, value }: PropsWithChildren<{ value: string }>) =>
    createElement('div', { 'data-model-value': value }, children),
}));
vi.mock('@/components/ui/tooltip', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/tooltip')>()),
  TooltipContent: ({ children }: PropsWithChildren) =>
    createElement('div', {}, children),
}));
vi.mock('../ModelSelectContent', async (importOriginal) => {
  const { ModelSelectContent } =
    await importOriginal<typeof import('../ModelSelectContent')>();
  return { ModelSelectContent: vi.fn(ModelSelectContent) };
});

beforeAll(() => vi.stubGlobal('React', React));
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.resetAllMocks();
  mocks.locale = 'zh';
});

const model = { name: 'Model-$&-V1', label: 'My model label', aliases: [] };
const offModel = {
  name: 'Model-off',
  label: 'My disabled model',
  aliases: [],
  enabled: false,
};
const provider: ProviderMetadata = {
  name: 'Provider-Custom',
  displayName: 'My provider label',
  api_base_url: 'http://localhost',
  requiresApiKey: false,
  models: [model],
};

function renderSelector(
  allMetadata: ProviderMetadata[] = [],
  currentModelId: string | null = null,
  loading = false,
  /** The canonical catalog (#214); the fixtures here hand it the full rows. */
  catalogMetadata: ProviderMetadata[] = allMetadata,
) {
  return renderToStaticMarkup(
    createElement(ModelSelector, {
      currentModelId,
      allMetadata,
      catalogMetadata,
      onModelChange: vi.fn(),
      loading,
    }),
  );
}

function renderContent(
  searchQuery: string,
  loading = false,
  extra: Partial<ComponentProps<typeof ModelSelectContent>> = {},
) {
  return renderToStaticMarkup(
    createElement(ModelSelectContent, {
      filteredModels: [],
      recentModelDetails: [],
      globalDefaultModel: null,
      currentModelId: null,
      searchQuery,
      setSearchQuery: vi.fn(),
      onSetDefault: vi.fn(),
      onOpenChange: vi.fn(),
      loading,
      ...extra,
    }),
  );
}

function selectorContentProps(): ComponentProps<typeof ModelSelectContent> {
  renderSelector([provider]);
  const props = vi.mocked(ModelSelectContent).mock.lastCall?.[0];
  if (!props)
    throw new Error('ModelSelector did not render ModelSelectContent');
  return props;
}

/**
 * What the chooser is offering right now, taken from the props it hands its own
 * dropdown - the list the user scrolls is this and nothing else.
 */
function offeredGroups(allMetadata: ProviderMetadata[]): ProviderMetadata[] {
  renderSelector(allMetadata);
  const props = vi.mocked(ModelSelectContent).mock.lastCall?.[0];
  if (!props)
    throw new Error('ModelSelector did not render ModelSelectContent');
  return props.filteredModels;
}

/**
 * The dropdown body for the groups the chooser offers. A search query is what
 * expands every provider group in `ModelList`; the list itself does no filtering.
 */
function renderModelList(
  models: ProviderMetadata[],
  enablementCounts?: ModelEnablementCounts,
): string {
  return renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(ModelList, {
        models,
        enablementCounts,
        globalDefaultModel: null,
        currentModelId: null,
        searchQuery: 'Model',
        onSetDefault: vi.fn(),
      }),
    ),
  );
}

describe('chat model chooser enablement', () => {
  /** One provider with a model on, one with nothing enabled, one hidden. */
  const mixed: Array<ProviderMetadata & { isVisible?: boolean }> = [
    { ...provider, name: 'On', models: [model, { ...offModel }] },
    { ...provider, name: 'Off', models: [{ ...offModel }] },
    {
      ...provider,
      name: 'Hidden',
      isVisible: false,
      models: [{ ...model }],
    },
  ];

  it('offers enabled models and drops the ones the user turned off', () => {
    const offered = offeredGroups(mixed);
    expect(offered.map((group) => group.name)).toEqual(['On', 'Off']);
    expect(offered.map((group) => group.models.map((m) => m.name))).toEqual([
      ['Model-$&-V1'],
      [],
    ]);
  });

  it('keeps a provider with nothing enabled on offer as a row that opens the panel', () => {
    const offered = offeredGroups(mixed);
    const counts: ModelEnablementCounts = {
      On: { enabled: 1, total: 2 },
      Off: { enabled: 0, total: 1 },
    };

    mocks.locale = 'zh';
    const zh = renderModelList(offered, counts);
    expect(zh).toContain('data-model-value="On::Model-$&amp;-V1"');
    expect(zh).not.toContain('data-model-value="Off::Model-off"');
    // The provider is still there, and its row opens the panel that turns a model
    // on - it is still not a selectable model.
    expect(zh).not.toContain('aria-disabled="true"');
    expect(zh).toContain('data-enablement-provider="Off"');
    expect(zh).toContain('已启用 0 / 共 1');
    expect(zh).toContain('已启用 1 / 共 2');

    mocks.locale = 'en';
    const en = renderModelList(offered, counts);
    expect(en).toContain('Enabled 0 of 1');
    expect(en).not.toContain('已启用 0 / 共 1');
  });

  /**
   * The count is the panel's own line read over the provider's whole list, so the
   * dropdown cannot show a number the panel contradicts - and a search that drops
   * rows does not shrink 共.
   */
  it('shows the enablement count of every provider it offers', () => {
    const offered = offeredGroups(mixed);
    const markup = renderModelList(offered, {
      On: { enabled: 1, total: 2 },
      Off: { enabled: 0, total: 1 },
    });
    const providers = [
      ...markup.matchAll(/data-enablement-provider="([^"]*)"/g),
    ];
    expect(providers.map((match) => match[1])).toEqual(['On', 'Off']);
    expect(markup).toContain('已启用 1 / 共 2');
    expect(markup).toContain('已启用 0 / 共 1');
  });
});

describe('opening the enablement panel from the chooser (#282)', () => {
  /** The same offer as above: one provider with a model on, one with nothing on. */
  const mixed: ProviderMetadata[] = [
    { ...provider, name: 'On', models: [model, { ...offModel }] },
    { ...provider, name: 'Off', models: [{ ...offModel }] },
  ];

  function renderList(models: ProviderMetadata[]): string {
    return renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(ModelList, {
          models,
          globalDefaultModel: null,
          currentModelId: null,
          searchQuery: 'Model',
          onSetDefault: vi.fn(),
          onOpenPanel: vi.fn(),
        }),
      ),
    );
  }

  /** The tab the footer entry asks for, read off the rendered row. */
  function footerProvider(markup: string): string {
    const match = markup.match(/data-enablement-provider="([^"]*)"/);
    if (!match) throw new Error('the dropdown has no row that opens the panel');
    return match[1] ?? '';
  }

  it('names the provider of the current model when nothing else does', () => {
    mocks.locale = 'en';
    expect(
      footerProvider(
        renderContent('', false, { currentSelection: 'Off::Model-off' }),
      ),
    ).toBe('Off');
    // No current model, so no tab: the panel opens on its first provider.
    expect(footerProvider(renderContent(''))).toBe('');
    expect(renderContent('')).toContain('Manage models');
  });

  it('opens the greyed row on its own provider', () => {
    const markup = renderList(
      mixed.map((group) => ({
        ...group,
        models: group.name === 'Off' ? [] : group.models,
      })),
    );
    expect(markup).toContain('data-enablement-provider="Off"');
    // Still nothing to pick: the row is not a SelectItem.
    expect(markup).not.toContain('data-model-value="Off::Model-off"');
  });

  /**
   * The panel is fed from what the chooser already holds - every visible provider
   * with its full rows, including the ones the dropdown hides - so opening it
   * asks for nothing.
   */
  it('hands the panel the loaded list, enablement flags included', () => {
    renderSelector(mixed);
    const props = vi.mocked(ModelEnablementDialog).mock.lastCall?.[0];
    if (!props) throw new Error('the chooser does not hold the panel');

    expect(props.open).toBe(false);
    expect(props.providers.map((entry) => entry.name)).toEqual(['On', 'Off']);
    expect(
      props.providers
        .find((entry) => entry.name === 'On')
        ?.models.map((entry) => entry.name),
    ).toEqual(['Model-$&-V1', 'Model-off']);
  });

  it('opens one of them at a time, from one value', () => {
    // The popper and the dialog read the same value, and neither is held in a
    // second piece of state: asking for the panel is what shuts the dropdown.
    const source = readFileSync(
      path.resolve(__dirname, '../ModelSelector.tsx'),
      'utf8',
    );
    expect(source).toContain("open={chooserView.kind === 'dropdown'}");
    expect(source).toContain("open={chooserView.kind === 'panel'}");
    // Only the view factory asks for the panel, so no entry can shut the popper
    // by hand and miss it. The call may wrap; the factory is still the one gate.
    expect(source).toMatch(/setChooserView\(\s*modelPanelView\(/);
  });
});

describe('setting the default model from the dropdown (#287)', () => {
  const second = { name: 'Model-two', label: 'Second model', aliases: [] };
  const twoModels: ProviderMetadata = {
    ...provider,
    models: [model, second],
  };

  function renderRows(globalDefaultModel: string | null): string {
    return renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(ModelList, {
          models: [twoModels],
          globalDefaultModel,
          currentModelId: null,
          searchQuery: 'Model-',
          onSetDefault: vi.fn(),
        }),
      ),
    );
  }

  it('marks the default row and offers 设为默认 on the rest', () => {
    const zh = renderRows(`${provider.name}/${model.name}`);
    expect(zh.match(/data-default-state="default"/g)).toHaveLength(1);
    expect(zh.match(/data-default-state="unset"/g)).toHaveLength(1);
    expect(zh).toContain('设为默认');
    // The marker sits on the row that is the default, not on its neighbour.
    expect(zh.indexOf('data-default-state="default"')).toBeGreaterThan(
      zh.indexOf('data-model-value="Provider-Custom::Model-$&amp;-V1"'),
    );
    expect(zh.indexOf('data-default-state="default"')).toBeLessThan(
      zh.indexOf('data-model-value="Provider-Custom::Model-two"'),
    );

    mocks.locale = 'en';
    const en = renderRows(null);
    expect(en).toContain('Set as default');
    expect(en).not.toContain('设为默认');
  });

  /**
   * The row's own action, taken out of what the row renders and run by hand:
   * it is the only new thing here, and where it points is the whole claim.
   */
  function rowAction(
    props: ComponentProps<typeof ModelSelectItem>,
  ): (event: MouseEvent) => void {
    // The row is a plain function of its props, so calling it hands over the
    // tree it would render - no renderer in between to lose the handler in.
    const queue: unknown[] = [ModelSelectItem(props)];
    while (queue.length > 0) {
      const node = queue.shift();
      if (!isValidElement(node)) continue;
      const nodeProps = node.props as {
        children?: unknown;
        onClick?: (event: MouseEvent) => void;
        'data-default-state'?: string;
      };
      if (typeof nodeProps['data-default-state'] === 'string') {
        if (!nodeProps.onClick)
          throw new Error('the default action cannot be clicked');
        return (event) => nodeProps.onClick?.(event);
      }
      // The star lives inside a function component, so expand that one by name
      // rather than every function component: the Radix wrappers around the row
      // would throw outside their provider.
      if (node.type === DefaultStarButton) {
        queue.push(
          DefaultStarButton(
            nodeProps as unknown as ComponentProps<typeof DefaultStarButton>,
          ),
        );
      }
      const children = Array.isArray(nodeProps.children)
        ? nodeProps.children
        : [nodeProps.children];
      queue.push(...children);
    }
    throw new Error('the row has no default action');
  }

  it('hands the provider and the model to the default path the chooser already has', () => {
    const onSetDefault = vi.fn();
    const event = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
    rowAction({
      provider,
      model,
      isDefault: false,
      isSelected: false,
      onSetDefault,
    })(event);
    expect(onSetDefault).toHaveBeenCalledWith(event, provider.name, model.name);
  });

  /** `handleSetDefault` clears the default when it is clicked on the default. */
  it('lets the marker click back out of the default', () => {
    const onSetDefault = vi.fn();
    const event = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
    rowAction({
      provider,
      model,
      isDefault: true,
      isSelected: false,
      onSetDefault,
    })(event);
    expect(onSetDefault).toHaveBeenCalledWith(event, provider.name, model.name);
  });
});

describe('chat model chooser locale', () => {
  it('renders trigger, tab, and accessible search action copy in the selected language', () => {
    const zh = renderContent('missing');
    expect(zh).toContain('aria-label="搜索模型或提供商…"');
    expect(zh).toContain('aria-label="清除搜索"');
    expect(zh).toContain('aria-label="设置 AI 模型"');
    expect(zh).toContain('全部模型');
    expect(zh).toContain('最近使用');
    expect(renderSelector([provider])).toContain('aria-label="选择模型"');

    mocks.locale = 'en';
    const en = renderContent('missing');
    expect(en).toContain('placeholder="Search models or providers"');
    expect(en).toContain('aria-label="Search models or providers"');
    expect(en).toContain('aria-label="Clear search"');
    expect(en).toContain('aria-label="Model settings"');
    expect(en).toContain('All models');
    expect(en).toContain('Recent models');
    expect(renderSelector([provider])).toContain('aria-label="Choose model"');
    expect(renderSelector([provider], model.name)).toContain(
      'aria-label="My model label · My provider label"',
    );
  });

  it('distinguishes localized loading, unmatched search, and empty recent copy', () => {
    const recent = () =>
      renderToStaticMarkup(
        createElement(RecentModelsList, {
          recentModelDetails: [],
          globalDefaultModel: null,
          currentModelId: null,
          onSetDefault: vi.fn(),
        }),
      );
    expect(renderContent('', true)).toContain('正在加载模型列表…');
    expect(renderContent('missing')).toContain('无匹配结果');
    expect(recent()).toContain('暂无最近使用模型');

    mocks.locale = 'en';
    expect(renderSelector([], null, true)).toContain('aria-label="Loading…"');
    expect(renderContent('', true)).toContain('Loading models…');
    const unmatched = renderContent('missing');
    expect(unmatched).toContain('No matching models');
    expect(unmatched).toContain('Try a different search term');
    expect(unmatched).not.toContain('Loading models…');
    expect(recent()).toContain('No recently used models');
  });

  /**
   * A settled-but-empty list is the state a fresh install lands in once nothing is
   * enabled, and "Loading…" there tells the user to wait for something that already
   * arrived.
   */
  it('names a settled empty list as empty instead of loading', () => {
    expect(renderSelector()).toContain('aria-label="选择模型"');
    expect(renderSelector()).not.toContain('aria-label="加载中…"');
    expect(renderContent('')).toContain('无可用模型数据');
    expect(renderContent('')).not.toContain('正在加载模型列表…');

    mocks.locale = 'en';
    expect(renderSelector()).toContain('aria-label="Choose model"');
    expect(renderContent('')).toContain('No models available');
  });

  it('keeps provider and model data verbatim while translating the ID label', () => {
    const renderModelList = () =>
      renderToStaticMarkup(
        createElement(
          TooltipProvider,
          null,
          createElement(ModelList, {
            models: [provider],
            globalDefaultModel: null,
            currentModelId: null,
            searchQuery: 'Model-',
            onSetDefault: vi.fn(),
          }),
        ),
      );
    expect(renderModelList()).toContain('模型 ID');
    mocks.locale = 'en';
    const en = renderModelList();
    expect(en).toContain('Model ID');
    expect(en).toContain('My model label');
    expect(en).toContain('My provider label');
    expect(en).toContain('data-model-value="Provider-Custom::Model-$&amp;-V1"');
  });

  it('keeps the model ID literal when it appears in a localized default-model toast', async () => {
    mocks.locale = 'en';
    const { onSetDefault } = selectorContentProps();
    const event = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
    await onSetDefault(event, provider.name, model.name);
    expect(mocks.setDefaultModelPair).toHaveBeenCalledWith(
      provider.name,
      model.name,
    );
    expect(mocks.toast.success).toHaveBeenCalledWith(
      'Model-$&-V1 set as the default model',
    );
  });
});

/**
 * #214: a fresh endpoint's models all arrive unticked. The count lines and the
 * panel read the hook's catalog projection; reading the pickable subset the
 * dropdown offers instead would make "nothing enabled yet" look like "no models
 * at all".
 */
describe('the enablement catalog the management surface reads (#214)', () => {
  /** A fresh endpoint: fetched, and not one of them ticked. */
  const fresh: ProviderMetadata = {
    ...provider,
    name: 'LM-Studio',
    models: Array.from({ length: 30 }, (_, index) => ({
      name: `fetched-${index}`,
      aliases: [],
      enabled: false,
    })),
  };
  const mixedCatalog: ProviderMetadata = {
    ...provider,
    name: 'Mixed',
    models: [
      { name: 'model-a', aliases: [], enabled: true },
      { name: 'model-b', aliases: [], enabled: true },
      { name: 'model-c', aliases: [], enabled: false },
    ],
  };

  /** The two projections the hook builds from one catalog. */
  function hookProjections(catalog: ProviderMetadata[]) {
    return {
      allMetadata: catalog.map((group) => ({
        ...group,
        models: selectPickableModels(group.models),
      })),
      catalogMetadata: catalog.map((group) => ({ ...group })),
    };
  }

  function renderPair(catalog: ProviderMetadata[]) {
    const { allMetadata, catalogMetadata } = hookProjections(catalog);
    renderSelector(allMetadata, null, false, catalogMetadata);
    const content = vi.mocked(ModelSelectContent).mock.lastCall?.[0];
    const dialog = vi.mocked(ModelEnablementDialog).mock.lastCall?.[0];
    if (!content || !dialog)
      throw new Error('the chooser did not render its dropdown and panel');
    return { content, dialog };
  }

  it('counts and panels a provider with nothing enabled over its whole catalog', () => {
    const { content, dialog } = renderPair([fresh]);

    // The count row the group shows reads the catalog: 0 of 30, not 0 of 0.
    expect(content.enablementCounts?.['LM-Studio']).toEqual({
      enabled: 0,
      total: 30,
    });
    // The choices stay pickable-only: the provider is still offered, and
    // nothing inside it is selectable.
    expect(content.filteredModels.map((group) => group.name)).toEqual([
      'LM-Studio',
    ]);
    expect(content.filteredModels[0]?.models).toEqual([]);
    // The panel lists every fetched row with its effective flag.
    expect(dialog.providers.map((entry) => entry.name)).toEqual(['LM-Studio']);
    expect(dialog.providers[0]?.models).toHaveLength(30);
    expect(
      dialog.providers[0]?.models.every((entry) => entry.enabled === false),
    ).toBe(true);

    // The row the user reads says so, in the chooser's own language.
    const markup = renderModelList(
      content.filteredModels,
      content.enablementCounts,
    );
    expect(markup).toContain('已启用 0 / 共 30');
  });

  it('keeps a mixed provider honest in both directions', () => {
    const { content, dialog } = renderPair([mixedCatalog]);

    expect(content.enablementCounts?.['Mixed']).toEqual({
      enabled: 2,
      total: 3,
    });
    expect(
      content.filteredModels[0]?.models.map((entry) => entry.name),
    ).toEqual(['model-a', 'model-b']);
    expect(dialog.providers[0]?.models.map((entry) => entry.name)).toEqual([
      'model-a',
      'model-b',
      'model-c',
    ]);

    const markup = renderModelList(
      content.filteredModels,
      content.enablementCounts,
    );
    expect(markup).toContain('已启用 2 / 共 3');
    expect(markup).toContain('data-model-value="Mixed::model-a"');
    expect(markup).not.toContain('data-model-value="Mixed::model-c"');
  });

  /**
   * The panel's tabs follow the order the chooser offers - the order the user's
   * own provider ordering lands them in - while the rows come from the catalog,
   * matched by name.
   */
  it('orders the panel tabs the way the chooser offers them', () => {
    const first: ProviderMetadata = {
      ...provider,
      name: 'First',
      models: [{ name: 'a', aliases: [], enabled: true }],
    };
    const second: ProviderMetadata = {
      ...provider,
      name: 'Second',
      models: [{ name: 'b', aliases: [], enabled: false }],
    };
    // The chooser offers First first; the catalog holds the same rows in its
    // own order.
    renderSelector([first, second], null, false, [second, first]);
    const dialog = vi.mocked(ModelEnablementDialog).mock.lastCall?.[0];
    if (!dialog) throw new Error('the chooser did not render the panel');
    expect(dialog.providers.map((entry) => entry.name)).toEqual([
      'First',
      'Second',
    ]);
    expect(
      dialog.providers
        .find((entry) => entry.name === 'Second')
        ?.models.map((entry) => entry.name),
    ).toEqual(['b']);
  });
});

describe('the default-model button inside a select row', () => {
  it("keeps its pointerup out of the select item's selection", () => {
    // The Radix select item selects on the item's own pointerup, which bubbles
    // from a nested button and unmounts the row before the button's click can
    // fire - a dead press. The button stops the pointerup; the guard keeps it.
    const star = readFileSync(
      path.resolve(__dirname, '../DefaultStarButton.tsx'),
      'utf8',
    );
    expect(star).toMatch(/stopPropagation/);
    // The marker is a star, filled while the row is the default: a text label is
    // what this row used to carry and the star is the ask it was replaced with.
    expect(star).toMatch(/<Star/);
    const source = readFileSync(
      path.resolve(__dirname, '../ModelSelectItem.tsx'),
      'utf8',
    );
    expect(source).toMatch(/<DefaultStarButton/);
    // The row must ask for the pointerup stop: dropping it re-creates the dead
    // press with the rest of the gate still green.
    expect(source).toMatch(/stopPointerUp/);
  });
});
