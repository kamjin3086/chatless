import { describe, expect, it } from 'vitest';
import {
  isModelEnabled,
  resolveModelEnablement,
  type ModelEnablementRecord,
} from '@/lib/provider/modelEnablement';

/**
 * Read rule decided in #273: an absent record is a decision, not a gap to fill.
 * Nothing is enabled unless it was ticked, with exactly one exception - an id in
 * the provider's built-in static seed list reads as enabled, because that seed
 * is what makes a just-enabled provider usable. An explicit record always wins,
 * in both directions.
 */
describe('model enablement read rule', () => {
  const seeds = ['gpt-4o', 'gpt-4o-mini'];

  it('enables the static seeds and nothing else when the map is empty', () => {
    const record: ModelEnablementRecord = {};
    expect(isModelEnabled('gpt-4o', record, seeds)).toBe(true);
    expect(isModelEnabled('gpt-4o-mini', record, seeds)).toBe(true);
    expect(isModelEnabled('llama-3.1:8b', record, seeds)).toBe(false);
  });

  it('lets an explicit false beat a static seed', () => {
    const record: ModelEnablementRecord = { 'gpt-4o': false };
    expect(isModelEnabled('gpt-4o', record, seeds)).toBe(false);
    expect(isModelEnabled('gpt-4o-mini', record, seeds)).toBe(true);
  });

  it('lets an explicit true carry a fetched id', () => {
    const record: ModelEnablementRecord = { 'llama-3.1:8b': true };
    expect(isModelEnabled('llama-3.1:8b', record, seeds)).toBe(true);
    // Another id off the same fetched list stays where it arrived: unticked.
    expect(isModelEnabled('qwen3-32b', record, seeds)).toBe(false);
  });

  it('treats a provider with no record at all like an empty one', () => {
    expect(isModelEnabled('gpt-4o', undefined, seeds)).toBe(true);
    expect(isModelEnabled('gpt-4o', null, seeds)).toBe(true);
    expect(isModelEnabled('llama-3.1:8b', undefined, seeds)).toBe(false);
    expect(isModelEnabled('llama-3.1:8b', null, seeds)).toBe(false);
  });

  it('has no static seeds for a provider the app knows nothing about', () => {
    expect(isModelEnabled('some-local-model', undefined)).toBe(false);
    expect(isModelEnabled('some-local-model', undefined, [])).toBe(false);
  });

  it('does not read inherited object keys as a record', () => {
    // A model id is arbitrary user data: `constructor` must not look like a tick.
    expect(isModelEnabled('constructor', { toString: true }, [])).toBe(false);
    expect(isModelEnabled('toString', {}, [])).toBe(false);
  });

  it('marks every model of a list without dropping or adding any', () => {
    const models = [
      { name: 'gpt-4o' },
      { name: 'gpt-4o-mini' },
      { name: 'llama-3.1:8b' },
      { name: 'qwen3-32b' },
    ];
    const resolved = resolveModelEnablement(
      models,
      { 'gpt-4o-mini': false, 'llama-3.1:8b': true },
      seeds,
    );

    expect(resolved.map((m) => [m.name, m.enabled])).toEqual([
      ['gpt-4o', true],
      ['gpt-4o-mini', false],
      ['llama-3.1:8b', true],
      ['qwen3-32b', false],
    ]);
  });

  it('keeps the other fields of a model row untouched', () => {
    const resolved = resolveModelEnablement(
      [{ name: 'gpt-4o', label: 'GPT-4o' }],
      { 'gpt-4o': false },
      seeds,
    );
    expect(resolved).toEqual([
      { name: 'gpt-4o', label: 'GPT-4o', enabled: false },
    ]);
  });

  it('does not mutate the rows it was handed', () => {
    const models = [{ name: 'gpt-4o' }];
    resolveModelEnablement(models, {}, []);
    expect(models[0]).toEqual({ name: 'gpt-4o' });
  });
});
