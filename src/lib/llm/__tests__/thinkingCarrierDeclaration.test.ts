/**
 * #128: a model can declare which thinking field it reads.
 *
 * The declaration is a per-model advanced option (`advancedOptions.thinkingCarrier`),
 * validated against a whitelist of the three fields the mapping table already speaks.
 * It stands in for the generic guess on endpoints nothing is known about - never for a
 * mapped row, never for a named dialect the table declined - and it is provenance the
 * user wrote, not a fact the endpoint confirmed. Unsupported levels send nothing; an
 * invalid declaration can never emit a key nobody whitelisted.
 */
import { describe, expect, it } from 'vitest';
import { translate } from '@/i18n';
import type { TranslationKey } from '@/i18n/types';
import { ModelParametersService } from '@/lib/model-parameters';
import { ParameterPolicyEngine } from '../ParameterPolicy';
import {
  THINKING_CARRIER_FIELDS,
  declaredThinkingLevels,
  declaredThinkingWire,
  parseThinkingCarrier,
  activeThinkingCarrier,
  supportedThinkingLevels,
  thinkingWireFor,
} from '../thinkingLevels';

const UNKNOWN_PROVIDER = 'My Gateway';
const UNKNOWN_MODEL = 'qwen-72b';

describe('the declaration whitelist', () => {
  it('accepts exactly the three fields the mapping table speaks', () => {
    expect(THINKING_CARRIER_FIELDS).toEqual([
      'enable_thinking',
      'reasoning_effort',
      'thinking_budget',
    ]);
    for (const field of THINKING_CARRIER_FIELDS) {
      expect(parseThinkingCarrier({ field })).toEqual({ field });
    }
  });

  it('rejects anything that is not one of the three instead of emitting it', () => {
    for (const field of [
      'enableThinking',
      'reasoning',
      'max_tokens',
      'temperature',
      '__proto__',
      'constructor',
      '',
    ]) {
      expect(parseThinkingCarrier({ field })).toBeNull();
    }
  });

  it('rejects bags that are not declarations at all', () => {
    expect(parseThinkingCarrier(undefined)).toBeNull();
    expect(parseThinkingCarrier(null)).toBeNull();
    expect(parseThinkingCarrier('enable_thinking')).toBeNull();
    expect(parseThinkingCarrier([{ field: 'enable_thinking' }])).toBeNull();
    expect(parseThinkingCarrier({})).toBeNull();
    expect(parseThinkingCarrier({ field: 42 })).toBeNull();
  });

  it('keeps only safe non-negative integer budgets, zero included', () => {
    const parsed = parseThinkingCarrier({
      field: 'thinking_budget',
      budgets: {
        off: 0,
        low: 1024,
        high: 8192,
        minimal: -1,
        medium: 1.5,
        xhigh: '900',
        max: null,
      },
    });
    expect(parsed?.budgets).toEqual({ off: 0, low: 1024, high: 8192 });
  });

  it('drops a budgets map that is not a map', () => {
    expect(
      parseThinkingCarrier({ field: 'thinking_budget', budgets: 'lots' })
        ?.budgets,
    ).toBeUndefined();
    expect(
      parseThinkingCarrier({ field: 'thinking_budget', budgets: [1, 2] })
        ?.budgets,
    ).toBeUndefined();
  });

  it('ignores budgets on a carrier that is not a budget', () => {
    const parsed = parseThinkingCarrier({
      field: 'enable_thinking',
      budgets: { low: 1024 },
    });
    expect(parsed?.budgets).toBeUndefined();
  });
});

describe('the tiers a declaration offers', () => {
  it('a boolean carrier offers exactly the two states it has', () => {
    expect(declaredThinkingLevels({ field: 'enable_thinking' })).toEqual([
      'off',
      'medium',
    ]);
  });

  it('an effort carrier offers the generic rungs, off and the deep rungs absent', () => {
    expect(declaredThinkingLevels({ field: 'reasoning_effort' })).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
    ]);
  });

  it('a budget carrier offers only the levels it was given numbers for, in table order', () => {
    const declaration = parseThinkingCarrier({
      field: 'thinking_budget',
      budgets: { high: 8192, off: 0, low: 1024 },
    })!;
    expect(declaredThinkingLevels(declaration)).toEqual(['off', 'low', 'high']);
  });

  it('a budget carrier with no usable numbers offers nothing', () => {
    expect(declaredThinkingLevels({ field: 'thinking_budget' })).toEqual([]);
    const broken = parseThinkingCarrier({
      field: 'thinking_budget',
      budgets: { low: -5 },
    })!;
    expect(declaredThinkingLevels(broken)).toEqual([]);
  });

  it('never offers auto, whatever the budgets say', () => {
    const declaration = parseThinkingCarrier({
      field: 'thinking_budget',
      budgets: { auto: 100, low: 1024 },
    })!;
    expect(declaredThinkingLevels(declaration)).toEqual(['low']);
  });
});

describe('the wire a declaration produces', () => {
  it('sends the two states a boolean has, and nothing else', () => {
    const declaration = { field: 'enable_thinking' } as const;
    expect(declaredThinkingWire(declaration, 'off')).toEqual({
      carrier: 'enable_thinking',
      field: 'enable_thinking',
      value: false,
      verified: false,
      declared: true,
    });
    expect(declaredThinkingWire(declaration, 'medium')?.value).toBe(true);
    // A rung the boolean cannot express sends nothing; it is not reinterpreted.
    expect(declaredThinkingWire(declaration, 'high')).toBeNull();
    expect(declaredThinkingWire(declaration, 'auto')).toBeNull();
  });

  it('sends the effort rung as the field the user named', () => {
    const declaration = { field: 'reasoning_effort' } as const;
    expect(declaredThinkingWire(declaration, 'low')).toEqual({
      carrier: 'reasoning_effort',
      field: 'reasoning_effort',
      value: 'low',
      verified: false,
      declared: true,
    });
    expect(declaredThinkingWire(declaration, 'off')).toBeNull();
    expect(declaredThinkingWire(declaration, 'xhigh')).toBeNull();
  });

  it('sends the budget number the user wrote, zero included', () => {
    const declaration = parseThinkingCarrier({
      field: 'thinking_budget',
      budgets: { off: 0, medium: 4096 },
    })!;
    expect(declaredThinkingWire(declaration, 'off')?.value).toBe(0);
    expect(declaredThinkingWire(declaration, 'medium')?.value).toBe(4096);
    expect(declaredThinkingWire(declaration, 'high')).toBeNull();
  });
});

describe('a declaration replaces the generic guess, and nothing else', () => {
  it('only relabels controls when the declaration actually applies', () => {
    const raw = { field: 'enable_thinking' };
    expect(activeThinkingCarrier('OpenAI', 'gpt-5', raw)).toBeNull();
    expect(
      activeThinkingCarrier('Anthropic', 'claude-unknown', raw),
    ).toBeNull();
    expect(activeThinkingCarrier(UNKNOWN_PROVIDER, UNKNOWN_MODEL, raw)).toEqual(
      raw,
    );
  });

  it('offers the declared tiers instead of the generic ones', () => {
    const declaration = parseThinkingCarrier({ field: 'enable_thinking' })!;
    expect(
      supportedThinkingLevels(UNKNOWN_PROVIDER, UNKNOWN_MODEL, declaration),
    ).toEqual(['off', 'medium']);
    // Without a declaration the generic tiers are what is left.
    expect(supportedThinkingLevels(UNKNOWN_PROVIDER, UNKNOWN_MODEL)).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
    ]);
  });

  it('an invalid declaration changes nothing: the guess stands', () => {
    expect(
      supportedThinkingLevels(
        UNKNOWN_PROVIDER,
        UNKNOWN_MODEL,
        parseThinkingCarrier({ field: 'bogus' }),
      ),
    ).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(
      thinkingWireFor(
        UNKNOWN_PROVIDER,
        UNKNOWN_MODEL,
        'high',
        parseThinkingCarrier({ field: 'bogus' }),
      ),
    ).toEqual({
      carrier: 'reasoning_effort',
      field: 'reasoning_effort',
      value: 'high',
      verified: false,
    });
  });

  it('a mapped model keeps its table row; the declaration is not consulted', () => {
    const declaration = parseThinkingCarrier({ field: 'enable_thinking' })!;
    expect(supportedThinkingLevels('OpenAI', 'gpt-5', declaration)).toEqual(
      supportedThinkingLevels('OpenAI', 'gpt-5'),
    );
    expect(
      thinkingWireFor('OpenAI', 'gpt-5', 'high', declaration)?.carrier,
    ).toBe('reasoning_effort');
    expect(
      thinkingWireFor('OpenAI', 'gpt-5', 'high', declaration)?.verified,
    ).toBe(true);
  });

  it('a named dialect the table declined stays declined', () => {
    const declaration = parseThinkingCarrier({ field: 'enable_thinking' })!;
    expect(
      supportedThinkingLevels('Anthropic', 'claude-unknown', declaration),
    ).toEqual([]);
    expect(
      thinkingWireFor('Anthropic', 'claude-unknown', 'medium', declaration),
    ).toBeNull();
  });

  it("the declared wire is the user's claim, never endpoint-verified", () => {
    const declaration = parseThinkingCarrier({ field: 'enable_thinking' })!;
    const wire = thinkingWireFor(
      UNKNOWN_PROVIDER,
      UNKNOWN_MODEL,
      'off',
      declaration,
    );
    expect(wire?.verified).toBe(false);
    expect(wire?.declared).toBe(true);
  });
});

describe('the declaration through the parameter policy', () => {
  const apply = (model: string, options: Record<string, any>) =>
    ParameterPolicyEngine.apply(UNKNOWN_PROVIDER, model, options);

  it('puts the declared field on the wire for an unverified model', () => {
    const out = apply('qwen-72b', {
      thinkingLevel: 'medium',
      thinkingCarrier: { field: 'enable_thinking' },
    });
    expect(out.enable_thinking).toBe(true);
    expect(out.thinkingLevel).toBeUndefined();
  });

  it('keeps the declaration in the bag so telemetry can name the carrier', () => {
    const out = apply('qwen-72b', {
      thinkingLevel: 'off',
      thinkingCarrier: { field: 'enable_thinking' },
    });
    expect(out.enable_thinking).toBe(false);
    expect(out.thinkingCarrier).toEqual({ field: 'enable_thinking' });
  });

  it('sends nothing for a level the declared carrier cannot express', () => {
    const out = apply('qwen-72b', {
      thinkingLevel: 'high',
      thinkingCarrier: { field: 'enable_thinking' },
    });
    expect(out).not.toHaveProperty('enable_thinking');
    expect(out).not.toHaveProperty('reasoning_effort');
  });

  it('an explicit native value still beats the declared level', () => {
    const out = apply('qwen-72b', {
      thinkingLevel: 'medium',
      thinkingCarrier: { field: 'enable_thinking' },
      enable_thinking: false,
    });
    expect(out.enable_thinking).toBe(false);
  });

  it('an invalid declaration falls back to the generic guess, not to arbitrary keys', () => {
    const out = apply('qwen-72b', {
      thinkingLevel: 'high',
      thinkingCarrier: { field: 'temperature', budgets: { high: 1 } },
    });
    expect(out.reasoning_effort).toBe('high');
    expect(out).not.toHaveProperty('temperature');
  });

  it('auto sends nothing and leaves the declaration alone', () => {
    const out = apply('qwen-72b', {
      thinkingLevel: 'auto',
      thinkingCarrier: { field: 'enable_thinking' },
    });
    expect(out).not.toHaveProperty('enable_thinking');
    expect(out.thinkingCarrier).toEqual({ field: 'enable_thinking' });
  });
});

describe('the declaration is a model-level statement', () => {
  it('a session bag cannot carry or override it', () => {
    const sessionOptions = ModelParametersService.convertToChatOptions(
      {
        advancedOptions: {
          thinkingCarrier: { field: 'enable_thinking' },
        },
      },
      'session',
    );
    expect(sessionOptions).not.toHaveProperty('thinkingCarrier');
    const modelOptions = ModelParametersService.convertToChatOptions({
      advancedOptions: {
        thinkingCarrier: { field: 'enable_thinking' },
      },
    });
    expect(modelOptions.thinkingCarrier).toEqual({
      field: 'enable_thinking',
    });
  });
});

describe('the declaration is labelled in both languages', () => {
  it('names the boolean carrier states and the declared hint in zh and en', () => {
    for (const key of [
      'thinkingCarrier.off',
      'thinkingCarrier.on',
      'thinkingSwitch.declaredHint',
    ] as TranslationKey[]) {
      expect(translate('zh', key)).not.toBe(key);
      expect(translate('en', key)).not.toBe(key);
    }
  });
});
