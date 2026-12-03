import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A connection check answers one question - is the endpoint reachable - and
 * #273 decided it is not a request for the model list. The fetch is now opt-in,
 * so the seam is the controller: what a check does to the model list, with and
 * without the caller asking for it.
 */
const mocks = vi.hoisted(() => ({
  refresh: vi.fn(async (_name: string) => ({}) as unknown),
  fetchIfNeeded: vi.fn(async (_name: string) => undefined),
  setConnecting: vi.fn(),
  setStatus: vi.fn(),
}));

vi.mock('../services/ProviderStatusService', () => ({
  providerStatusService: {
    refresh: (name: string) => mocks.refresh(name),
  },
}));
vi.mock('../services/ProviderModelService', () => ({
  providerModelService: {
    fetchIfNeeded: (name: string) => mocks.fetchIfNeeded(name),
  },
}));
vi.mock('@/store/providerMetaStore', () => ({
  useProviderMetaStore: {
    getState: () => ({ setConnecting: mocks.setConnecting }),
  },
}));
vi.mock('@/store/providerStatusStore', () => ({
  useProviderStatusStore: { getState: () => ({ setStatus: mocks.setStatus }) },
}));

import { checkController } from '../check-controller';

/** The check runs on a debounce timer and then fetches on another one. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  mocks.refresh.mockReset();
  mocks.fetchIfNeeded.mockReset();
  mocks.refresh.mockResolvedValue({
    name: 'Gateway',
    status: 'CONNECTED',
    lastChecked: Date.now(),
  });
});

describe('what a connection check does to the model list', () => {
  it('leaves the model list alone after a successful check', async () => {
    await checkController.requestCheck('Gateway', {
      reason: 'manual',
      debounceMs: 0,
    });
    await settled();

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.fetchIfNeeded).not.toHaveBeenCalled();
  });

  it('pulls the models anyway when the caller asks for it', async () => {
    await checkController.requestCheck('Gateway-with-models', {
      reason: 'manual',
      debounceMs: 0,
      withModels: true,
    });
    await settled();

    expect(mocks.fetchIfNeeded).toHaveBeenCalledWith('Gateway-with-models');
  });
});
