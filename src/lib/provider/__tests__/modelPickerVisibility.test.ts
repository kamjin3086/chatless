import { describe, expect, it } from 'vitest';
import {
  hasPickableModels,
  isModelPickable,
  isProviderSelectable,
  selectPickableModels,
  selectSelectableProviders,
} from '../modelPickerVisibility';

const base = { name: 'Provider' };

describe('model picker provider visibility', () => {
  it('offers a user-added provider that needs a key but has none', () => {
    // A local OpenAI-compatible endpoint is created with requiresKey=true and
    // no key; it must still be reachable from the picker.
    expect(isProviderSelectable({
      ...base, name: 'homelab', isUserAdded: true, requiresApiKey: true, default_api_key: null, models: [],
    })).toBe(true);
  });

  it('offers providers that need no key', () => {
    expect(isProviderSelectable({ ...base, requiresApiKey: false })).toBe(true);
  });

  it('offers providers with a provider-level or model-level key', () => {
    expect(isProviderSelectable({ ...base, requiresApiKey: true, default_api_key: 'sk-live' })).toBe(true);
    expect(isProviderSelectable({
      ...base, requiresApiKey: true, default_api_key: '   ',
      models: [{ api_key: 'model-key' }],
    })).toBe(true);
  });

  it('keeps unconfigured key-requiring built-ins out of the picker', () => {
    expect(isProviderSelectable({
      ...base, requiresApiKey: true, default_api_key: null, models: [{ api_key: null }],
    })).toBe(false);
  });

  it('respects an explicit hide flag even for user-added providers', () => {
    expect(isProviderSelectable({ ...base, isUserAdded: true, requiresApiKey: false, isVisible: false })).toBe(false);
  });

  it('filters a mixed provider list without reordering it', () => {
    const providers = [
      { name: 'Hidden', isVisible: false, requiresApiKey: false },
      { name: 'LM Studio', requiresApiKey: false },
      { name: 'DeepSeek', requiresApiKey: true, default_api_key: null, models: [] },
      { name: 'homelab', isUserAdded: true, requiresApiKey: true, models: [] },
      { name: 'OpenAI', requiresApiKey: true, default_api_key: 'sk-set' },
    ];
    expect(selectSelectableProviders(providers).map((p) => p.name))
      .toEqual(['LM Studio', 'homelab', 'OpenAI']);
  });

  it('tolerates missing input', () => {
    expect(selectSelectableProviders(undefined)).toEqual([]);
    expect(isProviderSelectable(null)).toBe(false);
  });
});

describe('model picker row enablement', () => {
  it('takes a model out of the chooser only when the user turned it off', () => {
    expect(isModelPickable({ enabled: false })).toBe(false);
    expect(isModelPickable({ enabled: true })).toBe(true);
    // A projection that says nothing about enablement records no decision, so the
    // row stays on offer: absence is not an opt-out.
    expect(isModelPickable({})).toBe(true);
    expect(isModelPickable(undefined)).toBe(false);
  });

  it('keeps the enabled rows of a provider in its own order', () => {
    const rows: Array<{ name: string; enabled?: boolean }> = [
      { name: 'enabled', enabled: true },
      { name: 'disabled', enabled: false },
      { name: 'untouched' },
    ];
    expect(selectPickableModels(rows).map((model) => model.name)).toEqual([
      'enabled',
      'untouched',
    ]);
    expect(selectPickableModels(undefined)).toEqual([]);
  });

  it('tells a provider with nothing enabled apart from one with a model to pick', () => {
    expect(hasPickableModels({ name: 'P', models: [{ name: 'm', enabled: false }] })).toBe(false);
    expect(hasPickableModels({ name: 'P', models: [{ name: 'm', enabled: true }] })).toBe(true);
    expect(hasPickableModels({ name: 'P', models: [] })).toBe(false);
    expect(hasPickableModels({ name: 'P' })).toBe(false);
    expect(hasPickableModels(null)).toBe(false);
  });
});
