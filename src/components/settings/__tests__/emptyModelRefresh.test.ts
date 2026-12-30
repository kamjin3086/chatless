import React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { EmptyModelRefresh } from '../EmptyModelRefresh';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock('@/lib/provider/services/ProviderModelService', () => ({
  providerModelService: { fetchIfNeeded: mocks.fetch },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: mocks }));
vi.mock('@/i18n/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: () => [false, vi.fn()],
}));

beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.clearAllMocks();
});

it('requests the named gateway only on tap and then lets the user choose models', async () => {
  const onChoose = vi.fn();
  mocks.fetch.mockResolvedValue({
    status: 'applied',
    added: ['example'],
    removed: [],
  });
  const button = EmptyModelRefresh({ provider: 'homelab', onChoose });
  expect(mocks.fetch).not.toHaveBeenCalled();
  await button.props.onClick();
  expect(mocks.fetch).toHaveBeenCalledWith('homelab', { force: true });
  expect(onChoose).toHaveBeenCalledOnce();
});

it.each(['empty', 'failed'])(
  'explains %s without opening an empty chooser',
  async (status) => {
    const onChoose = vi.fn();
    mocks.fetch.mockResolvedValue({ status });
    await EmptyModelRefresh({ provider: 'homelab', onChoose }).props.onClick();
    expect(onChoose).not.toHaveBeenCalled();
    expect(status === 'failed' ? mocks.error : mocks.info).toHaveBeenCalledWith(
      `modelEnablement.refresh.${status}`,
    );
  },
);
