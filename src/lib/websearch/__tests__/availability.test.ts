import { describe, expect, it } from 'vitest';
import { resolveWebSearchAvailability } from '../availability';

const base = {
  mode: 'smart',
  initialized: true,
  offline: false,
  providerToUse: 'duckduckgo',
  keys: {},
};

describe('resolveWebSearchAvailability', () => {
  it('enables smart/prefer for a configured provider', () => {
    expect(resolveWebSearchAvailability(base)).toEqual({
      mode: 'smart',
      enabled: true,
    });
    expect(
      resolveWebSearchAvailability({
        ...base,
        mode: 'prefer',
        providerToUse: 'brave',
        keys: { apiKeyBrave: 'k' },
      }),
    ).toEqual({ mode: 'prefer', enabled: true });
  });
  it('fails closed when unhydrated, off, or offline', () => {
    expect(
      resolveWebSearchAvailability({ ...base, initialized: false }),
    ).toMatchObject({ enabled: false, reason: 'unhydrated' });
    expect(
      resolveWebSearchAvailability({ ...base, mode: 'off' }),
    ).toMatchObject({ enabled: false, reason: 'off' });
    expect(
      resolveWebSearchAvailability({ ...base, offline: true }),
    ).toMatchObject({ enabled: false, reason: 'offline' });
  });
  it('reports unconfigured separately from a mode denial', () => {
    expect(
      resolveWebSearchAvailability({ ...base, providerToUse: 'bing' }),
    ).toMatchObject({
      enabled: false,
      reason: 'unconfigured',
      mode: undefined,
    });
    expect(
      resolveWebSearchAvailability({ ...base, providerToUse: 'nope' }),
    ).toMatchObject({ reason: 'unconfigured' });
  });
});
