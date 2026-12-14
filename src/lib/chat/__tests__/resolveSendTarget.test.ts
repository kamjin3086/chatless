import { describe, expect, it } from 'vitest';
import {
  isSendModelPairOffered,
  resolveExplicitSendTarget,
  resolveRetrySendTarget,
} from '@/lib/chat/resolveSendTarget';

// The metadata shape below is the picker's live list: provider rows carrying
// their model rows with the effective enablement flag. A retired model is
// absent from the list entirely (retirement drops the row), a disabled one is
// present with `enabled: false`, and a row with no flag comes from a source
// that has no say about enablement.
const local = (models: Array<{ name: string; enabled?: boolean }>) => ({
  name: 'Local',
  models,
});
const other = (models: Array<{ name: string; enabled?: boolean }>) => ({
  name: 'Other',
  models,
});

describe('isSendModelPairOffered', () => {
  it('accepts the pair when the named provider carries the row as enabled', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(true);
  });

  it('accepts a row that carries no enablement flag', () => {
    // Absence is not a decision: a row from a projection with no say about
    // enablement stays on offer, the same rule the chooser applies.
    const meta = [local([{ name: 'qwen' }])];
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(true);
  });

  it('refuses a row the user turned off under the named provider', () => {
    const meta = [local([{ name: 'qwen', enabled: false }])];
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(false);
  });

  it('refuses when another provider offers the same id', () => {
    // Provider-qualified: Local's row is off, and Other's same-id row does not
    // make the (Local, qwen) pair valid.
    const meta = [
      local([{ name: 'qwen', enabled: false }]),
      other([{ name: 'qwen', enabled: true }]),
    ];
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(false);
    expect(
      isSendModelPairOffered(meta, { provider: 'Other', modelId: 'qwen' }),
    ).toBe(true);
  });

  it('refuses a retired id, even when another provider still carries it', () => {
    const meta = [
      local([{ name: 'other-model', enabled: true }]),
      other([{ name: 'qwen', enabled: true }]),
    ];
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(false);
  });

  it('refuses an empty or missing half of the pair', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      isSendModelPairOffered(meta, { provider: '', modelId: 'qwen' }),
    ).toBe(false);
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: '' }),
    ).toBe(false);
    expect(isSendModelPairOffered(meta, null)).toBe(false);
    expect(
      isSendModelPairOffered(undefined, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(false);
  });

  it('refuses a provider the repository no longer carries', () => {
    const meta = [other([{ name: 'qwen', enabled: true }])];
    expect(
      isSendModelPairOffered(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBe(false);
  });
});

describe('resolveExplicitSendTarget', () => {
  it('returns the composer pair when its row is offered under its own provider', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      resolveExplicitSendTarget(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toEqual({ provider: 'Local', modelId: 'qwen' });
  });

  it('refuses a disabled selection even when another provider offers the same id', () => {
    const meta = [
      local([{ name: 'qwen', enabled: false }]),
      other([{ name: 'qwen', enabled: true }]),
    ];
    expect(
      resolveExplicitSendTarget(meta, { provider: 'Local', modelId: 'qwen' }),
    ).toBeNull();
  });

  it('refuses an empty selection and an empty provider', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      resolveExplicitSendTarget(meta, { provider: 'Local', modelId: null }),
    ).toBeNull();
    expect(
      resolveExplicitSendTarget(meta, { provider: '', modelId: 'qwen' }),
    ).toBeNull();
  });
});

describe('resolveRetrySendTarget', () => {
  const selected = { provider: 'Other', modelId: 'current-pick' };

  it('replays the conversation provider and model when that row is still offered', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: 'qwen', model_provider: 'Local' },
        selected,
      ),
    ).toEqual({ provider: 'Local', modelId: 'qwen' });
  });

  it('refuses a conversation whose model was disabled under its own provider', () => {
    const meta = [local([{ name: 'qwen', enabled: false }])];
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: 'qwen', model_provider: 'Local' },
        selected,
      ),
    ).toBeNull();
  });

  it('refuses a retired conversation model even when the composer selects the same id elsewhere', () => {
    // The collision case: the conversation points at (Local, qwen), Local no
    // longer carries it, and the composer's current pick happens to be a
    // same-id row under another provider. The retry is refused, never
    // re-pointed at the global default with the same id.
    const meta = [
      local([{ name: 'another', enabled: true }]),
      other([{ name: 'qwen', enabled: true }]),
    ];
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: 'qwen', model_provider: 'Local' },
        { provider: 'Other', modelId: 'qwen' },
      ),
    ).toBeNull();
  });

  it('refuses an empty conversation model and a missing conversation', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: '', model_provider: 'Local' },
        selected,
      ),
    ).toBeNull();
    expect(resolveRetrySendTarget(meta, null, selected)).toBeNull();
  });

  it('lets the composer selection stand in for a legacy row only when it names the same model', () => {
    const meta = [local([{ name: 'qwen', enabled: true }])];
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: 'qwen' },
        { provider: 'Local', modelId: 'qwen' },
      ),
    ).toEqual({ provider: 'Local', modelId: 'qwen' });
    // A different selection may not stand in for the legacy row.
    expect(
      resolveRetrySendTarget(meta, { model_id: 'qwen' }, selected),
    ).toBeNull();
    // Nor may an empty composer provider.
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: 'qwen' },
        { provider: '', modelId: 'qwen' },
      ),
    ).toBeNull();
  });

  it('still validates the legacy stand-in against the picker rules', () => {
    const meta = [local([{ name: 'qwen', enabled: false }])];
    expect(
      resolveRetrySendTarget(
        meta,
        { model_id: 'qwen' },
        { provider: 'Local', modelId: 'qwen' },
      ),
    ).toBeNull();
  });
});
