/**
 * #214 cold retry: the retained retry button must dispatch to the latest
 * committed handler.
 *
 * Repro on device: a cold launch restores a QA chat whose row carries
 * `model_id` but a NULL `model_provider`. The model selection hydrates
 * asynchronously (provider store init, LLM init, storage reads), so the
 * retry button mounted at first paint holds an `onRetry` closure captured
 * with the pre-hydration selection `{ provider: '', modelId: null }`.
 * `ChatMessage` is memoized and its comparator ignores callback identity, so
 * the hydrated handler never reaches the mounted instance: every retry
 * resolved `resolveRetrySendTarget` against the empty selection, got null,
 * and toasted noModel with zero requests - while the picker already showed
 * the right model checked.
 *
 * The fix is a stable dispatcher (useStableRetryDispatch) that routes the
 * retained closure to the latest committed handler through a ref refreshed
 * in a layout effect. These tests drive the real dispatcher and the real
 * resolver; the deterministic hook scheduler is the same shape as
 * useModelSelectionEnablement.test.ts (vitest runs with environment node,
 * no jsdom or component harness in the tree).
 */
import { resolveRetrySendTarget } from '@/lib/chat/resolveSendTarget';
import type {
  RetryConversationSource,
  SelectedModelSource,
} from '@/lib/chat/resolveSendTarget';
import type { ModelPickerProvider } from '@/lib/provider/modelPickerVisibility';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStableRetryDispatch } from '../useStableRetryDispatch';

const harness = vi.hoisted(() => ({
  cells: [] as Array<{
    value?: unknown;
    deps?: unknown[];
    cleanup?: (() => void) | void;
  }>,
  cursor: 0,
  pending: [] as Array<() => void>,
}));

vi.mock('react', () => {
  function cell(index: number) {
    return (harness.cells[index] ??= {});
  }
  function recomputed(index: number, deps: unknown[]): boolean {
    const current = cell(index);
    if (
      current.deps &&
      !deps.some((dep, i) => !Object.is(dep, current.deps?.[i]))
    ) {
      return false;
    }
    current.deps = deps;
    return true;
  }
  return {
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (!('value' in current)) current.value = initial;
      return current;
    },
    useLayoutEffect: (effect: () => (() => void) | void, deps?: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (deps === undefined || recomputed(index, deps)) {
        harness.pending.push(() => {
          if (typeof current.cleanup === 'function') current.cleanup();
          current.cleanup = effect();
        });
      }
    },
    useCallback: (fn: unknown, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) current.value = fn;
      return current.value;
    },
  };
});

beforeEach(() => {
  harness.cells = [];
  harness.cursor = 0;
  harness.pending = [];
});

/**
 * One render + commit of the list component: the hook runs, then the
 * layout effects flush - the moment the ref starts pointing at this render's
 * handler. A click can only happen after a commit, so the ref always holds a
 * committed handler, never one from a discarded render.
 */
function renderCommit<Result>(
  onRetryMessage: ((messageId: string) => Result) | undefined,
): (messageId: string) => Result | undefined {
  harness.cursor = 0;
  const dispatch = useStableRetryDispatch(onRetryMessage);
  for (const run of harness.pending.splice(0)) run();
  return dispatch;
}

describe('useStableRetryDispatch', () => {
  it('hands out one stable dispatch identity across handler changes', () => {
    const first = renderCommit(undefined);
    const second = renderCommit(() => {});
    const third = renderCommit(undefined);
    // The retained closure captured at first paint must stay the same
    // function, or the memoized message would keep routing somewhere else.
    expect(second).toBe(first);
    expect(third).toBe(first);
  });

  it('routes a retry button retained across hydration to the latest committed handler', () => {
    const preHydration = vi.fn();
    const postHydration = vi.fn();
    const dispatch = renderCommit(preHydration);
    // The closure the memoized ChatMessage holds: rendered before hydration,
    // still on screen after it.
    const retainedRetryButton = () => dispatch('m-1');

    renderCommit(postHydration);
    retainedRetryButton();

    expect(postHydration).toHaveBeenCalledWith('m-1');
    expect(preHydration).not.toHaveBeenCalled();
  });

  it('dispatches the newest handler on every click, not only the first', () => {
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();
    const dispatch = renderCommit(first);
    const retainedRetryButton = () => dispatch('m-1');
    renderCommit(second);
    retainedRetryButton();
    renderCommit(third);
    retainedRetryButton();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(third).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when the latest committed handler is gone', () => {
    const handler = vi.fn();
    const dispatch = renderCommit(handler);
    const retainedRetryButton = () => dispatch('m-1');
    renderCommit(undefined);
    expect(() => retainedRetryButton()).not.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('retained retry resolution (#214 repro through the real resolver)', () => {
  // The repro's live picker list: LM Studio carries the conversation's model.
  const meta = [
    { name: 'LM Studio', models: [{ name: 'Qwen4-35B-A3B', enabled: true }] },
  ];
  // The restored conversation: model_id set, model_provider NULL.
  const conv = { model_id: 'Qwen4-35B-A3B' };
  // What the pre-hydration handler captured, and what the picker settles on.
  const preHydrationSelection = { provider: '', modelId: null };
  const hydratedSelection = {
    provider: 'LM Studio',
    modelId: 'Qwen4-35B-A3B',
  };

  /**
   * The production handler's shape: the selection is what the closure
   * captured at creation; the conversation and the metadata list are read
   * fresh at call time. Only the selection goes stale in #214, so the seam
   * carries exactly that.
   */
  const resolverHandler =
    (
      metaList: readonly ModelPickerProvider[],
      conversation: RetryConversationSource,
      selection: SelectedModelSource,
    ) =>
    (_messageId: string) =>
      resolveRetrySendTarget(metaList, conversation, selection);

  /**
   * Mount the retry button with the pre-hydration handler, then commit the
   * hydrated one; return the closure the memoized message still holds.
   */
  function retainedRetry(
    committed: (messageId: string) => unknown,
  ): () => unknown {
    const dispatch = renderCommit(
      resolverHandler(meta, conv, preHydrationSelection),
    );
    const retained = () => dispatch('m-1');
    renderCommit(committed);
    return retained;
  }

  it('resolves the hydrated selection for the same model id', () => {
    const retained = retainedRetry(
      resolverHandler(meta, conv, hydratedSelection),
    );
    // Before the fix this resolved null (empty provider failed the legacy
    // stand-in branch) and the click toasted noModel with zero requests.
    expect(retained()).toEqual({
      provider: 'LM Studio',
      modelId: 'Qwen4-35B-A3B',
    });
  });

  it('refuses when the hydrated selection names a different model', () => {
    const retained = retainedRetry(
      resolverHandler(meta, conv, {
        provider: 'LM Studio',
        modelId: 'some-other-model',
      }),
    );
    expect(retained()).toBeNull();
  });

  it('refuses a model the user turned off under the stand-in provider', () => {
    const disabledMeta = [
      {
        name: 'LM Studio',
        models: [{ name: 'Qwen4-35B-A3B', enabled: false }],
      },
    ];
    const retained = retainedRetry(
      resolverHandler(disabledMeta, conv, hydratedSelection),
    );
    expect(retained()).toBeNull();
  });

  it('refuses a retired model row', () => {
    const retiredMeta = [
      { name: 'LM Studio', models: [{ name: 'another-model', enabled: true }] },
    ];
    const retained = retainedRetry(
      resolverHandler(retiredMeta, conv, hydratedSelection),
    );
    expect(retained()).toBeNull();
  });

  it('never repoints a provider-scoped pair at another provider same-id row', () => {
    // The conversation names (Local, qwen); Local no longer carries it, and
    // the hydrated selection happens to be a same-id row under Other. The
    // retry is refused, never re-pointed at the selection's provider.
    const scopedConv = { model_id: 'qwen', model_provider: 'Local' };
    const scopedMeta = [
      { name: 'Local', models: [{ name: 'another', enabled: true }] },
      { name: 'Other', models: [{ name: 'qwen', enabled: true }] },
    ];
    const dispatch = renderCommit(
      resolverHandler(meta, conv, preHydrationSelection),
    );
    const retained = () => dispatch('m-1');
    renderCommit(
      resolverHandler(scopedMeta, scopedConv, {
        provider: 'Other',
        modelId: 'qwen',
      }),
    );
    expect(retained()).toBeNull();
  });
});
