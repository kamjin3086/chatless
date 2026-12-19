import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/i18n/types';
import type { ProviderMetadata } from '@/lib/metadata/types';
import { ChatEmptyState, type ChatSetupState } from '../ChatEmptyState';

const mocks = vi.hoisted(() => ({ locale: 'zh' as Locale }));

vi.mock('../ModelSelector', () => ({
  ModelSelector: ({ setupLabel }: { setupLabel: string }) =>
    createElement('button', {}, setupLabel),
}));

// The copy under test comes from the real dictionaries; only the chosen locale is
// held still.
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: (selector: (state: { locale: Locale }) => unknown) =>
    selector({ locale: mocks.locale }),
}));

beforeAll(() => vi.stubGlobal('React', React));
afterEach(() => {
  mocks.locale = 'zh';
});

const provider: ProviderMetadata = {
  name: 'local',
  api_base_url: 'http://localhost',
  requiresApiKey: false,
  models: [{ name: 'local-model', aliases: [] }],
};

function render(
  setupState: ChatSetupState,
  allMetadata: ProviderMetadata[] = [],
) {
  return renderToStaticMarkup(
    createElement(ChatEmptyState, {
      setupState,
      modelPicker: {
        allMetadata,
        catalogMetadata: allMetadata,
        currentModelId: null,
        onModelChange: vi.fn(),
      },
    }),
  );
}

describe('new conversation setup', () => {
  it('shows a loading status without suggesting a setup action before initialization', () => {
    const html = render('initializing');
    expect(html).toContain('role="status"');
    expect(html).not.toMatch(/<button|<a /u);
  });

  it('links directly to adding a provider when none exist', () => {
    expect(render('no_provider')).toContain(
      'href="/settings?tab=localModels&amp;action=addProvider"',
    );
  });

  it('surfaces the real model-picker entry when a model is available', () => {
    const html = render('no_model', [provider]);
    expect(html).toContain('<button>');
    expect(html).not.toContain('href=');
  });

  it('sends users to model settings rather than an empty picker when no models are selectable', () => {
    const html = render('no_model', [{ ...provider, requiresApiKey: true }]);
    expect(html).toContain('href="/settings?tab=localModels"');
    expect(html).not.toContain('<button');
  });

  /**
   * The provider is configured and has models; the user has simply not enabled one.
   * Sending them to settings for that hides the choice they actually have to make.
   */
  it('points a conversation with nothing enabled at choosing a model', () => {
    const nothingEnabled = { ...provider, models: [] };

    const zh = render('nothing_enabled', [nothingEnabled]);
    expect(zh).toContain('还没有启用任何模型');
    expect(zh).toContain('<button>');
    expect(zh).not.toContain('href=');

    mocks.locale = 'en';
    const en = render('nothing_enabled', [nothingEnabled]);
    expect(en).toContain('No models are enabled yet');
    expect(en).toContain('Choose model');
    expect(en).not.toContain('href=');
  });

  it('still sends a user to model settings when nothing is enabled and no provider is reachable', () => {
    const html = render('nothing_enabled', [
      { ...provider, requiresApiKey: true, models: [] },
    ]);
    expect(html).toContain('href="/settings?tab=localModels"');
    expect(html).not.toContain('<button');
  });

  it('leaves the actual composer as the only ready-state entry', () => {
    const html = render('ready', [provider]);
    expect(html).toContain('<h2');
    expect(html).not.toMatch(/<button|<a /u);
  });
});
