import { describe, expect, it } from 'vitest';
import { resolveChatSetupState } from '@/lib/chat/resolveChatSetupState';

describe('resolveChatSetupState', () => {
  it('returns initializing when llm not ready', () => {
    expect(resolveChatSetupState(false, [], null)).toBe('initializing');
  });

  it('returns no_provider when metadata empty', () => {
    expect(resolveChatSetupState(true, [], null)).toBe('no_provider');
  });

  it('returns no_model when a model is there to pick but none is selected', () => {
    const meta = [{ name: 'Lemonade', models: [{ name: 'qwen' }] }] as any;
    expect(resolveChatSetupState(true, meta, null)).toBe('no_model');
  });

  it('returns nothing_enabled when no model of a visible provider is enabled', () => {
    // What the chooser is fed after enablement: the enabled rows only, so a provider
    // whose models are all turned off arrives with nothing to pick.
    const disabled = [{ name: 'Lemonade', models: [] }] as any;
    expect(resolveChatSetupState(true, disabled, null)).toBe('nothing_enabled');
    // Asking the same question of an unfiltered list gives the same answer.
    const flagged = [
      { name: 'Lemonade', models: [{ name: 'qwen', enabled: false }] },
    ] as any;
    expect(resolveChatSetupState(true, flagged, null)).toBe('nothing_enabled');
  });

  it('does not report ready for a stored model the user has since disabled', () => {
    // An existing conversation keeps pointing at `qwen`; that model is now off, so
    // the screen has to say so instead of sending with it.
    const meta = [
      { name: 'Lemonade', models: [{ name: 'qwen', enabled: false }] },
    ] as any;
    expect(resolveChatSetupState(true, meta, 'qwen')).toBe('nothing_enabled');
  });

  it('returns ready when an enabled model is selected', () => {
    const meta = [
      { name: 'Lemonade', models: [{ name: 'qwen', enabled: true }] },
    ] as any;
    expect(resolveChatSetupState(true, meta, 'qwen')).toBe('ready');
  });

  it('asks for a new choice when the selection is no longer one of the offered models', () => {
    // Another provider still has something enabled, so this is not the nothing-
    // enabled case: the conversation has to pick again, not send with `b`.
    const meta = [
      { name: 'Lemonade', models: [{ name: 'a', enabled: true }] },
      { name: 'Other', models: [{ name: 'b', enabled: false }] },
    ] as any;
    expect(resolveChatSetupState(true, meta, 'b')).toBe('no_model');
  });
});
