import { describe, expect, it } from 'vitest';
import {
  MODEL_REMOVAL_CONFIRMATION_LIMIT,
  planModelListMerge,
} from '@/lib/provider/modelEnablement';

/**
 * What one endpoint answer means for the list that is stored. Decided in #273:
 * a fetched list is merged, never dropped on top of the old one - new ids arrive
 * unticked, ids the endpoint stopped offering go away, and an answer that offers
 * nothing at all is an outage rather than a retirement. A built-in seed is never
 * removed here because it does not come from the endpoint.
 */
describe('planning a fetched model list against the stored one', () => {
  it('adds the ids the endpoint offers that the list does not have', () => {
    const plan = planModelListMerge({
      current: ['gpt-4o'],
      offered: ['gpt-4o', 'gpt-4o-mini'],
    });

    expect(plan.added).toEqual(['gpt-4o-mini']);
    expect(plan.removed).toEqual([]);
    expect(plan.empty).toBe(false);
    expect(plan.needsConfirm).toBe(false);
  });

  it('names the ids the endpoint no longer offers for removal', () => {
    const plan = planModelListMerge({
      current: ['gpt-4o', 'gpt-4o-mini', 'o1'],
      offered: ['gpt-4o'],
    });

    expect(plan.added).toEqual([]);
    expect(plan.removed).toEqual(['gpt-4o-mini', 'o1']);
  });

  it('never removes a built-in seed the endpoint does not offer', () => {
    const plan = planModelListMerge({
      current: ['gpt-4o', 'gpt-4o-mini', 'local-qwen'],
      offered: ['gpt-4o'],
      staticSeedIds: ['gpt-4o-mini'],
    });

    expect(plan.removed).toEqual(['local-qwen']);
  });

  it('reports an answer that offers nothing as empty and removes nothing', () => {
    const plan = planModelListMerge({
      current: ['gpt-4o', 'gpt-4o-mini'],
      offered: [],
      staticSeedIds: ['gpt-4o'],
    });

    expect(plan.empty).toBe(true);
    expect(plan.added).toEqual([]);
    expect(plan.removed).toEqual([]);
    expect(plan.needsConfirm).toBe(false);
  });

  it('counts an offer twice as one id', () => {
    const plan = planModelListMerge({
      current: [],
      offered: ['gpt-4o', 'gpt-4o'],
    });

    expect(plan.added).toEqual(['gpt-4o']);
  });

  describe('asking before a big removal', () => {
    it('asks when the removal set is more than half the list', () => {
      const plan = planModelListMerge({
        current: ['m1', 'm2', 'm3', 'm4', 'm5'],
        offered: ['m1', 'm2'],
      });

      expect(plan.removed).toEqual(['m3', 'm4', 'm5']);
      expect(plan.needsConfirm).toBe(true);
    });

    it('does not ask when exactly half the list goes', () => {
      const plan = planModelListMerge({
        current: ['m1', 'm2', 'm3', 'm4'],
        offered: ['m1', 'm2'],
      });

      expect(plan.removed).toEqual(['m3', 'm4']);
      expect(plan.needsConfirm).toBe(false);
    });

    it('asks once the removal set is bigger than the fixed limit', () => {
      // A hundred-model gateway: 21 retirements are a fifth of the list, so only
      // the fixed limit can make this one ask.
      const current = Array.from({ length: 100 }, (_, i) => `m${i}`);

      expect(
        planModelListMerge({ current, offered: current.slice(21) })
          .needsConfirm,
      ).toBe(true);
      expect(
        planModelListMerge({ current, offered: current.slice(20) })
          .needsConfirm,
      ).toBe(false);
      expect(MODEL_REMOVAL_CONFIRMATION_LIMIT).toBe(20);
    });
  });
});
