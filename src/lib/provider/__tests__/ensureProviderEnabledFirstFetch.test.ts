import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Enabling a provider is the one moment the app may fetch on its own (#273), and
 * it is the same moment the built-in models are seeded: the provider has to offer
 * something to pick the first time it is switched on. The seam is the use case -
 * what it writes and whether it asked the endpoint - because the caller in the
 * add-provider dialog only sees the result.
 */
const mocks = vi.hoisted(() => ({
  providers: [] as Array<Record<string, unknown>>,
  modelRows: [] as Array<Record<string, unknown>>,
  upsert: vi.fn(async (_entity: Record<string, unknown>) => {}),
  setVisibility: vi.fn(async (_name: string, _visible: boolean) => {}),
  save: vi.fn(async (_provider: string, models: unknown[]) => {
    // Saving is what the static seed does, and the store keeps what it wrote: an
    // emptiness check made after the seed would then see a full list and stay
    // quiet, which is exactly the mistake this fixture refuses to hide.
    mocks.modelRows = models as Array<Record<string, unknown>>;
  }),
  fetchIfNeeded: vi.fn(async (_name: string) => {}),
}));

vi.mock('../ProviderRepository', () => ({
  providerRepository: {
    getAll: async () => mocks.providers,
    upsert: mocks.upsert,
    setVisibility: mocks.setVisibility,
  },
}));
vi.mock('../ModelRepository', () => ({
  modelRepository: {
    get: async () => mocks.modelRows,
    save: mocks.save,
  },
}));
vi.mock('../services/ProviderModelService', () => ({
  providerModelService: {
    fetchIfNeeded: (name: string) => mocks.fetchIfNeeded(name),
  },
}));
vi.mock('@/lib/llm', () => ({ syncDynamicProviders: async () => {} }));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EnsureProviderEnabledUseCase } from '../usecases/EnsureProviderEnabled';

beforeEach(() => {
  mocks.providers = [];
  mocks.modelRows = [];
  mocks.upsert.mockClear();
  mocks.setVisibility.mockClear();
  mocks.save.mockClear();
  mocks.fetchIfNeeded.mockClear();
});

describe('the one fetch that enabling a provider is allowed to make', () => {
  it('enables a newly added mobile endpoint after saving its URL, not on later edits', () => {
    const dialog = readFileSync(
      resolve(__dirname, '../../../components/settings/AddProvidersDialog.tsx'),
      'utf8',
    );
    const saved = dialog.indexOf(
      'updateProviderConfigUseCase.execute(finalId,',
    );
    const enabled = dialog.indexOf(
      'ensureProviderEnabledUseCase.execute(finalId)',
    );
    expect(saved).toBeGreaterThan(-1);
    expect(enabled).toBeGreaterThan(saved);
    expect(enabled).toBeLessThan(
      dialog.indexOf('setCustomModalOpen(false)', saved),
    );
    expect(dialog).not.toContain(
      'ensureProviderEnabledUseCase.execute(editingName)',
    );
  });

  it('pulls the list once for a provider enabled with nothing to show', async () => {
    await new EnsureProviderEnabledUseCase().execute('DeepSeek');

    expect(mocks.fetchIfNeeded.mock.calls.map((call) => call[0])).toEqual([
      'DeepSeek',
    ]);
  });

  it('pulls the list for a provider that is back on view with an empty list', async () => {
    mocks.providers = [{ name: 'homelab', url: 'http://homelab:1234/v1' }];
    mocks.modelRows = [];

    await new EnsureProviderEnabledUseCase().execute('homelab');

    expect(mocks.setVisibility).toHaveBeenCalledWith('homelab', true);
    expect(mocks.fetchIfNeeded.mock.calls.map((call) => call[0])).toEqual([
      'homelab',
    ]);
  });

  it('leaves a provider that already has a list alone', async () => {
    mocks.providers = [{ name: 'homelab', url: 'http://homelab:1234/v1' }];
    mocks.modelRows = [{ name: 'qwen3-32b' }];

    await new EnsureProviderEnabledUseCase().execute('homelab');

    expect(mocks.setVisibility).toHaveBeenCalledWith('homelab', true);
    expect(mocks.fetchIfNeeded).not.toHaveBeenCalled();
  });

  it('still enables the provider when that first pull fails', async () => {
    mocks.fetchIfNeeded.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await new EnsureProviderEnabledUseCase().execute('DeepSeek');

    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });
});
