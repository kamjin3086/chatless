// Regression tests for the title bar resize listener (#252). The Tauri window
// is mocked and animation frames are driven by hand, so every `isMaximized`
// count below is a deterministic synthetic count - in particular the 2101-event
// burst matches the historical macOS measurement in
// docs/tauri-window-pitfalls.md for scale, it is not an OS measurement.
import { createElement, useEffect } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isTauriEnvironment } from '@/lib/utils/environment';
import { isAndroidRuntime } from '@/lib/utils/runtimePlatform';
import { WindowTitleBar } from '../WindowTitleBar';

/** Hand-driven animation frames and a recorder for component state updates. */
const harness = vi.hoisted(() => ({
  frames: new Map<number, (time: number) => void>(),
  nextFrameId: 1,
  // hook index within one render: 0 active, 1 maximized, 2 onLeft.
  updates: [] as Array<{ hook: number; value: unknown }>,
}));

const reactState = vi.hoisted(() => ({ hookIndex: 0 }));

const tauriWindow = vi.hoisted(() => {
  const state = {
    listeners: [] as Array<() => void | Promise<void>>,
    unlisten: vi.fn(),
    deferRegistration: false,
    resolveRegistration: undefined as undefined | (() => void),
  };
  const win = {
    setDecorations: vi.fn(async () => {}),
    isMaximized: vi.fn(async () => false),
    onResized: vi.fn((callback: () => void | Promise<void>) => {
      state.listeners.push(callback);
      if (state.deferRegistration) {
        state.deferRegistration = false;
        return new Promise<() => void>((resolve) => {
          state.resolveRegistration = () => resolve(state.unlisten);
        });
      }
      return Promise.resolve(state.unlisten);
    }),
  };
  return { win, state };
});

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useEffect: vi.fn(react.useEffect),
    useState: vi.fn((initial: unknown) => {
      const hook = reactState.hookIndex++;
      const [value] = react.useState(initial);
      return [
        value,
        (next: unknown) => {
          harness.updates.push({ hook, value: next });
        },
      ];
    }),
  };
});

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => tauriWindow.win,
}));
vi.mock('@tauri-apps/plugin-os', () => ({ platform: () => 'linux' }));
vi.mock('@/lib/utils/environment', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/utils/environment')>();
  return { ...original, isTauriEnvironment: vi.fn(() => true) };
});
vi.mock('@/lib/utils/runtimePlatform', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/utils/runtimePlatform')>();
  return { ...original, isAndroidRuntime: vi.fn(() => false) };
});
vi.mock('@/i18n/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/store/uiPreferences', () => ({
  useUiPreferences: (
    selector: (state: { appNavCollapsed: boolean }) => unknown,
  ) => selector({ appNavCollapsed: false }),
}));
vi.mock('@/components/Sidebar', () => ({
  AppPageSwitcher: () => null,
}));

beforeEach(() => {
  harness.frames.clear();
  harness.nextFrameId = 1;
  harness.updates.length = 0;
  reactState.hookIndex = 0;
  tauriWindow.state.listeners.length = 0;
  tauriWindow.state.deferRegistration = false;
  tauriWindow.state.resolveRegistration = undefined;
  vi.clearAllMocks();
  vi.mocked(isTauriEnvironment).mockReturnValue(true);
  vi.mocked(isAndroidRuntime).mockReturnValue(false);
  tauriWindow.win.isMaximized.mockResolvedValue(true);
  tauriWindow.win.setDecorations.mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('document', {
    documentElement: {
      classList: { add: vi.fn(), toggle: vi.fn(), remove: vi.fn() },
    },
  });
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
    const id = harness.nextFrameId++;
    harness.frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    harness.frames.delete(id);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/** Render once and run the component's real effect; returns its cleanup, if any.
 * The platform guard makes the effect return no cleanup outside a Tauri desktop. */
function renderTitleBar() {
  renderToStaticMarkup(createElement(WindowTitleBar));
  const effect = vi.mocked(useEffect).mock.calls.at(-1)?.[0] as
    | (() => (() => void) | undefined)
    | undefined;
  if (!effect) throw new Error('WindowTitleBar registered no effect');
  return effect();
}

function requireCleanup(cleanup: (() => void) | undefined) {
  if (!cleanup) throw new Error('WindowTitleBar effect returned no cleanup');
  return cleanup;
}

async function mountTitleBar() {
  const cleanup = requireCleanup(renderTitleBar());
  await vi.waitFor(() => {
    expect(tauriWindow.state.listeners).toHaveLength(1);
  });
  return cleanup;
}

function flushFrames() {
  const callbacks = [...harness.frames.values()];
  harness.frames.clear();
  for (const callback of callbacks) callback(0);
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function lastMaximizedUpdate() {
  return harness.updates.filter((update) => update.hook === 1).at(-1)?.value;
}

it('coalesces 2101 resize events from one burst into a single frame read', async () => {
  const cleanup = await mountTitleBar();
  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(1);

  const onResize = tauriWindow.state.listeners[0];
  for (let event = 0; event < 2101; event += 1) {
    onResize();
  }
  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(1);
  expect(harness.frames.size).toBe(1);
  flushFrames();
  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(2);
  cleanup();
});

it('reads at most once per animation frame across consecutive frames', async () => {
  const cleanup = await mountTitleBar();
  const onResize = tauriWindow.state.listeners[0];

  // Each frame is a separate event-loop turn: the read started in one frame
  // settles before the next frame's events arrive.
  onResize();
  flushFrames();
  await tick();
  onResize();
  onResize();
  flushFrames();
  await tick();
  onResize();
  flushFrames();
  await tick();

  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(4);
  cleanup();
});

it('never overlaps reads and lands one bounded trailing refresh after a slow query', async () => {
  const cleanup = await mountTitleBar();
  const onResize = tauriWindow.state.listeners[0];

  const pending: Array<(value: boolean) => void> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  vi.mocked(tauriWindow.win.isMaximized).mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        pending.push((value) => {
          inFlight -= 1;
          resolve(value);
        });
      }),
  );

  onResize();
  flushFrames();
  expect(pending).toHaveLength(1);

  // Two more moves while the slow read is still running: no second read.
  onResize();
  onResize();
  flushFrames();
  expect(pending).toHaveLength(1);
  expect(maxInFlight).toBe(1);

  // The slow read lands; the moves during it cost exactly one trailing refresh.
  pending[0](true);
  await vi.waitFor(() => {
    expect(harness.frames.size).toBe(1);
  });
  flushFrames();
  expect(pending).toHaveLength(2);
  pending[1](false);

  await vi.waitFor(() => {
    expect(lastMaximizedUpdate()).toBe(false);
  });
  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(3);
  expect(maxInFlight).toBe(1);
  cleanup();
});

it('cancels the pending frame, unlistens once, and stops updating after cleanup', async () => {
  const cleanup = await mountTitleBar();
  const onResize = tauriWindow.state.listeners[0];

  onResize();
  expect(harness.frames.size).toBe(1);

  cleanup();
  expect(harness.frames.size).toBe(0);
  expect(tauriWindow.state.unlisten).toHaveBeenCalledTimes(1);

  const updatesAfterCleanup = harness.updates.length;
  onResize();
  flushFrames();
  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(1);
  expect(harness.updates.length).toBe(updatesAfterCleanup);
});

it('ignores an initial maximize read that resolves after cleanup', async () => {
  let finish!: (value: boolean) => void;
  tauriWindow.win.isMaximized.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const cleanup = requireCleanup(renderTitleBar());
  await vi.waitFor(() =>
    expect(tauriWindow.win.isMaximized).toHaveBeenCalled(),
  );
  cleanup();
  const updates = harness.updates.length;
  finish(true);
  await tick();
  expect(harness.updates).toHaveLength(updates);
  expect(tauriWindow.win.onResized).not.toHaveBeenCalled();
});

it('does not update state when an in-flight read lands after cleanup', async () => {
  const cleanup = await mountTitleBar();
  const onResize = tauriWindow.state.listeners[0];

  const pending: Array<(value: boolean) => void> = [];
  vi.mocked(tauriWindow.win.isMaximized).mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        pending.push((value) => resolve(value));
      }),
  );

  onResize();
  flushFrames();
  expect(pending).toHaveLength(1);

  cleanup();
  const updatesAfterCleanup = harness.updates.length;
  pending[0](true);
  await tick();
  expect(harness.updates.length).toBe(updatesAfterCleanup);
});

it('unlistens when the resize listener registration lands after cleanup', async () => {
  tauriWindow.state.deferRegistration = true;
  const cleanup = requireCleanup(renderTitleBar());
  await vi.waitFor(() => {
    expect(typeof tauriWindow.state.resolveRegistration).toBe('function');
  });

  cleanup();
  expect(tauriWindow.state.unlisten).not.toHaveBeenCalled();

  tauriWindow.state.resolveRegistration?.();
  await vi.waitFor(() => {
    expect(tauriWindow.state.unlisten).toHaveBeenCalledTimes(1);
  });
});

it('keeps refreshing after a failed maximize read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const cleanup = await mountTitleBar();
  const onResize = tauriWindow.state.listeners[0];

  vi.mocked(tauriWindow.win.isMaximized).mockRejectedValueOnce(
    new Error('ipc read failed'),
  );
  onResize();
  flushFrames();
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalled();
  });

  vi.mocked(tauriWindow.win.isMaximized).mockResolvedValue(false);
  onResize();
  flushFrames();
  await vi.waitFor(() => {
    expect(lastMaximizedUpdate()).toBe(false);
  });
  expect(tauriWindow.win.isMaximized).toHaveBeenCalledTimes(3);
  cleanup();
});

it('touches no window API outside the Tauri desktop runtime', async () => {
  vi.mocked(isTauriEnvironment).mockReturnValue(false);
  renderTitleBar();
  await tick();
  expect(tauriWindow.state.listeners).toHaveLength(0);
  expect(tauriWindow.win.isMaximized).not.toHaveBeenCalled();

  vi.mocked(isTauriEnvironment).mockReturnValue(true);
  vi.mocked(isAndroidRuntime).mockReturnValue(true);
  renderTitleBar();
  await tick();
  expect(tauriWindow.state.listeners).toHaveLength(0);
  expect(tauriWindow.win.isMaximized).not.toHaveBeenCalled();
});
