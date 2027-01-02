import { describe, expect, it } from 'vitest';
import { decideProtocol } from '../resolveAgentToolCapability';

const auto = { strategy: 'auto', scope: 'auto' } as const;
const model = 'Qwen4-35B-A3B';
describe('protocol decisions use the real wire adapter, not vendor substrings', () => {
  it.each([
    'openai-compatible',
    'openai',
    'gemini',
    'anthropic',
    'deepseek',
  ] as const)('uses native schemas on %s', (adapter) => {
    expect(decideProtocol(adapter, model, auto)).toMatchObject({
      track: 'native',
      scope: 'auto',
      verification: 'unverified',
      renderMode: 'tool_role',
    });
  });
  it.each(['ollama', 'openai-responses', 'unknown'] as const)(
    'keeps text-only %s honest',
    (adapter) => {
      expect(decideProtocol(adapter, model, auto).track).toBe('prompt');
      expect(() =>
        decideProtocol(adapter, model, {
          scope: 'provider',
          strategy: 'native',
        }),
      ).toThrow(/Native/);
    },
  );
  it('honors scoped negative evidence only in Auto', () => {
    expect(
      decideProtocol('openai-compatible', model, auto, 'unsupported').track,
    ).toBe('prompt');
    expect(
      decideProtocol(
        'openai-compatible',
        model,
        { strategy: 'native', scope: 'provider' },
        'unsupported',
      ).track,
    ).toBe('native');
  });
  it('preserves incompatible models, exact preferences and disabled mode', () => {
    expect(decideProtocol('openai-compatible', 'gpt-oss-20b', auto).track).toBe(
      'prompt',
    );
    expect(
      decideProtocol('openai-compatible', model, {
        scope: 'model',
        strategy: 'prompt',
      }),
    ).toMatchObject({
      track: 'prompt',
      scope: 'model',
      strategy: { source: 'user' },
    });
    expect(
      decideProtocol('openai-compatible', model, {
        scope: 'legacy',
        strategy: 'disabled',
      }),
    ).toMatchObject({
      track: 'disabled',
      strategy: { useNative: false, usePromptInjection: false },
    });
  });
});
