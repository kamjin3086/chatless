/**
 * The Android attachment selection hook: what a folder pick does to the roots list the
 * attachment sheet shows. The grant list lives in Android, so a ready pick changes it
 * out from under the UI: the hook has to re-read it at once, drop an answer that lands
 * after the conversation changed, and fail closed when Android cannot return the list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAndroidAttachmentSelections } from '../androidAttachmentSelection';

import type { AndroidAuthorizedRoot as Root } from '@/lib/documents/android/androidAuthorizedRoots';

type FolderSelection =
  | { status: 'ready'; folder: { handle: string; name: string } }
  | { status: 'none' | 'revoked' | 'unavailable' | 'cancelled' };

const mountRoots: Root[] = [
  {
    uri: 'content://docs/before',
    name: 'Before',
    agentEnabled: true,
    writable: false,
  },
];
const pickedRoots: Root[] = [
  {
    uri: 'content://docs/moved269',
    name: 'Moved269',
    agentEnabled: true,
    writable: true,
  },
];

// The deterministic effect scheduler the other hook tests use (see
// useModelSelectionEnablement.test.ts): no DOM, no new test dependency. This hook
// updates state through updater functions, so its setter applies them.
const harness = vi.hoisted(() => ({
  cells: [] as Array<{
    value?: unknown;
    deps?: unknown[];
    cleanup?: () => void;
  }>,
  cursor: 0,
  dirty: false,
  pending: [] as Array<() => void>,
  conversationId: 'conv-a' as string | undefined,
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
    useState: (initial: unknown) => {
      const index = harness.cursor++;
      const state = (harness.cells[index] ??= { value: initial });
      return [
        state.value,
        (next: unknown) => {
          const value =
            typeof next === 'function'
              ? (next as (previous: unknown) => unknown)(state.value)
              : next;
          if (Object.is(state.value, value)) return;
          state.value = value;
          harness.dirty = true;
        },
      ];
    },
    useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (recomputed(index, deps)) {
        harness.pending.push(() => {
          current.cleanup?.();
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
    useRef: (initial: unknown) => {
      const index = harness.cursor++;
      const current = cell(index);
      if (!('value' in current)) current.value = { current: initial };
      return current.value;
    },
  };
});

const list = vi.hoisted(() => vi.fn<() => Promise<Root[]>>());
vi.mock('@/lib/utils/runtimePlatform', () => ({ isAndroidTauri: () => true }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command !== 'android_directory_roots') throw new Error(command);
    return { roots: await list() };
  },
}));
const directoryApi = vi.hoisted(() => ({
  getAndroidDirectorySelection:
    vi.fn<(conversationId: string) => Promise<FolderSelection>>(),
  pickAndroidDirectory:
    vi.fn<(conversationId: string) => Promise<FolderSelection>>(),
  forgetAndroidDirectory:
    vi.fn<(conversationId: string) => Promise<FolderSelection>>(),
}));
const photoApi = vi.hoisted(() => ({
  getAndroidPhotoBatchSelection:
    vi.fn<(conversationId: string) => Promise<unknown>>(),
  pickAndroidPhotoBatch: vi.fn(),
  forgetAndroidPhotoBatch: vi.fn(),
}));

vi.mock(
  '@/lib/documents/android/androidDirectorySelection',
  () => directoryApi,
);
vi.mock('@/lib/android/androidPhotoBatch', () => photoApi);

beforeEach(() => {
  harness.cells = [];
  harness.pending = [];
  harness.cursor = 0;
  harness.dirty = false;
  harness.conversationId = 'conv-a';
  // The hook reads the document's visibility and listens for focus; the node test
  // environment has neither.
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  list.mockReset().mockResolvedValue(mountRoots);
  directoryApi.getAndroidDirectorySelection
    .mockReset()
    .mockResolvedValue({ status: 'none' });
  directoryApi.pickAndroidDirectory.mockReset();
  directoryApi.forgetAndroidDirectory
    .mockReset()
    .mockResolvedValue({ status: 'none' });
  photoApi.getAndroidPhotoBatchSelection
    .mockReset()
    .mockResolvedValue({ status: 'none' });
});

afterEach(() => vi.unstubAllGlobals());

type HookResult = ReturnType<typeof useAndroidAttachmentSelections>;

function setup() {
  let result: HookResult;
  function render() {
    harness.cursor = 0;
    harness.dirty = false;
    result = useAndroidAttachmentSelections(harness.conversationId);
    for (const run of harness.pending.splice(0)) run();
  }
  async function flush() {
    for (let i = 0; i < 30; i++) {
      await Promise.resolve();
      if (harness.dirty) render();
    }
    return result;
  }
  render();
  return { render, flush };
}

describe('conversation readiness', () => {
  it('reports readiness from the same conversation id the pick guards use', async () => {
    harness.conversationId = undefined;
    const { render, flush } = setup();
    const before = await flush();
    expect(before.conversationReady).toBe(false);

    harness.conversationId = 'conv-a';
    render();
    const after = await flush();
    expect(after.conversationReady).toBe(true);
  });

  it('keeps the native pickers silent while no conversation exists', async () => {
    harness.conversationId = undefined;
    const { flush } = setup();
    const started = await flush();

    started.pickPhotoBatch();
    started.pickDirectory();
    const after = await flush();

    expect(photoApi.pickAndroidPhotoBatch).not.toHaveBeenCalled();
    expect(directoryApi.pickAndroidDirectory).not.toHaveBeenCalled();
    expect(after.conversationReady).toBe(false);
  });
});

describe('the roots list after a folder pick', () => {
  it('re-reads the authorized roots when the pick comes back ready', async () => {
    directoryApi.pickAndroidDirectory.mockResolvedValue({
      status: 'ready',
      folder: { handle: 'doc-moved269', name: 'Moved269' },
    });
    list.mockResolvedValueOnce(mountRoots).mockResolvedValueOnce(pickedRoots);
    const { flush } = setup();
    const mounted = await flush();
    expect(mounted.roots).toEqual(mountRoots);

    mounted.pickDirectory();
    const after = await flush();

    expect(after.directory.folderName).toBe('Moved269');
    expect(after.roots).toEqual(pickedRoots);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('leaves the roots list alone when the pick is cancelled', async () => {
    directoryApi.pickAndroidDirectory.mockResolvedValue({
      status: 'cancelled',
    });
    const { flush } = setup();
    const mounted = await flush();

    mounted.pickDirectory();
    const after = await flush();

    expect(after.roots).toEqual(mountRoots);
    expect(after.directory.folderName).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('leaves the roots list alone when the folder is detached', async () => {
    const { flush } = setup();
    const mounted = await flush();

    mounted.forgetDirectory();
    const after = await flush();

    expect(after.roots).toEqual(mountRoots);
    expect(after.directory.folderName).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('drops a roots answer that lands after the conversation changed', async () => {
    directoryApi.pickAndroidDirectory.mockResolvedValue({
      status: 'ready',
      folder: { handle: 'doc-moved269', name: 'Moved269' },
    });
    let resolveList!: (value: Root[]) => void;
    list.mockResolvedValueOnce(mountRoots).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const { flush, render } = setup();
    const mounted = await flush();

    mounted.pickDirectory();
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    harness.conversationId = 'conv-b';
    render();
    await flush();

    resolveList(pickedRoots);
    const after = await flush();

    expect(after.roots).toEqual(mountRoots);
    expect(after.directory.folderName).toBeNull();
  });

  it('does not advertise stale grants when Android cannot return the list', async () => {
    directoryApi.pickAndroidDirectory.mockResolvedValue({
      status: 'ready',
      folder: { handle: 'doc-moved269', name: 'Moved269' },
    });
    list
      .mockResolvedValueOnce(mountRoots)
      .mockRejectedValueOnce(new Error('provider unavailable'));
    const { flush } = setup();
    const mounted = await flush();

    mounted.pickDirectory();
    const after = await flush();

    expect(after.directory.folderName).toBe('Moved269');
    expect(after.roots).toEqual([]);
  });
});
