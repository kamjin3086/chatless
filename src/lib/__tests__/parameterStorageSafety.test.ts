/**
 * #173 storage-safety blockers, as tests written against the real accessors over an
 * in-memory fixture that can be told to fail reads, refuse writes, and interleave
 * operations. Every rule here is one the storage boundary must never break, whatever
 * the store hands back:
 *
 * - a primitive, an array or a legacy bag nothing survived of is never auto-written
 *   into an empty versioned bag - the migration validates before it writes, and an
 *   empty record over a non-empty legacy record would launder garbage into a
 *   well-formed empty bag;
 * - a save is refused over a malformed versioned record (no `parameters` map, or an
 *   entry that is not a `{mode, value?}` object), over a higher version, and when the
 *   current record could not be read at all;
 * - the store's explicit `false` from a save or write-back is a failed write and must
 *   propagate - while `undefined`, what an older fixture mock answers, is not;
 * - a migration write-back that fails leaves the original usable settings in the
 *   read's answer, and the record untouched;
 * - one per-key lock covers read -> migration -> writes and the explicit removes, so a
 *   stale read can neither resurrect a cleared record nor replace a changed legacy one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL_PARAMETERS } from '@/types/model-params';

const modelKey = (provider: string, model: string) =>
  `${provider.toLowerCase()}_${model.toLowerCase()}_params`;
const sessionKey = (conversationId: string) =>
  `session_${conversationId}_params`;

const store = new Map<string, unknown>();
const writes: string[] = [];

/** What the fixture's storage does, per test: fail, refuse, or answer like an old mock. */
let failReads = false;
let writeOutcome: 'ok' | 'undefined' | 'false' | 'reject' = 'ok';
let removeOutcome: 'ok' | 'false' | 'reject' = 'ok';
/** Replaces every read for one test - e.g. a record that changes under a migration. */
let readOverride: ((key: string) => Promise<unknown>) | null = null;

function readStored(key: string): Promise<unknown> {
  if (readOverride) return readOverride(key);
  if (failReads) return Promise.reject(new Error('store unreadable'));
  return Promise.resolve(store.get(key) ?? null);
}

function writeStored(key: string, parameters: unknown): Promise<unknown> {
  if (writeOutcome === 'reject') {
    return Promise.reject(new Error('storage offline'));
  }
  if (writeOutcome === 'false') return Promise.resolve(false);
  if (writeOutcome === 'undefined') return Promise.resolve(undefined);
  writes.push(key);
  store.set(key, parameters);
  return Promise.resolve(true);
}

function removeStored(key: string): Promise<unknown> {
  if (removeOutcome === 'reject') {
    return Promise.reject(new Error('storage offline'));
  }
  if (removeOutcome === 'false') return Promise.resolve(false);
  store.delete(key);
  return Promise.resolve(true);
}

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getModelParameters: (provider: string, model: string) =>
        readStored(modelKey(provider, model)),
      setModelParameters: (
        provider: string,
        model: string,
        parameters: unknown,
      ) => writeStored(modelKey(provider, model), parameters),
      removeModelParameters: (provider: string, model: string) =>
        removeStored(modelKey(provider, model)),
      getAllModelParameters: () => Promise.resolve([...store.keys()]),
      getSessionParameters: (conversationId: string) =>
        readStored(sessionKey(conversationId)),
      setSessionParameters: (conversationId: string, parameters: unknown) =>
        writeStored(sessionKey(conversationId), parameters),
      removeSessionParameters: (conversationId: string) =>
        removeStored(sessionKey(conversationId)),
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

const aSave = {
  ...DEFAULT_MODEL_PARAMETERS,
  enableTemperature: true,
  temperature: 0.3,
};

beforeEach(() => {
  store.clear();
  writes.length = 0;
  failReads = false;
  writeOutcome = 'ok';
  removeOutcome = 'ok';
  readOverride = null;
});

describe('a record that is not a bag is never migrated into an empty bag', () => {
  it('leaves a primitive record exactly where it is and says nothing was stored', async () => {
    const key = modelKey('openai', 'gpt-junk');
    store.set(key, true);
    const Service = await service();
    expect(
      await Service.getModelParametersOrNull('openai', 'gpt-junk'),
    ).toBeNull();
    // The primitive is evidence of a corrupt record, not a bag: writing an empty v2
    // record over it would fabricate a stored bag that never existed.
    expect(store.get(key)).toBe(true);
    expect(writes).toEqual([]);
  });

  it('leaves an array record exactly where it is', async () => {
    const key = modelKey('openai', 'gpt-array');
    store.set(key, [1, 2, 3]);
    const Service = await service();
    expect(
      await Service.getModelParametersOrNull('openai', 'gpt-array'),
    ).toBeNull();
    expect(store.get(key)).toEqual([1, 2, 3]);
    expect(writes).toEqual([]);
  });

  it('does the same for a session bag', async () => {
    const key = sessionKey('conv-junk');
    store.set(key, 'nope');
    const Service = await service();
    expect(await Service.getSessionParameters('conv-junk')).toBeNull();
    expect(store.get(key)).toBe('nope');
    expect(writes).toEqual([]);
  });

  it('never writes an empty bag over a legacy record nothing survived of', async () => {
    const key = modelKey('openai', 'gpt-garbage');
    store.set(key, { temperature: 'abc', stopSequences: '###' });
    const Service = await service();
    // The read still sanitizes to the empty patch it cleaned the record down to...
    expect(
      await Service.getModelParametersOrNull('openai', 'gpt-garbage'),
    ).toEqual({});
    // ...but the migration writes nothing: an empty v2 record over a non-empty legacy
    // record would launder the garbage into a well-formed empty bag.
    expect(store.get(key)).toEqual({
      temperature: 'abc',
      stopSequences: '###',
    });
    expect(writes).toEqual([]);
  });

  it('still migrates an empty legacy bag, whose empty record is what it always was', async () => {
    const key = modelKey('openai', 'gpt-quiet');
    store.set(key, {});
    const Service = await service();
    expect(
      await Service.getModelParametersOrNull('openai', 'gpt-quiet'),
    ).toEqual({});
    const record = store.get(key) as { schemaVersion: number };
    expect(record.schemaVersion).toBe(2);
  });
});

describe('a save is refused where it would destroy a record it cannot represent', () => {
  it('refuses to overwrite a versioned record with no parameters map', async () => {
    const key = modelKey('openai', 'gpt-noparams');
    const malformed = { schemaVersion: 2 };
    store.set(key, malformed);
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setModelParameters('openai', 'gpt-noparams', aSave),
      ),
    ).rejects.toThrow();
    expect(store.get(key)).toEqual(malformed);
    expect(writes).toEqual([]);
  });

  it('refuses to overwrite a versioned record with an invalid entry', async () => {
    const key = modelKey('openai', 'gpt-badentry');
    const malformed = {
      schemaVersion: 2,
      parameters: { temperature: { mode: 'bogus' } },
    };
    store.set(key, malformed);
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setModelParameters('openai', 'gpt-badentry', aSave),
      ),
    ).rejects.toThrow();
    expect(store.get(key)).toEqual(malformed);
    expect(writes).toEqual([]);
  });

  it.each([
    { temperature: { mode: 'set' } },
    { temperature: { mode: 'set', value: '0.5' } },
    { unknownKnob: { mode: 'omit' } },
  ])('refuses a lossy rewrite of %j', async (parameters) => {
    const key = modelKey('openai', 'bad');
    const record = { schemaVersion: 2, parameters };
    store.set(key, record);
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setModelParameters('openai', 'bad', aSave),
      ),
    ).rejects.toThrow();
    expect(store.get(key)).toEqual(record);
    expect(writes).toEqual([]);
  });

  it('still overwrites a well-formed versioned record', async () => {
    const key = modelKey('openai', 'gpt-valid');
    store.set(key, {
      schemaVersion: 2,
      parameters: { temperature: { mode: 'set', value: 0.3 } },
    });
    const Service = await service();
    await Service.setModelParameters('openai', 'gpt-valid', aSave);
    const record = store.get(key) as {
      schemaVersion: number;
      parameters: Record<string, unknown>;
    };
    expect(record.schemaVersion).toBe(2);
    expect(record.parameters.temperature).toEqual({ mode: 'set', value: 0.3 });
  });

  it('refuses to overwrite a record it could not read', async () => {
    const key = modelKey('openai', 'gpt-unreadable');
    store.set(key, { temperature: 0.3 });
    failReads = true;
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setModelParameters('openai', 'gpt-unreadable', aSave),
      ),
    ).rejects.toThrow();
    expect(writes).toEqual([]);
    expect(store.get(key)).toEqual({ temperature: 0.3 });
  });

  it('answers null when a migration read failed, instead of a defaulted bag', async () => {
    failReads = true;
    const Service = await service();
    expect(
      await quietConsoleError(() =>
        Service.getModelParametersOrNull('openai', 'gpt-unreadable2'),
      ),
    ).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe("the store's explicit false is a failed write, undefined is not", () => {
  it('propagates a model save the store refused', async () => {
    writeOutcome = 'false';
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setModelParameters('openai', 'gpt-refused', aSave),
      ),
    ).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it('propagates a session save the store refused', async () => {
    writeOutcome = 'false';
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.setSessionParameters('conv-refused', aSave),
      ),
    ).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it('does not read an older fixture mock (undefined) as a refused save', async () => {
    writeOutcome = 'undefined';
    const Service = await service();
    await expect(
      Service.setModelParameters('openai', 'gpt-oldmock', aSave),
    ).resolves.toBeUndefined();
  });

  it('keeps serving the migrated bag when the store refused the write-back', async () => {
    const key = modelKey('openai', 'gpt-backfail');
    store.set(key, { temperature: 0.3 });
    writeOutcome = 'false';
    const Service = await service();
    const params = await quietConsoleError(() =>
      Service.getModelParameters('openai', 'gpt-backfail'),
    );
    // A refused write-back is not a lost migration: the read answers with the bag it
    // migrated, and the record stays legacy for the next read to migrate again.
    expect(params.enableTemperature).toBe(true);
    expect(params.temperature).toBe(0.3);
    expect(store.get(key)).toEqual({ temperature: 0.3 });
  });

  it('propagates a removal the store refused', async () => {
    const key = modelKey('openai', 'gpt-stuck');
    store.set(key, { temperature: 0.3 });
    removeOutcome = 'false';
    const Service = await service();
    await expect(
      quietConsoleError(() =>
        Service.removeModelParameters('openai', 'gpt-stuck'),
      ),
    ).rejects.toThrow();
    expect(store.has(key)).toBe(true);
  });
});

describe('one per-key lock: a stale read cannot outlive the record it read', () => {
  it('a migration and a remove in the same tick cannot resurrect the cleared record', async () => {
    const key = modelKey('openai', 'gpt-race');
    store.set(key, { temperature: 0.3 });
    const Service = await service();
    await Promise.all([
      Service.getModelParameters('openai', 'gpt-race'),
      Service.removeModelParameters('openai', 'gpt-race'),
    ]);
    // Whichever ran first, the record ends removed: the migration's write-back cannot
    // land after the remove and bring the legacy bag back to life.
    expect(store.has(key)).toBe(false);
  });

  it('a remove followed by a migration read sees nothing and writes nothing', async () => {
    const key = modelKey('openai', 'gpt-race2');
    store.set(key, { temperature: 0.3 });
    const Service = await service();
    const [, params] = await Promise.all([
      Service.removeModelParameters('openai', 'gpt-race2'),
      Service.getModelParametersOrNull('openai', 'gpt-race2'),
    ]);
    expect(params).toBeNull();
    expect(store.has(key)).toBe(false);
  });

  it('never writes a migration over a legacy record that changed underneath it', async () => {
    const key = modelKey('openai', 'gpt-changed');
    store.set(key, { temperature: 0.3 });
    let reads = 0;
    readOverride = (readKey) => {
      reads++;
      if (reads === 1) return Promise.resolve({ temperature: 0.3 });
      // Something else replaced the record between the migration's read and its write.
      store.set(readKey, { temperature: 0.9 });
      return Promise.resolve({ temperature: 0.9 });
    };
    const Service = await service();
    const params = await Service.getModelParametersOrNull(
      'openai',
      'gpt-changed',
    );
    // The read still answers with the bag it migrated from the record it read...
    expect(params?.temperature).toBe(0.3);
    expect(params?.enableTemperature).toBe(true);
    // ...but the replacement is untouched: the migration's output is not written over it.
    expect(store.get(key)).toEqual({ temperature: 0.9 });
  });
});

describe('the raw reader never hands an envelope or a non-bag to a bag consumer', () => {
  it('decodes a versioned record to the flat shape, never the envelope', async () => {
    store.set(modelKey('openai', 'gpt-v2'), {
      schemaVersion: 2,
      parameters: { temperature: { mode: 'set', value: 0.3 } },
    });
    const Service = await service();
    const raw = await Service.getRawModelParameters('openai', 'gpt-v2');
    expect(raw).toEqual({ enableTemperature: true, temperature: 0.3 });
    expect(raw).not.toHaveProperty('schemaVersion');
    expect(raw).not.toHaveProperty('parameters');
    expect(writes).toEqual([]);
  });

  it('hands a legacy record back exactly as stored', async () => {
    const legacy = { enableThinking: true, thinking: true, topK: '8' };
    store.set(modelKey('openai', 'gpt-legacy-raw'), legacy);
    const Service = await service();
    expect(
      await Service.getRawModelParameters('openai', 'gpt-legacy-raw'),
    ).toEqual(legacy);
  });

  it('says null for a future version or a primitive instead of leaking them as a bag', async () => {
    store.set(modelKey('openai', 'gpt-v3'), {
      schemaVersion: 3,
      parameters: {},
    });
    store.set(modelKey('openai', 'gpt-prim'), true);
    const Service = await service();
    expect(await Service.getRawModelParameters('openai', 'gpt-v3')).toBeNull();
    expect(
      await Service.getRawModelParameters('openai', 'gpt-prim'),
    ).toBeNull();
  });
});
