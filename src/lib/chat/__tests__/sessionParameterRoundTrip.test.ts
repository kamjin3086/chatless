/**
 * The session bag a conversation writes is sparse (#140): absence is inheritance, a
 * `false` flag is a refusal, and only the fields the user touched are stored - never a
 * copy of the model's or the system's defaults. This file drives the real
 * `ModelParametersService` over an in-memory storage double and the real
 * `mergeSessionParameterOptions`, because the acceptance boundary is reload: what the
 * dialog writes must come back as the same opinion, merge against a changed model, and
 * survive a whole reset as silence.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored: Record<string, unknown> = {};
const writes = vi.hoisted(() => ({
  setSession: 0,
  setModel: 0,
  removeSession: 0,
  removeModel: 0,
}));

vi.mock('@/lib/storage', () => ({
  specializedStorage: {
    models: {
      getModelParameters: (provider: string, model: string) =>
        Promise.resolve(stored[`model:${provider}/${model}`] ?? null),
      setModelParameters: (
        provider: string,
        model: string,
        record: unknown,
      ) => {
        stored[`model:${provider}/${model}`] = record;
        writes.setModel += 1;
        return true;
      },
      removeModelParameters: (provider: string, model: string) => {
        delete stored[`model:${provider}/${model}`];
        writes.removeModel += 1;
        return true;
      },
      getSessionParameters: (conversationId: string) =>
        Promise.resolve(stored[`session:${conversationId}`] ?? null),
      setSessionParameters: (conversationId: string, record: unknown) => {
        stored[`session:${conversationId}`] = record;
        writes.setSession += 1;
        return true;
      },
      removeSessionParameters: (conversationId: string) => {
        delete stored[`session:${conversationId}`];
        writes.removeSession += 1;
        return true;
      },
    },
  },
}));

import { encodeParameterBag } from '@/lib/parameterBagCodec';
import { ModelParametersService } from '@/lib/model-parameters';
import type { ModelParameterPatch } from '@/types/model-params';
import {
  mergeSessionParameterOptions,
  resolveConversationParameters,
} from '@/lib/chat/sendParameterMerge';
import {
  findModelParameterRow,
  loadSessionParameterState,
  readSessionFieldChoice,
  withSessionFieldChoice,
} from '../sessionParameterScope';

const PROVIDER = 'openai';
const MODEL = 'gpt-4o';
const CONVERSATION = 'conv-1';

/** Store a clean versioned record so reads never trigger a migration write-back. */
function storeSession(patch: Record<string, unknown>): void {
  const record = encodeParameterBag(patch);
  if (!record) throw new Error('fixture did not encode');
  stored[`session:${CONVERSATION}`] = record;
}

function storeModel(patch: Record<string, unknown>): void {
  const record = encodeParameterBag(patch);
  if (!record) throw new Error('fixture did not encode');
  stored[`model:${PROVIDER}/${MODEL}`] = record;
}

async function loadSessionPatch(): Promise<ModelParameterPatch> {
  const { patch } = await loadSessionParameterState({
    conversationId: CONVERSATION,
    providerName: PROVIDER,
    modelId: MODEL,
  });
  return patch;
}

const temperatureRow = findModelParameterRow('temperature')!;

describe('a sparse session patch against a model baseline', () => {
  beforeEach(() => {
    for (const key of Object.keys(stored)) delete stored[key];
    writes.setSession = 0;
    writes.setModel = 0;
    writes.removeSession = 0;
    writes.removeModel = 0;
  });

  it('inherits everything when the conversation has no opinion', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    const patch = await loadSessionPatch();
    expect(patch).toEqual({});
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(model, patch)).toEqual({
      temperature: 0.9,
    });
  });

  it('overrides the model 0.9 with 0.7 and keeps it across a reload', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    await ModelParametersService.setSessionParameters(CONVERSATION, {
      enableTemperature: true,
      temperature: 0.7,
    } as ModelParameterPatch);

    const reloaded = await loadSessionPatch();
    expect(reloaded).toEqual({ enableTemperature: true, temperature: 0.7 });
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(model, reloaded)).toEqual({
      temperature: 0.7,
    });
    // Sparse means sparse: only the field the conversation touched is stored.
    const record = stored[`session:${CONVERSATION}`] as {
      parameters: Record<string, unknown>;
    };
    expect(Object.keys(record.parameters)).toEqual(['temperature']);
  });

  it('suppresses the model value with an explicit false', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    storeSession({ enableTemperature: false });
    const patch = await loadSessionPatch();
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(model, patch)).toEqual({});
  });

  it('restores inheritance for one field after a reload', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    await ModelParametersService.setSessionParameters(CONVERSATION, {
      enableTemperature: true,
      temperature: 0.7,
    } as ModelParameterPatch);
    // One field returns to inheritance; the write drops its pair entirely.
    storeSession(
      withSessionFieldChoice(
        { enableTemperature: true, temperature: 0.7 },
        temperatureRow,
        'inherit',
      ),
    );
    const patch = await loadSessionPatch();
    expect(patch).toEqual({});
    expect(readSessionFieldChoice(patch, temperatureRow)).toBe('inherit');
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(model, patch)).toEqual({
      temperature: 0.9,
    });
  });

  it('changes one field without touching unrelated overrides', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    const topPRow = findModelParameterRow('topP')!;
    const twoOpinions: ModelParameterPatch = {
      enableTemperature: true,
      temperature: 0.7,
    };
    const withTopP = withSessionFieldChoice(
      twoOpinions,
      topPRow,
      'custom',
      0.8,
    );
    await ModelParametersService.setSessionParameters(CONVERSATION, withTopP);

    // Temperature goes back to inheritance; the topP opinion must survive.
    const next = withSessionFieldChoice(withTopP, temperatureRow, 'inherit');
    storeSession(next);
    const patch = await loadSessionPatch();
    expect(patch).toEqual({ enableTopP: true, topP: 0.8 });
  });

  it('keeps zero and false as opinions on the wire', async () => {
    const frequencyRow = findModelParameterRow('frequencyPenalty')!;
    const streamingRow = findModelParameterRow('streaming')!;
    storeModel({
      enableTemperature: true,
      temperature: 0.9,
      enableStreaming: true,
      streaming: true,
    });
    storeSession({
      enableTemperature: true,
      temperature: 0,
      [frequencyRow.flag as string]: true,
      [frequencyRow.value as string]: 0,
      [streamingRow.flag as string]: false,
    });
    const patch = await loadSessionPatch();
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    const merged = mergeSessionParameterOptions(model, patch);
    expect(merged.temperature).toBe(0);
    expect(merged.frequencyPenalty).toBe(0);
    expect('streaming' in merged).toBe(false);
  });

  it('carries custom JSON, overriding the model but never the carrier', async () => {
    storeModel({
      enableTemperature: true,
      temperature: 0.9,
      advancedOptions: {
        top_k: 40,
        model_only: 'keep',
        thinkingCarrier: { field: 'reasoning_effort' },
      },
    });
    storeSession({
      enableTemperature: true,
      temperature: 0.7,
      advancedOptions: {
        top_k: 55,
        session_only: true,
        thinkingCarrier: { field: 'chat_template_kwargs' },
      },
    });
    const patch = await loadSessionPatch();
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    const merged = mergeSessionParameterOptions(model, patch);
    expect(merged.top_k).toBe(55);
    expect(merged.model_only).toBe('keep');
    expect(merged.session_only).toBe(true);
    // The carrier is the model's declaration: a session cannot replace it (#128).
    expect(merged.thinkingCarrier).toEqual({ field: 'reasoning_effort' });
  });

  it('follows a changed model while inheriting', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    const modelBefore = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(modelBefore, {}).temperature).toBe(0.9);
    storeModel({ enableTemperature: true, temperature: 0.3 });
    const modelAfter = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(modelAfter, {}).temperature).toBe(0.3);
  });

  it('returns the whole conversation to inheritance on a reset', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    storeSession({
      enableTemperature: true,
      temperature: 0.7,
      enableTopP: true,
      topP: 0.8,
    });
    await ModelParametersService.removeSessionParameters(CONVERSATION);
    expect(
      await ModelParametersService.getSessionParameters(CONVERSATION),
    ).toBeNull();
    const patch = await loadSessionPatch();
    expect(patch).toEqual({});
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(model, patch)).toEqual({
      temperature: 0.9,
    });
  });

  it('keeps automatic output budgeting automatic', async () => {
    // No stored model bag at all: the defaults carry no explicit maxTokens choice.
    const patch = await loadSessionPatch();
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    const merged = mergeSessionParameterOptions(model, patch);
    expect('maxTokens' in merged).toBe(false);
    const budgeted = ModelParametersService.applyOutputBudget(
      merged,
      ModelParametersService.resolveBudgetParameters(model, patch),
    );
    expect('maxTokens' in budgeted).toBe(false);

    // A conversation that chooses its own limit sends it.
    const maxRow = findModelParameterRow('maxTokens')!;
    const custom = withSessionFieldChoice({}, maxRow, 'custom', 500);
    const customMerged = mergeSessionParameterOptions(model, custom);
    expect(customMerged.maxTokens).toBe(500);

    // A conversation that refuses the limit removes even a model-chosen one.
    storeModel({ enableMaxTokens: true, maxTokens: 4096 });
    const storedModel = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    const refused = withSessionFieldChoice({}, maxRow, 'suppress');
    const refusedMerged = mergeSessionParameterOptions(storedModel, refused);
    expect('maxTokens' in refusedMerged).toBe(false);
  });

  it('follows the three states for stop sequences', async () => {
    storeModel({ enableStopSequences: true, stopSequences: ['STOP'] });
    const stopsRow = findModelParameterRow('stopSequences')!;
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    expect(mergeSessionParameterOptions(model, {}).stop).toEqual(['STOP']);
    const custom = withSessionFieldChoice({}, stopsRow, 'custom', ['A', 'B']);
    expect(mergeSessionParameterOptions(model, custom).stop).toEqual([
      'A',
      'B',
    ]);
    const refused = withSessionFieldChoice({}, stopsRow, 'suppress');
    expect('stop' in mergeSessionParameterOptions(model, refused)).toBe(false);
  });

  it('round-trips the thinking tri-state', async () => {
    storeModel({ enableThinkingLevel: true, thinkingLevel: 'high' });
    const model = await ModelParametersService.getModelParameters(
      PROVIDER,
      MODEL,
    );
    const { withSessionThinkingChoice } = await import(
      '@/lib/chat/sessionParameterMerge'
    );

    const suppressed = withSessionThinkingChoice({}, 'suppress');
    storeSession(suppressed);
    const loadedSuppressed = await loadSessionPatch();
    expect(
      'thinkingLevel' in mergeSessionParameterOptions(model, loadedSuppressed),
    ).toBe(false);

    const low = withSessionThinkingChoice({}, 'low');
    storeSession(low);
    const loadedLow = await loadSessionPatch();
    expect(mergeSessionParameterOptions(model, loadedLow).thinkingLevel).toBe(
      'low',
    );

    const inherited = withSessionThinkingChoice(loadedLow, 'inherit');
    storeSession(inherited);
    const loadedInherited = await loadSessionPatch();
    expect(
      mergeSessionParameterOptions(model, loadedInherited).thinkingLevel,
    ).toBe('high');
  });

  it('hands the send path a sparse patch, not a completed bag', async () => {
    const patch: ModelParameterPatch = { enableTemperature: false };
    const resolved = await resolveConversationParameters({
      conversationId: CONVERSATION,
      provider: PROVIDER,
      modelId: MODEL,
      sessionParams: patch,
    });
    expect(resolved).toEqual({ enableTemperature: false });
  });

  it('writes nothing while loading', async () => {
    storeModel({ enableTemperature: true, temperature: 0.9 });
    storeSession({ enableTemperature: true, temperature: 0.7 });
    writes.setSession = 0;
    writes.setModel = 0;
    writes.removeSession = 0;
    writes.removeModel = 0;

    const state = await loadSessionParameterState({
      conversationId: CONVERSATION,
      providerName: PROVIDER,
      modelId: MODEL,
    });
    expect(state.patch).toEqual({ enableTemperature: true, temperature: 0.7 });
    expect(state.model.temperature).toBe(0.9);
    expect(writes.setSession).toBe(0);
    expect(writes.setModel).toBe(0);
    expect(writes.removeSession).toBe(0);
    expect(writes.removeModel).toBe(0);
  });
});
