import React, { createElement, type PropsWithChildren } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import type { Locale } from '@/i18n/types';
import type { ModelMetadata, ProviderMetadata } from '@/lib/metadata/types';
import { ModelEnablementDialog } from '../ModelEnablementDialog';
import {
  formatModelEnablementCount,
  modelEnablementPanelView,
} from '../modelEnablementPanelPresentation';

const state = vi.hoisted(() => ({
  locale: 'zh' as Locale,
  /** every tick handler the panel rendered, in row order */
  tickHandlers: [] as Array<(checked: boolean) => void>,
  storageWrites: [] as string[],
  repositoryCalls: [] as string[],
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
vi.mock('@/components/ui/checkbox', () => ({
  Checkbox: ({
    checked,
    onCheckedChange,
  }: {
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
  }) => {
    if (onCheckedChange) state.tickHandlers.push(onCheckedChange);
    return createElement('input', {
      type: 'checkbox',
      'data-state': checked ? 'checked' : 'unchecked',
    });
  },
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

/** What the entries hand the panel: every visible provider, flags already filled in. */
const providers = [alpha, beta];
const retired = { alpha: ['gpt-3.5-turbo'] };
const noop = () => {};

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
  state.storageWrites = [];
  state.repositoryCalls = [];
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

  it('counts what the filter leaves in view, not the whole provider', () => {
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
    expect(filtered.enabledCount).toBe(2);
    expect(filtered.totalCount).toBe(2);

    // A filter that matches nothing leaves an empty view, not the whole list.
    const none = modelEnablementPanelView({
      providers,
      query: 'no-such-model',
    });
    expect(none.rows).toEqual([]);
    expect(none.enabledCount).toBe(0);
    expect(none.totalCount).toBe(0);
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

  it('formats the count line in both locales', () => {
    expect(
      formatModelEnablementCount((key) => translate('zh', key), 2, 5),
    ).toBe('已启用 2 / 共 5');
    expect(
      formatModelEnablementCount((key) => translate('en', key), 2, 5),
    ).toBe('Enabled 2 of 5');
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

  it('keeps the three bulk actions present but inert in this slice', () => {
    const html = renderPanel();
    for (const label of ['全选', '全不选', '反选']) {
      expect(html).toMatch(
        new RegExp(`<button[^>]*disabled[^>]*>${label}</button>`),
      );
    }
  });

  it('opens straight on the tab an entry asked for', () => {
    const onBeta = renderPanel({ providerName: 'beta' });
    expect(onBeta).toMatch(/data-state="active"[^>]*>beta</);
    expect(onBeta).not.toMatch(/data-state="active"[^>]*>Alpha AI</);
    expect(onBeta).toContain('>Claude X<');

    const onAlpha = renderPanel();
    expect(onAlpha).toMatch(/data-state="active"[^>]*>Alpha AI</);
  });

  it('makes no write and no request while it is shown, and none on a tick', () => {
    const onSubmit = vi.fn();
    const html = renderPanel({ retiredModelIds: retired, onSubmit });
    expect(state.tickHandlers.length).toBe(5);

    state.tickHandlers[0](true);
    state.tickHandlers[2](true);

    expect(onSubmit).not.toHaveBeenCalled();
    expect(state.storageWrites).toEqual([]);
    expect(state.repositoryCalls).toEqual([]);
    // the panel renders what the entries hand it; it reads nothing itself
    expect(html).toContain('已启用 2 / 共 5');
  });
});
