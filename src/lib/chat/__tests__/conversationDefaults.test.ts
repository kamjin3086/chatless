import { expect, it, vi } from 'vitest';
import { newChatDefaults } from '../conversationDefaults';
const defaults = vi.hoisted(() => ({
  level: 'high',
  pair: { provider: 'local', modelId: 'm' },
}));
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getDefaultThinkingLevel: async () => defaults.level,
      getDefaultModelPair: async () => defaults.pair,
    },
  },
}));
it('snapshots both stars once and respects the starter choices including auto', async () => {
  const first = await newChatDefaults('default-model');
  defaults.level = 'low';
  defaults.pair = { provider: 'other', modelId: 'n' };
  expect(first).toEqual({
    providerName: 'local',
    modelId: 'm',
    params: { enableThinkingLevel: true, thinkingLevel: 'high' },
  });
  expect(await newChatDefaults('default')).toEqual({
    providerName: 'other',
    modelId: 'n',
    params: { enableThinkingLevel: true, thinkingLevel: 'low' },
  });
  expect(await newChatDefaults('manual', 'manual-provider', {})).toEqual({
    providerName: 'manual-provider',
    modelId: 'manual',
    params: {},
  });
});
