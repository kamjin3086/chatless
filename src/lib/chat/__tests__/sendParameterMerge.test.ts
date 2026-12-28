import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mergeSessionParameterOptions,
  resolveConversationParameters,
} from '../sendParameterMerge';
import { clearMessageScope, setMessageScope } from '../messageThinkingScope';
import { readThinkingChoice } from '../thinkingScope';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_FLAGS,
} from '@/types/model-params';
import type { ModelParameters } from '@/types/model-params';

const storageMock = vi.hoisted(() => ({
  defaultThinkingLevel: null as string | null,
}));
vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getDefaultThinkingLevel: async () => storageMock.defaultThinkingLevel,
    },
  },
}));

/** A complete model bag with one scope's opinion layered on the defaults. */
const full = (patch: Partial<ModelParameters>): ModelParameters => ({
  ...DEFAULT_MODEL_PARAMETERS,
  ...patch,
});

const CHAT = 'conv-1';
const OPENAI = { provider: 'openai', modelId: 'gpt-5.8' };

describe("settling a run's conversation parameters", () => {
  beforeEach(() => {
    clearMessageScope(CHAT);
    storageMock.defaultThinkingLevel = null;
  });

  it('leaves a conversation alone when no message choice is pending', async () => {
    const session: Partial<ModelParameters> = {
      enableThinkingLevel: true,
      thinkingLevel: 'low',
    };
    expect(
      await resolveConversationParameters({
        conversationId: CHAT,
        ...OPENAI,
        sessionParams: session,
      }),
    ).toEqual(session);
  });

  it('applies a pending message choice to the run it was made for', async () => {
    setMessageScope(CHAT, { enableThinkingLevel: true, thinkingLevel: 'high' });
    const first = await resolveConversationParameters({
      conversationId: CHAT,
      ...OPENAI,
      sessionParams: { enableThinkingLevel: true, thinkingLevel: 'low' },
    });
    expect(readThinkingChoice(first)).toBe('high');
    const second = await resolveConversationParameters({
      conversationId: CHAT,
      ...OPENAI,
      sessionParams: { enableThinkingLevel: true, thinkingLevel: 'low' },
    });
    expect(readThinkingChoice(second)).toBe('low');
  });

  it("translates a conversation's stored boolean the same way a model's is translated", async () => {
    const settled = await resolveConversationParameters({
      conversationId: CHAT,
      ...OPENAI,
      sessionParams: { enableThinking: true, thinking: false },
    });
    expect(readThinkingChoice(settled)).toBe('off');
  });

  it('has no conversation opinion at all when there was none', async () => {
    expect(
      await resolveConversationParameters({
        conversationId: CHAT,
        ...OPENAI,
        sessionParams: null,
      }),
    ).toBe(null);
  });
});

/**
 * #174: one case per registry row, against the options a send actually carries. A
 * conversation with an opinion overrides the model's bag; a conversation with none
 * inherits; "off" sends nothing. `option` is the wire name, so the stop-list row is
 * asserted under `stop`, not `stopSequences`.
 */
interface RowCase {
  flag: keyof ModelParameters;
  value: keyof ModelParameters;
  option: string;
  /** A model bag that puts this option on the wire. */
  modelPatch: Partial<ModelParameters>;
  /** The value the merged send carries when the session stays silent. */
  modelValue: unknown;
  /** A session patch that overrides it with a value of its own. */
  sessionSet: Partial<ModelParameters>;
  /** The value the merged send carries after that override. */
  overridden: unknown;
}

const ROW_CASES: RowCase[] = [
  {
    flag: 'enableTemperature',
    value: 'temperature',
    option: 'temperature',
    modelPatch: { enableTemperature: true, temperature: 0.9 },
    modelValue: 0.9,
    sessionSet: { enableTemperature: true, temperature: 0.7 },
    overridden: 0.7,
  },
  {
    flag: 'enableMaxTokens',
    value: 'maxTokens',
    option: 'maxTokens',
    modelPatch: { enableMaxTokens: true, maxTokens: 2048 },
    modelValue: 2048,
    sessionSet: { enableMaxTokens: true, maxTokens: 1024 },
    overridden: 1024,
  },
  {
    flag: 'enableTopP',
    value: 'topP',
    option: 'topP',
    modelPatch: { enableTopP: true, topP: 0.8 },
    modelValue: 0.8,
    sessionSet: { enableTopP: true, topP: 0.3 },
    overridden: 0.3,
  },
  {
    flag: 'enableTopK',
    value: 'topK',
    option: 'topK',
    modelPatch: { enableTopK: true, topK: 50 },
    modelValue: 50,
    // Zero is a value, not an absence: a chosen switch sends it.
    sessionSet: { enableTopK: true, topK: 0 },
    overridden: 0,
  },
  {
    flag: 'enableMinP',
    value: 'minP',
    option: 'minP',
    modelPatch: { enableMinP: true, minP: 0.2 },
    modelValue: 0.2,
    sessionSet: { enableMinP: true, minP: 0 },
    overridden: 0,
  },
  {
    flag: 'enableFrequencyPenalty',
    value: 'frequencyPenalty',
    option: 'frequencyPenalty',
    modelPatch: { enableFrequencyPenalty: true, frequencyPenalty: 0.5 },
    modelValue: 0.5,
    sessionSet: { enableFrequencyPenalty: true, frequencyPenalty: -1.5 },
    overridden: -1.5,
  },
  {
    flag: 'enablePresencePenalty',
    value: 'presencePenalty',
    option: 'presencePenalty',
    modelPatch: { enablePresencePenalty: true, presencePenalty: 0.5 },
    modelValue: 0.5,
    sessionSet: { enablePresencePenalty: true, presencePenalty: 0 },
    overridden: 0,
  },
  {
    flag: 'enableStopSequences',
    value: 'stopSequences',
    option: 'stop',
    modelPatch: { enableStopSequences: true, stopSequences: ['END'] },
    modelValue: ['END'],
    sessionSet: { enableStopSequences: true, stopSequences: ['STOP'] },
    overridden: ['STOP'],
  },
  {
    flag: 'enableThinking',
    value: 'thinking',
    option: 'thinking',
    modelPatch: { enableThinking: true, thinking: true },
    modelValue: true,
    // `false` is a value, not an absence: a chosen switch sends it.
    sessionSet: { enableThinking: true, thinking: false },
    overridden: false,
  },
  {
    flag: 'enableThinkingLevel',
    value: 'thinkingLevel',
    option: 'thinkingLevel',
    modelPatch: { enableThinkingLevel: true, thinkingLevel: 'high' },
    modelValue: 'high',
    sessionSet: { enableThinkingLevel: true, thinkingLevel: 'low' },
    overridden: 'low',
  },
  {
    flag: 'enableStreaming',
    value: 'streaming',
    option: 'streaming',
    modelPatch: { enableStreaming: true, streaming: true },
    modelValue: true,
    sessionSet: { enableStreaming: true, streaming: false },
    overridden: false,
  },
  {
    flag: 'enableFormat',
    value: 'format',
    option: 'format',
    modelPatch: { enableFormat: true, format: 'json' },
    modelValue: 'json',
    sessionSet: { enableFormat: true, format: 'xml' },
    overridden: 'xml',
  },
];

describe.each(ROW_CASES)(
  'the $option row: inherit, set, omit',
  ({ flag, option, modelPatch, modelValue, sessionSet, overridden }) => {
    it('inherits the model value when the session has no opinion', () => {
      const merged = mergeSessionParameterOptions(full(modelPatch), {});
      expect(merged[option]).toEqual(modelValue);
    });

    it('lets the session override it', () => {
      const merged = mergeSessionParameterOptions(full(modelPatch), sessionSet);
      expect(merged[option]).toEqual(overridden);
    });

    it('sends nothing when the session switches it off', () => {
      const session = { [flag]: false } as Partial<ModelParameters>;
      const merged = mergeSessionParameterOptions(full(modelPatch), session);
      expect(merged).not.toHaveProperty(option);
    });
  },
);

describe('the scope rules the assembly reads out of the data', () => {
  it('reproduces #140: 0.7 with the switch on, then nothing with it off, against 0.9', () => {
    const model = full({ enableTemperature: true, temperature: 0.9 });
    const on = mergeSessionParameterOptions(model, {
      enableTemperature: true,
      temperature: 0.7,
    });
    expect(on.temperature).toBe(0.7);
    const off = mergeSessionParameterOptions(model, {
      temperature: 0.7,
      enableTemperature: false,
    });
    expect(off).not.toHaveProperty('temperature');
  });

  it('reads a session value that differs from the default as the older "send this"', () => {
    const merged = mergeSessionParameterOptions(full({}), { temperature: 0.3 });
    expect(merged.temperature).toBe(0.3);
  });

  it('does not read a session value equal to the default as an opinion', () => {
    const merged = mergeSessionParameterOptions(full({}), { temperature: 0.7 });
    expect(merged).not.toHaveProperty('temperature');
  });

  it('inherits when the session enabled the switch but stored no value', () => {
    const merged = mergeSessionParameterOptions(
      full({ enableTemperature: true, temperature: 0.9 }),
      { enableTemperature: true },
    );
    expect(merged.temperature).toBe(0.9);
  });

  it('sends nothing for the `none` format and the `auto` level', () => {
    expect(
      mergeSessionParameterOptions(full({}), {
        enableFormat: true,
        format: 'none',
      }),
    ).not.toHaveProperty('format');
    expect(
      mergeSessionParameterOptions(full({}), {
        enableThinkingLevel: true,
        thinkingLevel: 'auto',
      }),
    ).not.toHaveProperty('thinkingLevel');
  });

  it('sends nothing for an empty stop list', () => {
    expect(
      mergeSessionParameterOptions(full({}), {
        enableStopSequences: true,
        stopSequences: [],
      }),
    ).not.toHaveProperty('stop');
  });

  it('does not read a bare thinking level as an opinion: only its switch is a choice', () => {
    const merged = mergeSessionParameterOptions(
      full({ enableThinkingLevel: true, thinkingLevel: 'high' }),
      { thinkingLevel: 'low' },
    );
    expect(merged.thinkingLevel).toBe('high');
  });
});

describe('registry and scope precedence', () => {
  it('keeps automatic output and missing format absent, not explicit refusals', () => {
    for (const row of MODEL_PARAMETER_FLAGS) {
      expect(DEFAULT_MODEL_PARAMETERS[row.flag], row.flag).toBe(
        row.defaultEnabled,
      );
      expect(DEFAULT_MODEL_PARAMETERS[row.value], row.value).toEqual(
        row.defaultValue,
      );
    }
    expect(DEFAULT_MODEL_PARAMETERS).not.toHaveProperty('enableMaxTokens');
    expect(DEFAULT_MODEL_PARAMETERS).not.toHaveProperty('enableFormat');
    expect(DEFAULT_MODEL_PARAMETERS).not.toHaveProperty('format');
  });

  it('preserves session JSON over a model choice, then gives an explicit session choice priority', () => {
    const model = full({ enableTemperature: true, temperature: 0.9 });
    const session = { advancedOptions: { temperature: 0.2 } };
    expect(mergeSessionParameterOptions(model, session).temperature).toBe(0.2);
    expect(
      mergeSessionParameterOptions(model, {
        ...session,
        temperature: 0,
        enableTemperature: true,
      }).temperature,
    ).toBe(0);
    expect(
      mergeSessionParameterOptions(model, {
        ...session,
        enableTemperature: false,
      }),
    ).not.toHaveProperty('temperature');
  });
});

describe('advanced options around a refusal', () => {
  it('removes the option from the session advanced JSON too, and keeps unrelated options', () => {
    const merged = mergeSessionParameterOptions(full({}), {
      enableStopSequences: false,
      advancedOptions: { stop: ['X'], reasoning_effort: 'high' },
    });
    expect(merged).not.toHaveProperty('stop');
    expect(merged.reasoning_effort).toBe('high');
  });

  it('lets a model advanced JSON travel as written beside a disabled switch', () => {
    const merged = mergeSessionParameterOptions(
      full({
        enableTemperature: false,
        advancedOptions: { temperature: 0.5, reasoning_effort: 'high' },
      }),
      null,
    );
    expect(merged.temperature).toBe(0.5);
    expect(merged.reasoning_effort).toBe('high');
  });
});

describe('a regeneration does not spend the pending one-shot', () => {
  it('leaves it for the message it was chosen for', async () => {
    setMessageScope(CHAT, { enableThinkingLevel: true, thinkingLevel: 'high' });
    const regenerated = await resolveConversationParameters({
      conversationId: CHAT,
      ...OPENAI,
      sessionParams: { enableThinkingLevel: true, thinkingLevel: 'low' },
      applyMessageScope: false,
    });
    expect(readThinkingChoice(regenerated)).toBe('low');
    const sent = await resolveConversationParameters({
      conversationId: CHAT,
      ...OPENAI,
      sessionParams: { enableThinkingLevel: true, thinkingLevel: 'low' },
    });
    expect(readThinkingChoice(sent)).toBe('high');
  });
});

describe('the global default thinking level', () => {
  beforeEach(() => {
    storageMock.defaultThinkingLevel = null;
  });

  it('opens a run with no saved choice on the default', async () => {
    storageMock.defaultThinkingLevel = 'medium';
    expect(
      await resolveConversationParameters({
        conversationId: CHAT,
        ...OPENAI,
      }),
    ).toEqual({ enableThinkingLevel: true, thinkingLevel: 'medium' });
  });

  it('lets the conversation keep its own level over the default', async () => {
    storageMock.defaultThinkingLevel = 'medium';
    const session: Partial<ModelParameters> = {
      enableThinkingLevel: true,
      thinkingLevel: 'low',
    };
    expect(
      await resolveConversationParameters({
        conversationId: CHAT,
        ...OPENAI,
        sessionParams: session,
      }),
    ).toEqual(session);
  });

  it('sends nothing extra while no default is set', async () => {
    expect(
      await resolveConversationParameters({
        conversationId: CHAT,
        ...OPENAI,
      }),
    ).toBeNull();
  });
});
