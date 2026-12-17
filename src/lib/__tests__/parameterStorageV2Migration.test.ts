/**
 * #173: the storage boundary itself. Every test here drives the real accessors
 * (`ModelParametersService`) over an in-memory fixture that stands in for the Tauri store -
 * nothing else is mocked, because the point is what the accessors hand back and what they
 * put into storage, not the plumbing between.
 *
 * The rules under test, all from #140's decision:
 * - unversioned means legacy; a legacy bag migrates once, on first read, and the versioned
 *   shape is written back only on success;
 * - re-reading a versioned bag is a no-op, and a bag written by new code is never re-migrated;
 * - an explicit off (`enableX: false`, value still present) becomes `{mode: 'omit'}` - the
 *   #140 trap: "0.7 with the switch on, then 0.7 with it off" sends nothing;
 * - a record from a version this code does not know is neither read as a bag nor overwritten;
 * - the raw reader keeps handing a legacy bag back as stored, and decodes a versioned one
 *   to the flat shape instead of leaking its envelope (#173).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MODEL_PARAMETERS,
  MODEL_PARAMETER_FLAGS,
} from '@/types/model-params';
import type { ModelParameterFlagRow } from '@/types/model-params';

const store = new Map<string, unknown>();
const writes: string[] = [];
let failWrites = false;

const modelKey = (provider: string, model: string) =>
  `${provider.toLowerCase()}_${model.toLowerCase()}_params`;
const sessionKey = (conversationId: string) =>
  `session_${conversationId}_params`;

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getModelParameters: (provider: string, model: string) =>
        Promise.resolve(store.get(modelKey(provider, model)) ?? null),
      setModelParameters: (
        provider: string,
        model: string,
        parameters: unknown,
      ) => {
        if (failWrites) return Promise.reject(new Error('storage offline'));
        writes.push(modelKey(provider, model));
        store.set(modelKey(provider, model), parameters);
        return Promise.resolve();
      },
      removeModelParameters: (provider: string, model: string) => {
        store.delete(modelKey(provider, model));
        return Promise.resolve();
      },
      getAllModelParameters: () => Promise.resolve([...store.keys()]),
      getSessionParameters: (conversationId: string) =>
        Promise.resolve(store.get(sessionKey(conversationId)) ?? null),
      setSessionParameters: (conversationId: string, parameters: unknown) => {
        if (failWrites) return Promise.reject(new Error('storage offline'));
        writes.push(sessionKey(conversationId));
        store.set(sessionKey(conversationId), parameters);
        return Promise.resolve();
      },
      removeSessionParameters: (conversationId: string) => {
        store.delete(sessionKey(conversationId));
        return Promise.resolve();
      },
      getAllSessionParameters: () => Promise.resolve([]),
    },
  },
}));

async function service() {
  const { ModelParametersService } = await import('@/lib/model-parameters');
  return ModelParametersService;
}

function quietConsoleError<T>(run: () => Promise<T>): Promise<T> {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  return run().finally(() => spy.mockRestore());
}

beforeEach(() => {
  store.clear();
  writes.length = 0;
  failWrites = false;
});

describe('a bag written by new code is stored in the versioned shape', () => {
  it('saves sparse set/omit entries, never the legacy flat bag', async () => {
    const Service = await service();
    await Service.setModelParameters('openai', 'gpt-5.8', {
      ...DEFAULT_MODEL_PARAMETERS,
      enableTemperature: true,
      temperature: 0.3,
    });
    const record = store.get(modelKey('openai', 'gpt-5.8')) as {
      schemaVersion: number;
      parameters: Record<string, unknown>;
      remembered?: Record<string, unknown>;
    };
    expect(record.schemaVersion).toBe(2);
    expect(record.parameters.temperature).toEqual({ mode: 'set', value: 0.3 });
    // The defaults the dialog carries are explicit off switches: they become omits, and
    // their values are remembered, never overrides.
    expect(record.parameters.topP).toEqual({ mode: 'omit' });
    expect(record.remembered?.topP).toBe(DEFAULT_MODEL_PARAMETERS.topP);
  });

  it('never launders an untrustworthy value back into the store', async () => {
    const Service = await service();
    await Service.setModelParameters('openai', 'gpt-launder', {
      ...DEFAULT_MODEL_PARAMETERS,
      enableTemperature: true,
      temperature: '0.9' as unknown as number,
      stopSequences: '###' as unknown as string[],
    });
    const record = store.get(modelKey('openai', 'gpt-launder')) as {
      parameters: Record<string, unknown>;
      remembered?: Record<string, unknown>;
    };
    // A corrupt value cannot become a set without a value.
    expect(record.parameters.temperature).toBeUndefined();
    expect(record.parameters.stopSequences).toEqual({ mode: 'omit' });
    expect(record.remembered?.stopSequences).toBeUndefined();
  });
});

describe('a legacy bag migrates once, on first read', () => {
  it('never turns an unknown version marker into a legacy bag', async () => {
    const Service = await service();
    const key = sessionKey('future');
    const original = { schemaVersion: '3', temperature: 0.4 };
    store.set(key, original);
    expect(await Service.getSessionParameters('future')).toBeNull();
    expect(store.get(key)).toEqual(original);
    expect(writes).toEqual([]);
  });

  it('does not let a remembered value without a corresponding override change a send', async () => {
    const Service = await service();
    store.set(sessionKey('inherit'), {
      schemaVersion: 2,
      parameters: {},
      remembered: { temperature: 0.4 },
    });
    const session = await Service.getSessionParameters('inherit');
    const { mergeSessionParameterOptions } = await import(
      '@/lib/chat/sendParameterMerge'
    );
    expect(
      mergeSessionParameterOptions(
        {
          ...DEFAULT_MODEL_PARAMETERS,
          enableTemperature: true,
          temperature: 0.9,
        },
        session,
      ).temperature,
    ).toBe(0.9);
  });
  it('writes the versioned shape back and reads the same bag twice', async () => {
    store.set(modelKey('openai', 'gpt-legacy'), { temperature: 0.3 });
    const Service = await service();
    const first = await Service.getModelParameters('openai', 'gpt-legacy');
    const second = await Service.getModelParameters('openai', 'gpt-legacy');
    expect(first).toEqual(second);
    expect(first.enableTemperature).toBe(true);
    expect(first.temperature).toBe(0.3);
    expect(
      writes.filter((key) => key === modelKey('openai', 'gpt-legacy')),
    ).toHaveLength(1);
    const record = store.get(modelKey('openai', 'gpt-legacy')) as {
      schemaVersion: number;
      parameters: Record<string, unknown>;
    };
    expect(record.schemaVersion).toBe(2);
    expect(record.parameters.temperature).toEqual({
      mode: 'set',
      value: 0.3,
    });
  });

  it('overlapping first reads agree and migrate exactly once', async () => {
    store.set(modelKey('openai', 'gpt-race'), { temperature: 0.3 });
    const Service = await service();
    const [a, b] = await Promise.all([
      Service.getModelParameters('openai', 'gpt-race'),
      Service.getModelParameters('openai', 'gpt-race'),
    ]);
    expect(a).toEqual(b);
    expect(
      writes.filter((key) => key === modelKey('openai', 'gpt-race')),
    ).toHaveLength(1);
    expect(
      (store.get(modelKey('openai', 'gpt-race')) as { schemaVersion: number })
        .schemaVersion,
    ).toBe(2);
  });

  it('keeps serving the migrated bag when the write-back fails, and retries later', async () => {
    store.set(modelKey('openai', 'gpt-fail'), { temperature: 0.3 });
    failWrites = true;
    const Service = await service();
    const params = await quietConsoleError(() =>
      Service.getModelParameters('openai', 'gpt-fail'),
    );
    // A failed migration is not replaced with defaults: the read still answers with the
    // bag it migrated in memory, and the record stays legacy.
    expect(params.enableTemperature).toBe(true);
    expect(params.temperature).toBe(0.3);
    expect(store.get(modelKey('openai', 'gpt-fail'))).toEqual({
      temperature: 0.3,
    });
    failWrites = false;
    await Service.getModelParameters('openai', 'gpt-fail');
    expect(
      (store.get(modelKey('openai', 'gpt-fail')) as { schemaVersion: number })
        .schemaVersion,
    ).toBe(2);
  });
});

describe('a versioned bag passes through untouched', () => {
  it('is read the same way twice and never written again', async () => {
    const record = {
      schemaVersion: 2,
      parameters: { temperature: { mode: 'set', value: 0.3 } },
    };
    store.set(modelKey('openai', 'gpt-5.8'), record);
    const Service = await service();
    const first = await Service.getModelParametersOrNull('openai', 'gpt-5.8');
    const second = await Service.getModelParametersOrNull('openai', 'gpt-5.8');
    expect(first).toEqual({ enableTemperature: true, temperature: 0.3 });
    expect(second).toEqual(first);
    expect(writes).toEqual([]);
    expect(store.get(modelKey('openai', 'gpt-5.8'))).toEqual(record);
  });

  it('sanitizes a malformed versioned record instead of trusting it', async () => {
    store.set(modelKey('openai', 'gpt-bad'), {
      schemaVersion: 2,
      parameters: {
        temperature: { mode: 'set', value: '0.9' }, // untrustworthy value
        topP: { mode: 'nonsense' }, // unknown mode
        minP: { mode: 'set', value: 0.2 }, // trustworthy
      },
      remembered: 'nope',
    });
    const Service = await service();
    const params = await Service.getModelParametersOrNull('openai', 'gpt-bad');
    expect(params).toEqual({
      enableMinP: true,
      minP: 0.2,
    });
    expect('temperature' in (params ?? {})).toBe(false);
    expect('topP' in (params ?? {})).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe('a record from a version this code does not know', () => {
  const future = {
    schemaVersion: 3,
    parameters: { temperature: { mode: 'set', value: 0.1 } },
  };

  it('is not read as a bag and never replaced by defaults', async () => {
    store.set(modelKey('openai', 'gpt-future'), future);
    const Service = await service();
    expect(
      await Service.getModelParametersOrNull('openai', 'gpt-future'),
    ).toBeNull();
    expect(writes).toEqual([]);
  });

  it('is not overwritten by a save', async () => {
    store.set(modelKey('openai', 'gpt-future'), future);
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setModelParameters('openai', 'gpt-future', {
          ...DEFAULT_MODEL_PARAMETERS,
          enableTemperature: true,
          temperature: 0.9,
        }),
      ),
    ).rejects.toThrow();
    expect(store.get(modelKey('openai', 'gpt-future'))).toEqual(future);
  });

  it('is not handed to a bag consumer by the raw reader as an envelope', async () => {
    // #173: the raw reader never leaks an envelope as a flat bag. A version this code
    // cannot interpret is null here, exactly as the typed reader says null.
    store.set(modelKey('openai', 'gpt-future'), future);
    const Service = await service();
    expect(
      await Service.getRawModelParameters('openai', 'gpt-future'),
    ).toBeNull();
  });
});

describe('the twelve pairs cross the boundary the same way in both scopes', () => {
  const pairValue: Record<string, unknown> = {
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

  it('covers exactly the twelve decided pairs', () => {
    expect(MODEL_PARAMETER_FLAGS).toHaveLength(12);
  });

  it.each(MODEL_PARAMETER_FLAGS.map((row) => [row.flag, row] as const))(
    'an explicit off for %s omits the pair in both scopes',
    async (_flag, row: ModelParameterFlagRow) => {
      const Service = await service();
      const bag = { [row.flag]: false, [row.value]: pairValue[row.value] };
      store.set(modelKey('openai', 'gpt-pairs'), bag);
      store.set(sessionKey('conv-pairs'), bag);
      const model = await Service.getModelParametersOrNull(
        'openai',
        'gpt-pairs',
      );
      const session = await Service.getSessionParameters('conv-pairs');
      for (const params of [model, session]) {
        expect(params?.[row.flag]).toBe(false);
        const wire = Service.convertToChatOptions(params!, 'model');
        expect(wire).not.toHaveProperty(row.option);
      }
      const record = store.get(modelKey('openai', 'gpt-pairs')) as {
        parameters: Record<string, unknown>;
        remembered?: Record<string, unknown>;
      };
      expect(record.parameters[row.value]).toEqual({ mode: 'omit' });
      expect(record.remembered?.[row.value]).toEqual(pairValue[row.value]);
    },
  );

  it('inherits a pair nobody mentioned, in both scopes', async () => {
    const Service = await service();
    // A stored-but-empty bag is still a stored bag: it reads as the empty patch it is,
    // and neither scope gains a switch or a value from the migration.
    store.set(modelKey('openai', 'gpt-quiet'), {});
    store.set(sessionKey('conv-quiet'), {});
    const model = await Service.getModelParametersOrNull('openai', 'gpt-quiet');
    const session = await Service.getSessionParameters('conv-quiet');
    expect(model).toEqual({});
    expect(session).toEqual({});
    const record = store.get(modelKey('openai', 'gpt-quiet')) as {
      parameters: Record<string, unknown>;
    };
    expect(record.parameters).toEqual({});
  });

  it('makes a non-default legacy session override explicit in the v2 map', async () => {
    const Service = await service();
    store.set(sessionKey('conv-legacy'), { topP: 0.7 });
    const session = await Service.getSessionParameters('conv-legacy');
    expect(session).toEqual({ topP: 0.7, enableTopP: true });
    const record = store.get(sessionKey('conv-legacy')) as {
      parameters: Record<string, unknown>;
      remembered?: Record<string, unknown>;
    };
    expect(record.parameters.topP).toEqual({ mode: 'set', value: 0.7 });
    expect(record.remembered?.topP).toBeUndefined();
    // The send path still reads it as the conversation's choice: a session value that
    // differs from the default is an override (the scope rule, unchanged by the codec).
    const { mergeSessionParameterOptions } = await import(
      '@/lib/chat/sendParameterMerge'
    );
    const merged = mergeSessionParameterOptions(
      { ...DEFAULT_MODEL_PARAMETERS, enableTopP: true, topP: 1.0 },
      session,
    );
    expect(merged.topP).toBe(0.7);
  });
});

describe('the #140 reproduction settles at the boundary', () => {
  it('sends nothing when the conversation switches off what the model set', async () => {
    const Service = await service();
    store.set(modelKey('openai', 'gpt-140'), {
      ...DEFAULT_MODEL_PARAMETERS,
      enableTemperature: true,
      temperature: 0.7,
    });
    store.set(sessionKey('conv-140'), { enableTemperature: false });
    const model = await Service.getModelParameters('openai', 'gpt-140');
    const session = await Service.getSessionParameters('conv-140');
    const { mergeSessionParameterOptions } = await import(
      '@/lib/chat/sendParameterMerge'
    );
    const merged = mergeSessionParameterOptions(model, session);
    expect(merged).not.toHaveProperty('temperature');
  });

  it('remembers the value of an off control without letting it reactivate', async () => {
    const Service = await service();
    store.set(modelKey('openai', 'gpt-off'), {
      enableTemperature: false,
      temperature: 0.7,
    });
    const params = await Service.getModelParametersOrNull('openai', 'gpt-off');
    expect(params?.enableTemperature).toBe(false);
    const wire = Service.convertToChatOptions(params!);
    expect(wire).not.toHaveProperty('temperature');
    const record = store.get(modelKey('openai', 'gpt-off')) as {
      parameters: Record<string, unknown>;
      remembered?: Record<string, unknown>;
    };
    expect(record.parameters.temperature).toEqual({ mode: 'omit' });
    expect(record.remembered?.temperature).toBe(0.7);
  });
});

describe('non-switch metadata survives the boundary', () => {
  it('preserves context limits, structured output and advanced options', async () => {
    const Service = await service();
    store.set(modelKey('openai', 'gpt-meta'), {
      temperature: 0.3,
      enableTemperature: true,
      contextWindow: 32768,
      observedContextWindow: 16384,
      responseFormat: 'json',
      responseFormatSchema: '{"type":"object"}',
      advancedOptions: { generationConfig: { candidateCount: 2 } },
    });
    const params = await Service.getModelParametersOrNull('openai', 'gpt-meta');
    expect(params).toMatchObject({
      contextWindow: 32768,
      observedContextWindow: 16384,
      responseFormat: 'json',
      responseFormatSchema: '{"type":"object"}',
      advancedOptions: { generationConfig: { candidateCount: 2 } },
    });
    const record = store.get(modelKey('openai', 'gpt-meta')) as Record<
      string,
      unknown
    >;
    expect(record.contextWindow).toBe(32768);
    expect(record.observedContextWindow).toBe(16384);
    expect(record.responseFormat).toBe('json');
    expect(record.responseFormatSchema).toBe('{"type":"object"}');
    expect(record.advancedOptions).toEqual({
      generationConfig: { candidateCount: 2 },
    });
  });
});

describe('thinking behavior is preserved across the boundary', () => {
  it('keeps a stored "do not think" translatable on the model read', async () => {
    store.set(modelKey('openai', 'gpt-5.8'), {
      ...DEFAULT_MODEL_PARAMETERS,
      enableThinking: true,
      thinking: false,
    });
    const Service = await service();
    const params = await Service.getModelParameters('openai', 'gpt-5.8');
    expect(params.enableThinkingLevel).toBe(true);
    expect(params.thinkingLevel).toBe('off');
    expect(params.thinking).toBeUndefined();
  });

  it("leaves a session's stored boolean for the per-send translation", async () => {
    store.set(sessionKey('conv-think'), {
      enableThinking: true,
      thinking: false,
    });
    const Service = await service();
    const session = await Service.getSessionParameters('conv-think');
    expect(session).toEqual({ enableThinking: true, thinking: false });
    const record = store.get(sessionKey('conv-think')) as {
      schemaVersion: number;
      parameters: Record<string, unknown>;
    };
    expect(record.schemaVersion).toBe(2);
    expect(record.parameters.thinking).toEqual({ mode: 'set', value: false });
    const { resolveConversationParameters } = await import(
      '@/lib/chat/sendParameterMerge'
    );
    const { readThinkingChoice } = await import('@/lib/chat/thinkingScope');
    const settled = await resolveConversationParameters({
      conversationId: 'conv-think',
      provider: 'openai',
      modelId: 'gpt-5.8',
      sessionParams: session,
    });
    expect(readThinkingChoice(settled)).toBe('off');
  });
});

describe('one-shot message choices never reach the store', () => {
  it('settles a run without writing a disk record', async () => {
    const { setMessageScope, clearMessageScope } = await import(
      '@/lib/chat/messageThinkingScope'
    );
    const { resolveConversationParameters } = await import(
      '@/lib/chat/sendParameterMerge'
    );
    setMessageScope('conv-os', {
      enableThinkingLevel: true,
      thinkingLevel: 'high',
    });
    try {
      const settled = await resolveConversationParameters({
        conversationId: 'conv-os',
        provider: 'openai',
        modelId: 'gpt-5.8',
        sessionParams: null,
      });
      expect(settled?.thinkingLevel).toBe('high');
      expect(store.size).toBe(0);
      expect(writes).toEqual([]);
    } finally {
      clearMessageScope('conv-os');
    }
  });
});

describe('the raw reader and the readers of nothing', () => {
  it('decodes a versioned record to the flat shape for its consumers', async () => {
    // #173: a versioned record is an envelope, not a bag - the raw reader decodes it
    // instead of leaking `schemaVersion`/`parameters` as if they were fields, and still
    // never writes.
    const record = {
      schemaVersion: 2,
      parameters: { temperature: { mode: 'set', value: 0.3 } },
    };
    store.set(modelKey('deepseek', 'deepseek-chat'), record);
    const Service = await service();
    expect(
      await Service.getRawModelParameters('deepseek', 'deepseek-chat'),
    ).toEqual({ enableTemperature: true, temperature: 0.3 });
    expect(writes).toEqual([]);
  });

  it('still says nothing was stored where there is no record', async () => {
    const Service = await service();
    expect(await Service.getSessionParameters('nobody')).toBeNull();
    expect(
      await Service.getModelParametersOrNull('openai', 'nobody'),
    ).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe('the direct dialog save goes through the same boundary', () => {
  it('the model parameter dialog no longer writes the store itself', () => {
    const source = readFileSync(
      path.resolve(
        __dirname,
        '../../components/chat/ModelParametersDialog.tsx',
      ),
      'utf8',
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    expect(source).toMatch(/ModelParametersService\s*\.\s*setModelParameters/);
    expect(source).not.toMatch(/specializedStorage\s*\.\s*models\s*\.\s*set/);
  });
});
