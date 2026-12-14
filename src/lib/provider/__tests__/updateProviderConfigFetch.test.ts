import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Saving a provider's config - URL included - answers "is the endpoint
 * reachable", not "which models does it have": #273 keeps the model list out
 * of the save path. The seam is the use case: a changed URL re-checks status,
 * and the list moves only when the user asks the shared panel to. The
 * opt-in form stays available for callers that did ask.
 */
const mocks = vi.hoisted(() => ({
  getAll: vi.fn(async () => [] as unknown[]),
  update: vi.fn(async (_p: unknown) => {}),
  setProviderKey: vi.fn(async (_name: string, _key: string) => {}),
  removeProviderKey: vi.fn(async (_name: string) => {}),
  refresh: vi.fn(async (_name: string) => ({}) as unknown),
  fetchIfNeeded: vi.fn(async (_name: string) => undefined),
  syncDynamicProviders: vi.fn(async () => {}),
}));

vi.mock('../ProviderRepository', () => ({
  providerRepository: {
    getAll: () => mocks.getAll(),
    update: (p: unknown) => mocks.update(p),
  },
}));
vi.mock('@/lib/llm/KeyManager', () => ({
  KeyManager: {
    setProviderKey: (name: string, key: string) =>
      mocks.setProviderKey(name, key),
    removeProviderKey: (name: string) => mocks.removeProviderKey(name),
  },
}));
vi.mock('../services/ProviderStatusService', () => ({
  providerStatusService: { refresh: (name: string) => mocks.refresh(name) },
}));
vi.mock('../services/ProviderModelService', () => ({
  providerModelService: {
    fetchIfNeeded: (name: string) => mocks.fetchIfNeeded(name),
  },
}));
vi.mock('../ModelRepository', () => ({
  modelRepository: { get: vi.fn(async () => []) },
}));
vi.mock('@/lib/llm', () => ({
  syncDynamicProviders: () => mocks.syncDynamicProviders(),
}));

import { updateProviderConfigUseCase } from '../usecases/UpdateProviderConfig';
import { refreshProviderUseCase } from '../usecases/RefreshProvider';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('saving a provider config and the model list', () => {
  it('re-checks status when the URL changes, and never fetches models', async () => {
    mocks.getAll.mockResolvedValue([
      { name: 'Gateway', url: 'https://old.example/v1' },
    ]);
    mocks.refresh.mockResolvedValue({
      name: 'Gateway',
      url: 'https://new.example/v1',
      status: 'CONNECTED',
    });

    await updateProviderConfigUseCase.execute('Gateway', {
      url: 'https://new.example/v1',
    });

    expect(mocks.refresh).toHaveBeenCalledWith('Gateway');
    expect(mocks.fetchIfNeeded).not.toHaveBeenCalled();
  });

  it('does not re-check status or fetch when the endpoint did not change', async () => {
    mocks.getAll.mockResolvedValue([
      { name: 'Gateway', url: 'https://same.example/v1' },
    ]);

    await updateProviderConfigUseCase.execute('Gateway', {
      displayName: 'Gateway renamed',
    });

    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.fetchIfNeeded).not.toHaveBeenCalled();
  });
});

describe('the explicit opt-in still reaches the model list', () => {
  it('fetches for a connected provider when the caller asks with models', async () => {
    mocks.refresh.mockResolvedValue({ name: 'Gateway', status: 'CONNECTED' });

    await refreshProviderUseCase.execute('Gateway', { withModels: true });

    expect(mocks.refresh).toHaveBeenCalledWith('Gateway');
    expect(mocks.fetchIfNeeded).toHaveBeenCalledWith('Gateway');
  });
});
