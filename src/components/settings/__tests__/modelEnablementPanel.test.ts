import { readFileSync } from 'node:fs';
import path from 'node:path';
import React, { createElement, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import type { ModelMetadata, ProviderMetadata } from '@/lib/metadata/types';
import { applyModelEnablementUseCase } from '@/lib/provider/usecases/ApplyModelEnablement';
import { ModelEnablementDialog } from '../ModelEnablementDialog';
import { buildSettingsEnablementProviders } from '../settingsEnablementProviders';
import {
  compareModels,
  formatConfirmedRemovalNotice,
  formatModelListLastUpdated,
  formatModelRemovalDescription,
  mergedRetiredModelIds,
  modelEnablementEmptyStateKey,
  modelEnablementPanelView,
  modelRemovalConfirmationRows,
  writtenEnablementFlags,
} from '../modelEnablementPanelPresentation';
import { formatModelEnablementCount } from '@/components/modelEnablementCounts';

const state = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  /** every tick handler the panel rendered, in row order */
  tickHandlers: [] as Array<(checked: boolean) => void>,
  /** every bulk handler the panel rendered, in button order: all, none, invert */
  bulkHandlers: [] as Array<() => void>,
  /** the 只看待选 lens handler, whenever the panel rendered the toggle */
  untickedHandlers: [] as Array<() => void>,
  /** the footer's 立即更新 handler, whatever else the panel rendered */
  refreshHandler: null as null | (() => void),
  /** every toast the panel raised, in the words it raised it */
  toasts: [] as Array<{ tone: string; message: string }>,
  storageWrites: [] as string[],
  repositoryCalls: [] as string[],
  fetchCalls: [] as Array<[string, unknown]>,
  /** what the next fetch answers; a test replaces it to walk the result copy */
  fetchResult: { status: 'applied', added: [], removed: [] } as Record<
    string,
    unknown
  >,
  /** the removal set the service is holding, per provider */
  pendingRemovals: {} as Record<string, string[]>,
  /** when each provider's list was last pulled; null means never */
  lastFetchAt: null as number | null,
  appliedPendingRemovals: [] as string[],
}));

vi.stubGlobal('React', React);

vi.mock('@/store/localeStore', () => {
  const getState = () => ({ locale: state.locale });
  const useLocaleStore = (
    selector: (snapshot: ReturnType<typeof getState>) => unknown,
  ) => selector(getState());
  return { useLocaleStore: Object.assign(useLocaleStore, { getState }) };
});

// The dialog is a portal in the browser; inline it so SSR markup sees the panel.
vi.mock('@/components/ui/dialog', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    Dialog: inline,
    DialogContent: inline,
    DialogHeader: inline,
    DialogTitle: inline,
    DialogDescription: inline,
    DialogTrigger: inline,
    DialogFooter: inline,
  };
});

// Keep the checkbox's checked/unchecked contract, and keep the tick handler for
// the one test that has to run it without a DOM.
vi.mock('@/components/ui/checkbox', () => {
  const Checkbox = ({
    checked,
    disabled,
    onCheckedChange,
  }: {
    checked?: boolean;
    disabled?: boolean;
    onCheckedChange?: (checked: boolean) => void;
  }) => {
    if (onCheckedChange) state.tickHandlers.push(onCheckedChange);
    return createElement('input', {
      type: 'checkbox',
      'data-state': checked ? 'checked' : 'unchecked',
      'data-disabled': disabled ? 'disabled' : undefined,
    });
  };
  return { Checkbox };
});

// A static render keeps no host-element handler, so the buttons hand theirs back:
// the bulk bar's three in render order (全选, 全不选, 反选) and the footer's 立即更新.
vi.mock('@/components/ui/button', () => {
  /** the text a button shows, whatever else it holds (the refresh button has an icon) */
  const textOf = (node: React.ReactNode): string =>
    Array.isArray(node)
      ? node.map(textOf).join('')
      : typeof node === 'string'
        ? node
        : '';
  return {
    Button: ({
      children,
      onClick,
      'aria-pressed': ariaPressed,
    }: {
      children?: React.ReactNode;
      onClick?: () => void;
      'aria-pressed'?: boolean;
    }) => {
      const label = textOf(children);
      if (onClick && (label === '立即更新' || label === 'Refresh now')) {
        state.refreshHandler = onClick;
      }
      if (onClick && ['全选', '全不选', '反选'].includes(label)) {
        state.bulkHandlers.push(onClick);
      }
      if (onClick && ['只看待选', 'Show unchecked only'].includes(label)) {
        state.untickedHandlers.push(onClick);
      }
      return createElement(
        'button',
        { type: 'button', 'aria-pressed': ariaPressed },
        children,
      );
    },
  };
});

// The confirmation is the house alert dialog; inline it, but only while it is open -
// a panel that has nothing to ask about renders no confirmation markup at all.
vi.mock('@/components/ui/alert-dialog', () => {
  const inline = ({ children }: PropsWithChildren) => children;
  return {
    AlertDialog: ({
      open,
      children,
    }: PropsWithChildren & { open?: boolean }) => (open ? children : null),
    AlertDialogContent: inline,
    AlertDialogHeader: inline,
    AlertDialogTitle: inline,
    AlertDialogDescription: inline,
    AlertDialogFooter: inline,
    AlertDialogCancel: inline,
    AlertDialogAction: ({ children }: PropsWithChildren) => children,
  };
});

// The notices a refresh or a confirmed removal raise go through the house toast
// wrapper.
vi.mock('@/components/ui/sonner', () => ({
  toast: {
    info: (message: string) => state.toasts.push({ tone: 'info', message }),
    error: (message: string) => state.toasts.push({ tone: 'error', message }),
  },
}));

// The write seam is the use case (#276); the panel is only what hands it a change,
// so it is mocked here and driven for real in its own test file.
vi.mock('@/lib/provider/usecases/ApplyModelEnablement', () => ({
  applyModelEnablementUseCase: {
    execute: vi.fn(async () => ({
      turnedOff: [],
      clearedCurrentModel: false,
      clearedDefault: false,
    })),
  },
  onModelEnablementChanged: vi.fn(() => () => {}),
}));

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      setModelEnablement: () => {
        state.storageWrites.push('setModelEnablement');
        return Promise.resolve();
      },
    },
  },
}));
vi.mock('@/lib/provider/ModelRepository', () => ({
  modelRepository: {
    get: () => {
      state.repositoryCalls.push('get');
      return Promise.resolve([]);
    },
    setEnablement: () => {
      state.repositoryCalls.push('setEnablement');
      return Promise.resolve();
    },
    getLastFetchAt: () => Promise.resolve(state.lastFetchAt),
  },
}));

// The fetch seam is the service; the panel is what asks it for one answer, so it is
// mocked here and answered per test.
vi.mock('@/lib/provider/services/ProviderModelService', () => ({
  providerModelService: {
    fetchIfNeeded: (name: string, options?: unknown) => {
      state.fetchCalls.push([name, options]);
      return Promise.resolve(state.fetchResult);
    },
    getPendingRemovals: (name: string) => state.pendingRemovals[name] ?? [],
    // The apply hands back the ids it really retired, and nothing when the set
    // was already empty: the confirmation's notice is counted from them.
    applyPendingRemovals: (name: string) => {
      const removed = state.pendingRemovals[name] ?? [];
      state.appliedPendingRemovals.push(name);
      state.pendingRemovals[name] = [];
      return Promise.resolve(removed);
    },
  },
}));

const model = (
  name: string,
  label: string | undefined,
  enabled: boolean,
): ModelMetadata => ({ name, label, aliases: [name], enabled });

/** Five rows, two of them enabled - the shape the acceptance criteria count on. */
const alpha: ProviderMetadata = {
  name: 'alpha',
  displayName: 'Alpha AI',
  api_base_url: 'https://alpha.example/v1',
  requiresApiKey: false,
  models: [
    model('gpt-4o', 'GPT-4o', true),
    model('gpt-4o-mini', 'GPT-4o mini', true),
    model('o1', 'o1 Reasoning', false),
    model('o3', undefined, false),
    model('gpt-3.5-turbo', 'GPT-3.5 Turbo', false),
  ],
};
const beta: ProviderMetadata = {
  name: 'beta',
  api_base_url: 'https://beta.example/v1',
  requiresApiKey: false,
  models: [model('claude-x', 'Claude X', true)],
};

/** Thirteen rows - one more than the twelve a full page holds. */
const pack: ProviderMetadata = {
  name: 'pack',
  displayName: 'Pack AI',
  api_base_url: 'https://pack.example/v1',
  requiresApiKey: false,
  models: Array.from({ length: 13 }, (_, index) =>
    model(
      `pack-model-${index + 1}`,
      `Pack Model ${index + 1}`,
      index % 2 === 0,
    ),
  ),
};

/** Five rows stored out of settings order, for the ordering assertions. */
const mixed: ProviderMetadata = {
  name: 'mixed',
  displayName: 'Mixed AI',
  api_base_url: 'https://mixed.example/v1',
  requiresApiKey: false,
  models: [
    model('gpt-3.5-turbo', 'GPT-3.5 Turbo', false),
    model('o3', undefined, false),
    model('gpt-4o', 'GPT-4o', true),
    model('gpt-4o-mini', 'GPT-4o mini', true),
    model('o1', 'o1 Reasoning', false),
  ],
};

/** What the entries hand the panel: every visible provider, flags already filled in. */
const providers = [alpha, beta];
const retired = { alpha: ['gpt-3.5-turbo'] };
const noop = () => {};
const execute = vi.mocked(applyModelEnablementUseCase.execute);

function renderPanel(props: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(ModelEnablementDialog, {
      open: true,
      onOpenChange: noop,
      providers,
      ...props,
    }),
  );
}

beforeEach(() => {
  state.locale = 'zh';
  state.tickHandlers = [];
  state.bulkHandlers = [];
  state.untickedHandlers = [];
  state.refreshHandler = null;
  state.toasts = [];
  state.storageWrites = [];
  state.repositoryCalls = [];
  state.fetchCalls = [];
  state.fetchResult = { status: 'applied', added: [], removed: [] };
  state.pendingRemovals = {};
  state.lastFetchAt = null;
  state.appliedPendingRemovals = [];
  execute.mockClear();
});

describe('model enablement panel view', () => {
  it('opens on the asked-for provider and falls back to the first one', () => {
    expect(
      modelEnablementPanelView({ providers, providerName: 'beta' })
        .activeProvider,
    ).toBe('beta');
    // An entry naming a provider the chooser does not offer must not blank the panel.
    expect(
      modelEnablementPanelView({ providers, providerName: 'missing' })
        .activeProvider,
    ).toBe('alpha');
    expect(modelEnablementPanelView({ providers }).activeProvider).toBe(
      'alpha',
    );
  });

  it('counts the provider whole while the search only narrows the rows', () => {
    const all = modelEnablementPanelView({ providers });
    expect(all.enabledCount).toBe(2);
    expect(all.totalCount).toBe(5);
    expect(all.rows.map((row) => row.id)).toEqual([
      'gpt-4o',
      'gpt-4o-mini',
      'o1',
      'o3',
      'gpt-3.5-turbo',
    ]);

    const filtered = modelEnablementPanelView({ providers, query: 'gpt-4' });
    expect(filtered.rows.map((row) => row.id)).toEqual([
      'gpt-4o',
      'gpt-4o-mini',
    ]);
    // The search decides what the list shows, not what the provider holds: the
    // count line stays the provider's whole story.
    expect(filtered.enabledCount).toBe(2);
    expect(filtered.totalCount).toBe(5);

    // A filter that matches nothing leaves an empty view - and the count line
    // still tells the provider's own totals.
    const none = modelEnablementPanelView({
      providers,
      query: 'no-such-model',
    });
    expect(none.rows).toEqual([]);
    expect(none.enabledCount).toBe(2);
    expect(none.totalCount).toBe(5);
  });

  it('matches the filter on the display name and the model id, either case', () => {
    expect(
      modelEnablementPanelView({ providers, query: 'TURBO' }).rows.map(
        (row) => row.id,
      ),
    ).toEqual(['gpt-3.5-turbo']);
    expect(
      modelEnablementPanelView({ providers, query: 'mini' }).rows.map(
        (row) => row.id,
      ),
    ).toEqual(['gpt-4o-mini']);
    // A row with no label reads by its id, so the filter still reaches it.
    expect(
      modelEnablementPanelView({ providers, query: 'O3' }).rows.map(
        (row) => row.id,
      ),
    ).toEqual(['o3']);
  });

  it('marks a local row the endpoint no longer offers', () => {
    const rows = modelEnablementPanelView({
      providers,
      retiredModelIds: retired,
    }).rows;
    expect(rows.filter((row) => row.retired).map((row) => row.id)).toEqual([
      'gpt-3.5-turbo',
    ]);
    // A row the remote still offers is never marked.
    expect(rows.filter((row) => !row.retired)).toHaveLength(4);
    // Nothing is marked when nobody says the remote moved on.
    expect(
      modelEnablementPanelView({ providers }).rows.some((row) => row.retired),
    ).toBe(false);
  });

  it('shows a local tick over the stored flag without rewriting the rows', () => {
    const view = modelEnablementPanelView({
      providers,
      ticks: { alpha: { 'gpt-4o': false, o1: true } },
    });
    expect(view.rows.filter((row) => row.enabled).map((row) => row.id)).toEqual(
      ['gpt-4o-mini', 'o1'],
    );
    expect(view.enabledCount).toBe(2);
    expect(view.totalCount).toBe(5);
    // The rows handed in are untouched: this slice persists nothing.
    expect(alpha.models.map((row) => row.enabled)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('narrows the open tab to the unticked rows and keeps the provider counts', () => {
    const all = modelEnablementPanelView({ providers });
    const lens = modelEnablementPanelView({ providers, onlyUnticked: true });
    // Two of the five are ticked; the lens shows the three that are not.
    expect(lens.rows.map((row) => row.id)).toEqual([
      'o1',
      'o3',
      'gpt-3.5-turbo',
    ]);
    expect(lens.rows.every((row) => !row.enabled)).toBe(true);
    // The lens is a viewing filter, not a new scope: the count line stays the
    // provider's, exactly what it said without the lens.
    expect(lens.enabledCount).toBe(all.enabledCount);
    expect(lens.totalCount).toBe(all.totalCount);
  });

  it('intersects the open tab, the search and the unticked lens', () => {
    const view = modelEnablementPanelView({
      providers,
      query: 'gpt',
      onlyUnticked: true,
    });
    // 'gpt' leaves three rows on the open tab, two of them ticked.
    expect(view.rows.map((row) => row.id)).toEqual(['gpt-3.5-turbo']);
    // The counts stay the provider's whole story - five rows, two of them
    // ticked - whatever the search leaves in view.
    expect(view.enabledCount).toBe(2);
    expect(view.totalCount).toBe(5);
    // The other tab keeps its own answer: its only row is ticked, so the lens
    // empties the view while the count line still tells the provider's story.
    const onBeta = modelEnablementPanelView({
      providers,
      providerName: 'beta',
      query: 'claude',
      onlyUnticked: true,
    });
    expect(onBeta.rows).toEqual([]);
    expect(onBeta.enabledCount).toBe(1);
    expect(onBeta.totalCount).toBe(1);
  });

  it('counts the open tab whole when the search and the lens meet on one row', () => {
    const trio: ProviderMetadata = {
      name: 'trio',
      displayName: 'Trio',
      api_base_url: 'https://trio.example/v1',
      requiresApiKey: false,
      models: [
        model('trio-one', 'Trio One', true),
        model('trio-two', 'Trio Two', false),
        model('trio-three', 'Trio Three', false),
      ],
    };
    // Both providers are on offer, so a count that leaked across tabs would
    // read 3 / 8 instead of this tab's own story.
    const both = [trio, alpha];
    const lens = modelEnablementPanelView({
      providers: both,
      providerName: 'trio',
      query: 'trio-two',
      onlyUnticked: true,
    });
    // The search matches one unticked row and the lens keeps it in view, while
    // the count line still says what the provider holds: one of three on.
    expect(lens.rows.map((row) => row.id)).toEqual(['trio-two']);
    expect(lens.enabledCount).toBe(1);
    expect(lens.totalCount).toBe(3);

    // Ticking the visible row moves the count and empties the lens at once:
    // the row leaves the view, the provider keeps it.
    const ticked = modelEnablementPanelView({
      providers: both,
      providerName: 'trio',
      query: 'trio-two',
      onlyUnticked: true,
      ticks: { trio: { 'trio-two': true } },
    });
    expect(ticked.rows).toEqual([]);
    expect(ticked.enabledCount).toBe(2);
    expect(ticked.totalCount).toBe(3);

    // The count follows the open tab: the other provider tells its own story.
    const onAlpha = modelEnablementPanelView({
      providers: both,
      providerName: 'alpha',
      query: 'trio-two',
      onlyUnticked: true,
    });
    expect(onAlpha.rows).toEqual([]);
    expect(onAlpha.enabledCount).toBe(2);
    expect(onAlpha.totalCount).toBe(5);
  });

  it('drops a newly ticked match from the lens without touching the provider total', () => {
    const before = modelEnablementPanelView({
      providers,
      query: 'gpt-3',
      onlyUnticked: true,
    });
    expect(before.rows.map((row) => row.id)).toEqual(['gpt-3.5-turbo']);
    const after = modelEnablementPanelView({
      providers,
      query: 'gpt-3',
      onlyUnticked: true,
      ticks: { alpha: { 'gpt-3.5-turbo': true } },
    });
    // The tick lands through the broadcast, and the row leaves the lens at once.
    expect(after.rows).toEqual([]);
    // The provider still holds the model: the total is untouched, and the tick
    // still shows in the count it belongs to.
    expect(after.totalCount).toBe(before.totalCount);
    expect(after.enabledCount).toBe(before.enabledCount + 1);
  });

  it('folds what a write decided into the rows on screen', () => {
    // The broadcast names ids, so a screen re-reads them and shows what was decided:
    // `gpt-4o` came off, `o1` went on, and an id the list no longer has is left out.
    const reread = [
      { name: 'gpt-4o', enabled: false },
      { name: 'gpt-4o-mini', enabled: true },
      { name: 'o1', enabled: true },
      { name: 'retired-but-gone' },
    ];
    const flags = writtenEnablementFlags(reread, [
      'gpt-4o',
      'o1',
      'retired-but-gone',
      'never-seen',
    ]);
    expect(flags).toEqual({
      'gpt-4o': false,
      o1: true,
      'retired-but-gone': false,
    });

    // Overlaid on the stored rows, the count line follows the write without reopening.
    const view = modelEnablementPanelView({
      providers,
      ticks: { alpha: flags },
    });
    expect(view.rows.filter((row) => row.enabled).map((row) => row.id)).toEqual(
      ['gpt-4o-mini', 'o1'],
    );
    expect(view.enabledCount).toBe(2);
    expect(view.totalCount).toBe(5);
  });

  it('formats the count line in both locales', () => {
    expect(
      formatModelEnablementCount((key) => translate('zh', key), 2, 5),
    ).toBe('已启用 2 / 共 5');
    expect(
      formatModelEnablementCount((key) => translate('en', key), 2, 5),
    ).toBe('Enabled 2 of 5');
  });

  it('says when the list was last pulled, and 从未更新 when it never was', () => {
    const now = Date.now();
    const minutes = now - 5 * 60 * 1000;
    const days = now - 3 * 24 * 60 * 60 * 1000;
    expect(
      formatModelListLastUpdated((key) => translate('zh', key), minutes, 'zh'),
    ).toContain('上次更新：5 分钟前');
    expect(
      formatModelListLastUpdated((key) => translate('zh', key), days, 'zh'),
    ).toContain('上次更新：3 天前');
    expect(
      formatModelListLastUpdated((key) => translate('en', key), days, 'en'),
    ).toContain('Last updated 3 days ago');
    // A provider nobody ever fetched says so in its own words, not with silence.
    expect(
      formatModelListLastUpdated((key) => translate('zh', key), null, 'zh'),
    ).toBe('从未更新');
    expect(
      formatModelListLastUpdated((key) => translate('en', key), null, 'en'),
    ).toBe('Never updated');
  });

  it('names the models a big-diff answer wants back, by the name the panel shows', () => {
    const rows = modelRemovalConfirmationRows(alpha.models ?? [], [
      'gpt-3.5-turbo',
      'o3',
      'gone-already',
    ]);
    expect(rows).toEqual([
      { id: 'gpt-3.5-turbo', display: 'GPT-3.5 Turbo' },
      { id: 'o3', display: 'o3' },
      // A row the list no longer has is still asked about, by its id.
      { id: 'gone-already', display: 'gone-already' },
    ]);
    // The line names the provider the question was raised for, so a tab switch
    // cannot leave the confirmation unattached to its provider.
    expect(
      formatModelRemovalDescription(
        (key) => translate('zh', key),
        6,
        'Alpha AI',
      ),
    ).toContain('远端 Alpha AI 不再提供 6 个模型');
    expect(
      formatModelRemovalDescription(
        (key) => translate('en', key),
        6,
        'Alpha AI',
      ),
    ).toContain('The Alpha AI endpoint no longer offers 6 models');
  });

  it('names a confirmed removal the way the small answer names it, and says nothing for a no-op', () => {
    expect(
      formatConfirmedRemovalNotice(
        (key) => translate('zh', key),
        ['gpt-4o-mini', 'o3'],
      ),
    ).toBe('远端已移除 2 个模型（已清理）');
    expect(
      formatConfirmedRemovalNotice((key) => translate('zh', key), ['o3']),
    ).toBe('远端已移除 1 个模型（已清理）');
    expect(
      formatConfirmedRemovalNotice(
        (key) => translate('en', key),
        ['gpt-4o-mini'],
      ),
    ).toBe('Removed 1 model the endpoint no longer offers');
    // A confirmation that found nothing pending retired nothing: it has nothing
    // to say, which is what keeps a no-op from raising a notice.
    expect(
      formatConfirmedRemovalNotice((key) => translate('zh', key), []),
    ).toBe('');
  });

  it('reads a panel self-made answer over what the entry handed in', () => {
    // The entry may still be showing the list it loaded; a fetch the panel made is the
    // newer answer, and an empty one is how a retired badge goes away.
    expect(
      mergedRetiredModelIds({ alpha: ['a'], beta: ['b'] }, { alpha: ['c'] }),
    ).toEqual({ alpha: ['c'], beta: ['b'] });
    expect(mergedRetiredModelIds({ alpha: ['a'] }, { alpha: [] })).toEqual({
      alpha: [],
    });
    expect(mergedRetiredModelIds(undefined, {})).toEqual({});
  });
});

describe('model enablement panel markup', () => {
  it('renders the title, the count line, the tabs and every row in Chinese', () => {
    const html = renderPanel({ retiredModelIds: retired });
    expect(html).toContain('选择模型');
    expect(html).toContain('已启用 2 / 共 5');
    expect(html).toContain('Alpha AI');
    expect(html).toContain('beta');
    // two ticked, three not, out of the five rows on the open tab
    expect(html.match(/data-state="checked"/g)?.length).toBe(2);
    expect(html.match(/data-state="unchecked"/g)?.length).toBe(3);
    expect(html).toContain('>GPT-4o<');
    expect(html).toContain('>gpt-4o-mini<');
    // a retired row keeps its provider model id on screen beside the badge
    expect(html).toContain('>gpt-3.5-turbo<');
    expect(html.match(/远端已下线/g)?.length).toBe(1);
    expect(html).toContain('筛选模型');
  });

  it('localizes the count line, the badge and the bulk actions in English', () => {
    state.locale = 'en';
    const html = renderPanel({ retiredModelIds: retired });
    expect(html).toContain('Choose models');
    expect(html).toContain('Enabled 2 of 5');
    expect(html.match(/No longer offered/g)?.length).toBe(1);
    expect(html).toContain('Select all');
    expect(html).toContain('Select none');
    expect(html).toContain('Invert');
    expect(html).toContain('Filter models');
  });

  it('keeps the three bulk actions clickable and named', () => {
    const html = renderPanel();
    for (const label of ['全选', '全不选', '反选']) {
      const button = html.match(new RegExp(`<button[^>]*>${label}</button>`));
      expect(button?.[0]).toBeTruthy();
      expect(button?.[0]).not.toContain('disabled');
    }
    // one handler per bulk button, in the order the bar renders them - the footer's
    // 立即更新 is its own seam and is not counted here
    expect(state.bulkHandlers).toHaveLength(3);
    expect(state.refreshHandler).toBeTypeOf('function');
  });

  it('renders the 只看待选 toggle with its pressed state, in both languages', () => {
    const html = renderPanel();
    expect(html).toMatch(/aria-pressed="false"[^>]*>只看待选</);
    // Toggling the lens is a viewing decision: it writes nothing, stores nothing
    // and asks the endpoint nothing.
    expect(state.untickedHandlers).toHaveLength(1);
    state.untickedHandlers[0]?.();
    expect(state.storageWrites).toEqual([]);
    expect(state.repositoryCalls).toEqual([]);
    expect(state.fetchCalls).toEqual([]);
    expect(execute).not.toHaveBeenCalled();

    state.locale = 'en';
    expect(renderPanel()).toMatch(/>Show unchecked only<\/button>/);
  });

  it('opens straight on the tab an entry asked for', () => {
    const onBeta = renderPanel({ providerName: 'beta' });
    expect(onBeta).toMatch(/data-state="active"[^>]*>beta</);
    expect(onBeta).not.toMatch(/data-state="active"[^>]*>Alpha AI</);
    expect(onBeta).toContain('>Claude X<');

    const onAlpha = renderPanel();
    expect(onAlpha).toMatch(/data-state="active"[^>]*>Alpha AI</);
  });

  it('makes no write and no request while it is only shown', () => {
    // The panel's own write path is the use case (#276); it raises no toast of its
    // own, and it never reads a provider list or fetches one.
    const html = renderPanel({ retiredModelIds: retired });
    expect(state.tickHandlers).toHaveLength(5);
    expect(state.storageWrites).toEqual([]);
    expect(state.repositoryCalls).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    expect(html).toContain('已启用 2 / 共 5');
  });
});

describe('model enablement panel pagination and layout', () => {
  it('orders the rendered rows the way the settings list does', () => {
    const html = renderPanel({ providers: [mixed] });
    // The display names in render order: brand first, then version down,
    // then variant down - the order the settings list shows the same rows in.
    const rendered = [...html.matchAll(/dark:text-slate-100">([^<]+)</g)].map(
      (match) => match[1],
    );
    expect(rendered).toEqual([
      'o3',
      'o1 Reasoning',
      'GPT-4o mini',
      'GPT-4o',
      'GPT-3.5 Turbo',
    ]);
    // The other tab keeps its own rows, untouched by the ordering.
    const onBeta = renderPanel({
      providers: [mixed, beta],
      providerName: 'beta',
    });
    expect(onBeta).toContain('>Claude X<');
  });

  it('sorts by brand, then version down, then variant down', () => {
    const sorted = [...(mixed.models ?? [])]
      .sort(compareModels)
      .map((entry) => entry.name);
    expect(sorted).toEqual([
      'o3',
      'o1',
      'gpt-4o-mini',
      'gpt-4o',
      'gpt-3.5-turbo',
    ]);
  });

  it('shows a full page of twelve and keeps the thirteenth in the bulk scope', () => {
    const html = renderPanel({ providers: [pack] });
    // The page starts at twelve rows; the thirteenth waits on page two.
    expect(html.match(/type="checkbox"/g)?.length).toBe(12);
    expect(html).toContain('1 / 2');
    // The bulk bar still reaches the whole match, page break or no page break.
    state.bulkHandlers[0]();
    const change = execute.mock.calls[0][1];
    expect(change).toMatchObject({ kind: 'bulk', operation: 'all' });
    const ids = change.modelIds ?? [];
    expect(ids).toHaveLength(13);
    expect(ids).toContain('pack-model-13');
  });

  it('reaches the matching rows on every page and no other tab', () => {
    renderPanel({ providers: [pack, beta] });
    state.bulkHandlers[0]();
    const change = execute.mock.calls[0][1];
    const ids = change.modelIds ?? [];
    expect(ids).toHaveLength(13);
    expect(ids).not.toContain('claude-x');
  });

  it('clamps the page back when the last row of a page disappears', async () => {
    const { clampPage } = await import('../useModelListPage');
    expect(clampPage(1, 2)).toBe(1);
    expect(clampPage(2, 2)).toBe(2);
    // The only row on page two is gone: twelve rows fill a single page, and
    // page two is no longer a page.
    expect(clampPage(2, 1)).toBe(1);
    expect(clampPage(0, 3)).toBe(1);
    expect(clampPage(9, 3)).toBe(3);
  });

  it('grows the page into the room a list area leaves', async () => {
    const { measuredPageSize } = await import('../useModelListPage');
    // The browser numbers that broke the first cut: a 600px list area whose
    // rendered rows fill 180px - five 36px rows - reports scrollHeight 600,
    // because scrollHeight is never smaller than the area itself. A decision
    // read against scrollHeight took that room for a content hug, and the
    // page shrank but never grew. The decision reads the rendered list's own
    // height instead: with 8px of spare the area holds floor((600 - 8) / 36)
    // = 16 rows, so a pack with more than a dozen matches spreads over pages
    // of 16 and what is left instead of staying at 12.
    expect(measuredPageSize(600, 180, 36, 8)).toBe(16);
  });

  it('shrinks the page when the rows overflow and caps it however tall the area grows', async () => {
    const { measuredPageSize } = await import('../useModelListPage');
    // 25 rows of 36px overflow a 200px area: the page falls to what fits,
    // floor((200 - 8) / 36) = 5 rows.
    expect(measuredPageSize(200, 900, 36, 8)).toBe(5);
    // However tall the area grows, a page never holds more than the cap.
    expect(measuredPageSize(5000, 180, 36, 8)).toBe(30);
  });

  it('leaves a hugging or exactly filled area alone', async () => {
    const { measuredPageSize } = await import('../useModelListPage');
    // An area whose height is its content - a dialog collapsed onto the list -
    // is not a constraint: measuring it would shrink the page one row at a
    // time down to a single row. The same goes for a page that fills the area
    // to within the hug tolerance: measuring again changes nothing, so there
    // is no successive shrink.
    expect(measuredPageSize(180, 180, 36, 8)).toBeNull();
    expect(measuredPageSize(440, 432, 36, 8)).toBeNull();
    // An area too small to paginate, or a row height nothing has measured yet,
    // hold the last good page size too.
    expect(measuredPageSize(60, 180, 36, 8)).toBeNull();
    expect(measuredPageSize(600, 0, 0, 8)).toBeNull();
  });

  it('observes the list area through its real element lifecycle', () => {
    // The panel's list area lives in a dialog portal that mounts when the
    // dialog opens and is replaced whenever the portal rebuilds. A ref object
    // read once per effect would leave the observer watching a detached node;
    // the container ref is a callback that records the attached node, the
    // measurement effect keys on that node, and its cleanup disconnects when
    // the node detaches.
    const source = readFileSync(
      path.resolve(__dirname, '../useModelListPage.ts'),
      'utf8',
    );
    expect(source).toMatch(/containerRef = React\.useCallback/);
    expect(source).toMatch(/setContainerNode\(/);
    expect(source).toMatch(/containerNode,\s*resetKey,\s*rows\.length/);
    expect(source).toMatch(/ro\.disconnect\(\)/);
  });

  it('says no match when the unticked lens empties a provider that has models', () => {
    // The lens narrowing a provider with models to nothing is a filter result,
    // in the lens's own words, not a claim that the provider holds no data.
    expect(
      modelEnablementEmptyStateKey({
        query: '',
        onlyUnticked: true,
        totalCount: 5,
      }),
    ).toBe('modelChooser.noSearchResults');
    expect(
      translate(
        'zh',
        modelEnablementEmptyStateKey({
          query: '',
          onlyUnticked: true,
          totalCount: 5,
        }),
      ),
    ).toBe('无匹配结果');
    // A provider with no models at all still says there is no model data.
    expect(
      modelEnablementEmptyStateKey({
        query: '',
        onlyUnticked: true,
        totalCount: 0,
      }),
    ).toBe('modelChooser.noModels');
    expect(
      modelEnablementEmptyStateKey({
        query: '',
        onlyUnticked: false,
        totalCount: 5,
      }),
    ).toBe('modelChooser.noModels');
    // A search that matches nothing says so with the lens on or off.
    expect(
      modelEnablementEmptyStateKey({
        query: 'zz',
        onlyUnticked: false,
        totalCount: 5,
      }),
    ).toBe('modelChooser.noSearchResults');
    expect(
      modelEnablementEmptyStateKey({
        query: 'zz',
        onlyUnticked: true,
        totalCount: 5,
      }),
    ).toBe('modelChooser.noSearchResults');
  });

  it('lets the toolbar wrap so the search stays usable at narrow widths', () => {
    const html = renderPanel();
    // The toolbar wraps instead of squeezing the search box, and the search
    // keeps a minimum width of its own when the buttons wrap below it.
    expect(html).toContain('flex shrink-0 flex-wrap items-center gap-1.5');
    expect(html).toContain('relative min-w-40 flex-1');
  });
});

describe('the settings entry into the shared panel', () => {
  it('opens on the clicked provider even when it holds no models', () => {
    const empty: ProviderMetadata = {
      name: 'empty',
      displayName: 'Empty Co',
      api_base_url: 'https://empty.example/v1',
      requiresApiKey: false,
      models: [],
    };
    const html = renderPanel({ providers: [empty], providerName: 'empty' });
    // The clicked provider is the tab, with nothing to fall back to and nothing
    // to show: the count says 0 of 0 and the list says it has no models.
    expect(html).toMatch(/data-state="active"[^>]*>Empty Co</);
    expect(html).toContain('已启用 0 / 共 0');
    expect(html).toContain('无可用模型数据');
    // Showing the panel writes nothing and asks the endpoint nothing.
    expect(state.storageWrites).toEqual([]);
    expect(state.fetchCalls).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('pins the settings trigger outside the list guard and bound to its provider', () => {
    // A static render keeps no host state, so what the settings card wires is
    // read from its own source - the gate shape of the write hookup test.
    const source = readFileSync(
      path.resolve(__dirname, '../ProviderSettings.tsx'),
      'utf8',
    );
    // The entry is a sibling above the model list: it renders whatever the
    // list below does - empty, filtered or still unread.
    const trigger = source.indexOf('data-enablement-provider');
    const list = source.indexOf('<ProviderModelList');
    expect(trigger).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(trigger);
    // It opens the shared dialog on this provider through the settings
    // projection: the chooser's visible providers with this card's own full
    // live rows substituted for the clicked one, so the panel's tabs switch.
    // Never a one-provider list, and never the search-filtered list below.
    const dialog = source.indexOf('<ModelEnablementDialog');
    expect(dialog).toBeGreaterThan(-1);
    const dialogBlock = source.slice(dialog, source.indexOf('/>', dialog));
    expect(dialogBlock).toContain('buildSettingsEnablementProviders(');
    expect(dialogBlock).toContain('modelsForDisplay');
    expect(dialogBlock).toContain('providerName={provider.name}');
    // The trigger's label is the shared count line, counted over those rows.
    expect(source).toContain('countEnablement(modelsForDisplay)');
    expect(source).toContain('formatModelEnablementCount(');
    // A tick only flips the flags, so the card's list subscription compares
    // them too - otherwise the count above the list would keep the old number.
    expect(source).toContain('m.enabled === next[i].enabled');
    // Opening the panel asks the network for nothing: the card itself holds no
    // fetch, and the dialog's own no-fetch gate is the markup test above.
    expect(source).not.toContain('fetchIfNeeded');
  });
});

describe('the settings provider projection', () => {
  // The settings entry and the chat chooser must not disagree about who is on
  // offer. The projection starts from the same visible providers the chooser
  // offers - the full live metadata, not the pickable subset the dropdown
  // narrows to - substitutes the clicked provider's own settings rows for its
  // entry, and appends it when chat does not offer it. It builds a view: the
  // live metadata it is built from is never written, so opening the panel
  // changes nothing about what chat offers.
  interface LiveProvider extends ProviderMetadata {
    isVisible?: boolean;
  }

  const sharedId = 'shared-model';
  const alphaLive: LiveProvider = {
    name: 'alpha',
    displayName: 'Alpha AI',
    api_base_url: 'https://alpha.example/v1',
    requiresApiKey: false,
    models: [
      model('gpt-4o', 'GPT-4o', true),
      model(sharedId, 'Alpha Shared', false),
    ],
  };
  const betaLive: LiveProvider = {
    name: 'beta',
    api_base_url: 'https://beta.example/v1',
    requiresApiKey: false,
    models: [
      model('claude-x', 'Claude X', true),
      model(sharedId, 'Beta Shared', true),
    ],
  };
  /** The third provider chat does not offer: the user hid it. */
  const hiddenLive: LiveProvider = {
    name: 'hidden',
    displayName: 'Hidden Co',
    api_base_url: 'https://hidden.example/v1',
    requiresApiKey: true,
    isVisible: false,
    models: [model('hidden-model', 'Hidden Model', true)],
  };
  const live: LiveProvider[] = [alphaLive, betaLive, hiddenLive];

  it('keeps one entry per provider name and substitutes the clicked rows', () => {
    // A stale duplicate of beta in the live metadata must not become a second
    // tab, and the entry that stays must be the clicked one's, not the stale copy.
    const staleBeta: LiveProvider = {
      ...betaLive,
      models: [model('claude-x', 'Claude X', true)],
    };
    const clickedBeta: LiveProvider = { ...betaLive };
    const projection = buildSettingsEnablementProviders(
      [alphaLive, staleBeta, betaLive, hiddenLive],
      clickedBeta,
    );
    expect(projection.map((entry) => entry.name)).toEqual(['alpha', 'beta']);
    expect(projection[1]).toEqual(clickedBeta);
  });

  it('opens on the clicked provider and switches without mixing rows', () => {
    const projection = buildSettingsEnablementProviders(live, { ...betaLive });
    // The hidden provider stays out: chat does not offer it, and the projection
    // does not add a provider nobody clicked.
    expect(projection.map((entry) => entry.name)).toEqual(['alpha', 'beta']);

    // Opened on the clicked provider: its own rows, and no other provider's.
    const onBeta = renderPanel({ providers: projection, providerName: 'beta' });
    expect(onBeta).toMatch(/data-state="active"[^>]*>beta</);
    expect(onBeta).toContain('>Claude X<');
    expect(onBeta).toContain('>Beta Shared<');
    expect(onBeta).not.toContain('>GPT-4o<');
    expect(onBeta).not.toContain('>Alpha Shared<');
    // The tick on this tab names this provider and its own rows. The rows
    // render in the settings order, which puts the shared row (no brand) first.
    expect(state.tickHandlers).toHaveLength(2);
    state.tickHandlers[0](false);
    expect(execute).toHaveBeenCalledWith('beta', {
      kind: 'models',
      modelIds: [sharedId],
      enabled: false,
    });

    // Switching to the other provider lists only its rows: the id both
    // providers carry shows this provider's own label, never the other's row.
    execute.mockClear();
    state.tickHandlers = [];
    const onAlpha = renderPanel({
      providers: projection,
      providerName: 'alpha',
    });
    expect(onAlpha).toMatch(/data-state="active"[^>]*>Alpha AI</);
    expect(onAlpha).toContain('>GPT-4o<');
    expect(onAlpha).toContain('>Alpha Shared<');
    expect(onAlpha).not.toContain('>Claude X<');
    expect(onAlpha).not.toContain('>Beta Shared<');
    // A write on the switched tab names the switched provider: its own row,
    // second in the settings order, past the unbranded shared row.
    state.tickHandlers[1](false);
    expect(execute).toHaveBeenCalledWith('alpha', {
      kind: 'models',
      modelIds: ['gpt-4o'],
      enabled: false,
    });
  });

  it('opens on the clicked provider even when its settings rows are empty', () => {
    const projection = buildSettingsEnablementProviders(live, {
      ...betaLive,
      models: [],
    });
    const html = renderPanel({ providers: projection, providerName: 'beta' });
    expect(html).toMatch(/data-state="active"[^>]*>beta</);
    expect(html).toContain('已启用 0 / 共 0');
    expect(html).toContain('无可用模型数据');
    // Opening the panel asks the endpoint nothing.
    expect(state.fetchCalls).toEqual([]);
    expect(state.storageWrites).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('appends a provider chat does not offer and keeps it out of chat', () => {
    const projection = buildSettingsEnablementProviders(live, hiddenLive);
    // Appended after the visible providers: the panel opens on it, and the
    // appended entry keeps the visibility it came with, so chat still does not
    // offer it. The live metadata is not written: the projection is a local view.
    expect(projection.map((entry) => entry.name)).toEqual([
      'alpha',
      'beta',
      'hidden',
    ]);
    expect(projection[2].isVisible).toBe(false);
    expect(hiddenLive.isVisible).toBe(false);
    const html = renderPanel({ providers: projection, providerName: 'hidden' });
    expect(html).toMatch(/data-state="active"[^>]*>Hidden Co</);
    expect(html).toContain('已启用 1 / 共 1');
    expect(state.fetchCalls).toEqual([]);
  });
});

describe('model enablement panel writes', () => {
  it('writes a tick through the use case, on the provider on screen', () => {
    renderPanel();
    expect(state.tickHandlers).toHaveLength(5);

    // Rows render in the settings order the panel reuses: `o3` leads, and
    // index 2 is `gpt-4o-mini`.
    state.tickHandlers[2](true);
    state.tickHandlers[0](false);

    expect(execute.mock.calls).toEqual([
      ['alpha', { kind: 'models', modelIds: ['gpt-4o-mini'], enabled: true }],
      ['alpha', { kind: 'models', modelIds: ['o3'], enabled: false }],
    ]);
    // Nothing writes behind the use case's back.
    expect(state.storageWrites).toEqual([]);
  });

  it('hands each bulk action the rows the open tab shows, and no others', () => {
    renderPanel();
    state.bulkHandlers[0]();
    state.bulkHandlers[1]();
    state.bulkHandlers[2]();

    const onAlpha = alpha.models.map((model) => model.name);
    expect(execute.mock.calls).toEqual([
      ['alpha', { kind: 'bulk', operation: 'all', modelIds: onAlpha }],
      ['alpha', { kind: 'bulk', operation: 'none', modelIds: onAlpha }],
      ['alpha', { kind: 'bulk', operation: 'invert', modelIds: onAlpha }],
    ]);

    // On the other tab the same buttons act on that provider's rows only.
    execute.mockClear();
    state.bulkHandlers = [];
    renderPanel({ providerName: 'beta' });
    state.bulkHandlers[0]();
    expect(execute).toHaveBeenCalledWith('beta', {
      kind: 'bulk',
      operation: 'all',
      modelIds: ['claude-x'],
    });
  });

  it('hooks the write and the broadcast up, keeping every notice in the two handlers that raise one', () => {
    // A static render runs no effect, so what the panel hooks itself up to is read
    // from its own source - the gate shape of the composer height test.
    const source = readFileSync(
      path.resolve(__dirname, '../ModelEnablementDialog.tsx'),
      'utf8',
    );
    expect(source).toContain('applyModelEnablementUseCase.execute(');
    expect(source).toContain('onModelEnablementChanged(');
    // A bulk action is bounded by the view it can see, filter included; the filter
    // itself is the view test, the id scoping the use case test.
    const bulk = source.slice(source.indexOf('function bulk('));
    expect(bulk.slice(0, bulk.indexOf('}'))).toContain('view.rows');
    // The 只看待选 lens reaches the view the way the query does: the rows the lens
    // leaves are what the list shows and the bulk actions reach.
    const viewCall = source.slice(
      source.indexOf('modelEnablementPanelView({'),
      source.indexOf('});', source.indexOf('modelEnablementPanelView({')),
    );
    expect(viewCall).toContain('onlyUnticked');
    // #284's contract, still: a tick is the use case's write and notice, and it asks
    // the endpoint nothing. One toast, naming the count, is the use case's.
    const tick = source.slice(
      source.indexOf('function write('),
      source.indexOf('function bulk('),
    );
    expect(tick).not.toMatch(/toast|fetch/);
    // #285's notice is the refresh's and #273's is the confirmation's: the panel
    // makes no request and raises no toast anywhere except those two handlers.
    const refresh = source.slice(
      source.indexOf('async function refresh('),
      source.indexOf('function confirmRemovals('),
    );
    expect(refresh).toContain('providerModelService.fetchIfNeeded(');
    expect(refresh).toContain('force: true');
    expect(refresh).toContain('toast.');
    const confirm = source.slice(
      source.indexOf('function confirmRemovals('),
      source.indexOf('function cancelRemovals('),
    );
    expect(confirm).toContain('providerModelService.applyPendingRemovals(');
    expect(confirm).toContain('formatConfirmedRemovalNotice(');
    expect(confirm).toContain('toast.info(');
    const before = source.slice(0, source.indexOf('async function refresh('));
    const after = source.slice(source.indexOf('function cancelRemovals('));
    expect(before).not.toMatch(/toast\w*\.|toast\(/);
    expect(after).not.toMatch(/toast\w*\.|toast\(/);
  });
});

describe('model enablement panel refresh', () => {
  it('puts 立即更新 in the footer and shows 从未更新 for a provider never fetched', () => {
    state.lastFetchAt = null;
    const html = renderPanel();
    expect(html).toContain('>立即更新<');
    expect(html).toContain('model-enablement-updated');
    // Nothing is pulled on open, and the line says what is true: never updated.
    expect(state.fetchCalls).toEqual([]);
    expect(
      html.match(/data-model-enablement-updated="true"[^>]*>([^<]*)/)?.[1],
    ).toBe('从未更新');

    state.locale = 'en';
    const en = renderPanel();
    expect(en).toContain('>Refresh now<');
    expect(
      en.match(/data-model-enablement-updated="true"[^>]*>([^<]*)/)?.[1],
    ).toBe('Never updated');
  });

  it('asks the open provider for one answer, with force', async () => {
    renderPanel({ providerName: 'beta' });
    await state.refreshHandler?.();
    expect(state.fetchCalls).toEqual([['beta', { force: true }]]);
  });

  it('tells a failed pull, an empty answer and a too-soon click apart', async () => {
    for (const [status, message] of [
      ['failed', '更新失败，模型列表保持不变'],
      ['empty', '端点没有返回任何模型，列表保持不变'],
      ['throttled', '刚刚更新过，请稍后再试'],
    ] as const) {
      state.toasts = [];
      state.fetchResult = { status };
      renderPanel();
      await state.refreshHandler?.();
      expect(state.toasts.map((toast) => toast.message)).toEqual([message]);
    }

    // English says the same three things in three different strings.
    state.toasts = [];
    state.locale = 'en';
    state.fetchResult = { status: 'empty' };
    renderPanel();
    await state.refreshHandler?.();
    expect(state.toasts[0]?.message).toBe(
      'The endpoint returned no models, so the list is unchanged',
    );
  });

  it('names how many models an applied answer removed, and stays quiet when it removed none', async () => {
    state.fetchResult = {
      status: 'applied',
      added: ['new-one'],
      removed: ['gpt-3.5-turbo', 'o3'],
    };
    renderPanel();
    await state.refreshHandler?.();
    expect(state.toasts.map((toast) => toast.message)).toEqual([
      '远端已移除 2 个模型（已清理）',
    ]);

    state.toasts = [];
    state.fetchResult = { status: 'applied', added: ['new-one'], removed: [] };
    renderPanel();
    await state.refreshHandler?.();
    expect(state.toasts).toEqual([]);
  });

  it('reads the stored timestamp back after a fetch that landed', async () => {
    // The service stamps only the answers that count; the panel reads the stamp rather
    // than assuming one, so a failed pull leaves the line saying what it said.
    state.fetchResult = { status: 'failed' };
    state.lastFetchAt = Date.now() - 3 * 24 * 60 * 60 * 1000;
    renderPanel();
    await state.refreshHandler?.();
    expect(state.fetchCalls).toHaveLength(1);
  });

  it('asks about a confirmation-worthy answer instead of telling the user it is done', async () => {
    state.fetchResult = {
      status: 'needs-confirmation',
      added: [],
      removed: ['gpt-3.5-turbo', 'o3'],
      confirmRemovals: async () => {},
    };
    renderPanel();
    await state.refreshHandler?.();
    // The dialog is what names the removals, so a refresh that asks raises no toast,
    // and nothing is retired until the answer comes back: the service still holds them.
    expect(state.toasts).toEqual([]);
    expect(state.appliedPendingRemovals).toEqual([]);
    // And the question is the house dialog, naming the set and applying it in its own
    // corner of the source: a static render cannot open it, so what it asks is read
    // from where it is asked.
    const source = readFileSync(
      path.resolve(__dirname, '../ModelEnablementDialog.tsx'),
      'utf8',
    );
    expect(source).toContain("t('modelEnablement.confirm.title')");
    const confirm = source.slice(
      source.indexOf('function confirmRemovals('),
      source.indexOf('function cancelRemovals('),
    );
    expect(confirm).toContain('providerModelService.applyPendingRemovals(');
    // The confirmation answers for the provider and the ids it carries - never
    // for whichever tab happens to be open when the user answers.
    expect(confirm).not.toContain('view.activeProvider');
    // Cancelling is not an answer: it closes the dialog and touches nothing.
    const cancel = source.slice(
      source.indexOf('function cancelRemovals('),
      source.indexOf('const lastUpdated'),
    );
    expect(cancel).not.toMatch(
      /applyPendingRemovals|setEnablement|fetchIfNeeded/,
    );
  });
});
