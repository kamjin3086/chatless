import { describe, expect, it } from 'vitest';
import { mapToProviderWithStatus } from '@/lib/provider/transform';
import { ProviderStatus, type ModelEntity, type ProviderEntity } from '@/lib/provider/types';

/**
 * The chooser reads this projection rather than the repository: `providerStore` maps
 * every provider through it before the list reaches a conversation. A projection that
 * picks a fixed set of fields decides what the picker is allowed to offer, so a tick
 * that stops here leaves the chooser offering models the user has turned off.
 */
const providerWith = (models: Array<Partial<ModelEntity>>) =>
  ({
    name: 'Gateway',
    displayName: 'Gateway',
    url: 'http://gateway.test/v1',
    requiresKey: false,
    status: ProviderStatus.CONNECTED,
    lastChecked: 0,
    apiKey: null,
    models: models.map(
      (model) =>
        ({
          provider: 'Gateway',
          name: model.name,
          aliases: [model.name ?? ''],
          ...model,
        }) as ModelEntity,
    ),
  }) as ProviderEntity & { models: ModelEntity[] };

const modelsOf = (models: Array<Partial<ModelEntity>>) =>
  mapToProviderWithStatus(providerWith(models)).models;

describe('model enablement through the chooser projection', () => {
  it('carries the tick of every row through to the chooser', () => {
    expect(
      modelsOf([{ name: 'on', enabled: true }, { name: 'off', enabled: false }]).map((model) => [
        model.name,
        model.enabled,
      ]),
    ).toEqual([
      ['on', true],
      ['off', false],
    ]);
  });

  it('leaves a row that carries no enablement opinion without one', () => {
    // "Nobody said" is not "the user turned it off": inventing false here is what would
    // empty a picker fed by a list that never went through the repository.
    const [row] = modelsOf([{ name: 'handed-in' }]);
    expect(row.enabled).toBeUndefined();
  });

  it('keeps the fields the chooser already depended on', () => {
    const [row] = modelsOf([{ name: 'deepseek-chat', label: 'DeepSeek Chat', enabled: true }]);
    expect(row).toMatchObject({
      name: 'deepseek-chat',
      label: 'DeepSeek Chat',
      aliases: ['deepseek-chat'],
      enabled: true,
    });
  });
});
