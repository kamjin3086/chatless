/**
 * #173: the pure half of the storage boundary. A stored parameter bag has one new shape
 * (`StoredParameterBag`, schemaVersion 2) and one decoder; everything here is a
 * fixture-in/fixture-out rule with no storage, no service and no UI, because these rules
 * are what the migration, the writer and every reader have to agree on byte for byte.
 *
 * The representation is the one #140 settled: a missing key means inherit,
 * `{mode: 'set', value}` means override (including `false`, `0` and a value that equals
 * the default), `{mode: 'omit'}` means block the inherited emission. Values of controls
 * that are off or were never chosen live in `remembered` and are never an override.
 */
import { describe, expect, it } from 'vitest';
import {
  PARAMETER_BAG_SCHEMA_VERSION,
  decodeParameterBag,
  encodeParameterBag,
  isUnknownVersionParameterBag,
  isVersionedParameterBag,
  normalizeLegacyModelFlags,
  sanitizeParameterPatch,
  validateStoredParameterBag,
} from '@/lib/parameterBagCodec';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_FLAGS,
} from '@/types/model-params';
import type { ModelParameters } from '@/types/model-params';

/** One trustworthy value per pair, distinct from every default. */
const PAIR_VALUE: Record<string, unknown> = {
  temperature: 0.3,
  maxTokens: 1024,
  topP: 0.7,
  topK: 8,
  minP: 0.1,
  frequencyPenalty: 0.5,
  presencePenalty: 0.5,
  stopSequences: ['END'],
  thinking: false,
  thinkingLevel: 'medium',
  streaming: false,
  format: 'json',
};

describe('the codec covers all twelve pairs', () => {
  it.each(MODEL_PARAMETER_FLAGS.map((row) => [row.value, row]))(
    'an explicit on for %s becomes a set entry carrying the value',
    (_value, row) => {
      const record = encodeParameterBag({
        [row.flag]: true,
        [row.value]: PAIR_VALUE[row.value],
      } as never);
      expect(record?.parameters[row.value]).toEqual({
        mode: 'set',
        value: PAIR_VALUE[row.value],
      });
    },
  );

  it('round-trips an explicit on as the flag plus its value', () => {
    for (const row of MODEL_PARAMETER_FLAGS) {
      const record = encodeParameterBag({
        [row.flag]: true,
        [row.value]: PAIR_VALUE[row.value],
      } as never);
      expect(decodeParameterBag(record!)).toEqual({
        [row.flag]: true,
        [row.value]: PAIR_VALUE[row.value],
      });
    }
  });

  it('round-trips an explicit off as an omit, with the value remembered, never set', () => {
    for (const row of MODEL_PARAMETER_FLAGS) {
      const record = encodeParameterBag({
        [row.flag]: false,
        [row.value]: PAIR_VALUE[row.value],
      } as never);
      expect(record?.parameters[row.value]).toEqual({ mode: 'omit' });
      expect(record?.remembered?.[row.value]).toEqual(PAIR_VALUE[row.value]);
      // The remembered value comes back next to the off flag, where no consumer reads it
      // as a choice: an explicit off blocks the wire, in both scopes.
      expect(decodeParameterBag(record!)).toEqual({
        [row.flag]: false,
        [row.value]: PAIR_VALUE[row.value],
      });
    }
  });

  it('round-trips a value with no switch as remembered only - no invented choice', () => {
    for (const row of MODEL_PARAMETER_FLAGS) {
      const record = encodeParameterBag({
        [row.value]: PAIR_VALUE[row.value],
      } as never);
      expect(record?.parameters[row.value]).toBeUndefined();
      expect(record?.remembered?.[row.value]).toEqual(PAIR_VALUE[row.value]);
      expect(decodeParameterBag(record!)).toEqual({
        [row.value]: PAIR_VALUE[row.value],
      });
    }
  });

  it('keeps an explicit default as a set entry instead of downgrading it to inherit', () => {
    const record = encodeParameterBag({
      enableTemperature: true,
      temperature: DEFAULT_MODEL_PARAMETERS.temperature,
    });
    expect(record?.parameters.temperature).toEqual({
      mode: 'set',
      value: DEFAULT_MODEL_PARAMETERS.temperature,
    });
    expect(decodeParameterBag(record!).temperature).toBe(
      DEFAULT_MODEL_PARAMETERS.temperature,
    );
  });

  it('does not create a fourth state for a missing value', () => {
    const record = encodeParameterBag({ enableTemperature: true });
    expect(record?.parameters.temperature).toBeUndefined();
    expect(decodeParameterBag(record!)).toEqual({});
  });

  it('never infers a switch for the thinking pair - its translation is per read/send', () => {
    // `migrateLegacyThinkingBoolean` is provider-dependent, so the codec must hand the
    // boolean pair back exactly as stored instead of baking an answer in.
    const record = encodeParameterBag({
      thinking: false,
      thinkingLevel: 'medium',
    });
    expect(record?.parameters.thinking).toBeUndefined();
    expect(record?.parameters.thinkingLevel).toBeUndefined();
    expect(record?.remembered).toEqual({
      thinking: false,
      thinkingLevel: 'medium',
    });
    expect(decodeParameterBag(record!)).toEqual({
      thinking: false,
      thinkingLevel: 'medium',
    });
  });
});

describe('a complete bag round-trips untouched', () => {
  it('returns the defaults the dialog writes exactly as written', () => {
    const record = encodeParameterBag(
      sanitizeParameterPatch(DEFAULT_MODEL_PARAMETERS) as never,
    );
    expect(record).not.toBeNull();
    expect(decodeParameterBag(record!)).toEqual(DEFAULT_MODEL_PARAMETERS);
  });

  it('preserves non-switch metadata as written', () => {
    const record = encodeParameterBag({
      contextWindow: 32768,
      observedContextWindow: 16384,
      responseFormat: 'json',
      responseFormatSchema: '{"type":"object"}',
      advancedOptions: { generationConfig: { candidateCount: 2 } },
    });
    expect(record?.contextWindow).toBe(32768);
    expect(record?.observedContextWindow).toBe(16384);
    expect(record?.responseFormat).toBe('json');
    expect(record?.responseFormatSchema).toBe('{"type":"object"}');
    expect(record?.advancedOptions).toEqual({
      generationConfig: { candidateCount: 2 },
    });
    const flat = decodeParameterBag(record!);
    expect(flat.contextWindow).toBe(32768);
    expect(flat.observedContextWindow).toBe(16384);
    expect(flat.responseFormat).toBe('json');
    expect(flat.responseFormatSchema).toBe('{"type":"object"}');
    expect(flat.advancedOptions).toEqual({
      generationConfig: { candidateCount: 2 },
    });
  });

  it('refuses to encode anything that is not a bag', () => {
    expect(encodeParameterBag(null)).toBeNull();
    expect(encodeParameterBag('nope')).toBeNull();
    expect(encodeParameterBag([1, 2])).toBeNull();
  });
});

describe('version recognition', () => {
  it('protects unknown or malformed version markers from legacy migration', () => {
    expect(isVersionedParameterBag({ schemaVersion: 2 })).toBe(true);
    expect(isVersionedParameterBag({ schemaVersion: 3 })).toBe(true);
    expect(isVersionedParameterBag({ schemaVersion: '2' })).toBe(false);
    expect(isVersionedParameterBag({ temperature: 0.3 })).toBe(false);
    expect(isVersionedParameterBag(null)).toBe(false);
    expect(isUnknownVersionParameterBag({ schemaVersion: 2 })).toBe(false);
    expect(isUnknownVersionParameterBag({ schemaVersion: 3 })).toBe(true);
    expect(isUnknownVersionParameterBag({ schemaVersion: '2' })).toBe(true);
    expect(isUnknownVersionParameterBag({ temperature: 0.3 })).toBe(false);
  });

  it('stays at the one version this code writes', () => {
    expect(PARAMETER_BAG_SCHEMA_VERSION).toBe(2);
  });
});

describe('validating a stored record', () => {
  it('drops entries it cannot trust without inventing replacements', () => {
    const bag = validateStoredParameterBag({
      schemaVersion: 2,
      parameters: {
        temperature: { mode: 'set', value: '0.9' }, // untrustworthy value
        topP: { mode: 'nonsense' }, // unknown mode
        notAParameter: { mode: 'omit' }, // unknown field
        minP: { mode: 'set', value: 0.2 }, // trustworthy
      },
      remembered: 'nope',
    });
    expect(bag).toEqual({
      schemaVersion: 2,
      parameters: {
        minP: { mode: 'set', value: 0.2 },
      },
    });
  });

  it('rejects anything that is not a version-2 record', () => {
    expect(validateStoredParameterBag(null)).toBeNull();
    expect(validateStoredParameterBag('nope')).toBeNull();
    expect(validateStoredParameterBag({ temperature: 0.3 })).toBeNull();
    expect(validateStoredParameterBag({ schemaVersion: 3 })).toBeNull();
  });
});

describe('the sanitizer and the legacy-flag rule moved here intact', () => {
  it('sanitizes without completing', () => {
    expect(
      sanitizeParameterPatch({
        thinkingLevel: 'medium',
        enableThinkingLevel: true,
        temperature: 'x',
        stopSequences: null,
        advancedOptions: 'nope',
      }),
    ).toEqual({ thinkingLevel: 'medium', enableThinkingLevel: true });
  });

  it('infers a switch only for a value that differs from the default', () => {
    const next = normalizeLegacyModelFlags({
      temperature: 0.3,
      topP: DEFAULT_MODEL_PARAMETERS.topP,
      stopSequences: ['END'],
    } as ModelParameters);
    expect(next.enableTemperature).toBe(true);
    expect(next.enableTopP).toBeUndefined();
    expect(next.enableStopSequences).toBe(true);
  });
});
