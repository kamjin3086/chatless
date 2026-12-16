# Tauri window pitfalls (macOS, learned the hard way in 0.7.0/0.7.1)

Three separate bugs in this release all came from touching the window from the
wrong place. Each one looked like "the app hangs" and none of them failed a
build, a type check, or a smoke test.

## 1. Never call a Tauri window accessor from `on_window_event`

`is_maximized`, `is_fullscreen`, `ns_window`, `is_decorated`, `is_minimized`, ...
post a message to Tauri's event loop and block until the reply arrives. A window
event callback *is* that event loop, so the reply can never be delivered: the
callback spins forever, the main thread never returns to `nextEventMatchingMask`,
the app pegs a core, and the frontend's IPC never completes, so the UI sits on
its first loading state forever.

On macOS ask AppKit directly instead (`isZoomed`, `NSWindowStyleMaskFullScreen`),
and hold the `NSWindow` pointer captured once in `setup` (see
`src-tauri/src/macos_window.rs`, `NS_WINDOW`).

A held pointer is only valid while the window lives, and this path is exactly the one that
cannot ask whether it still does. So the `Destroyed` handler in `src-tauri/src/lib.rs` clears
the cache (`forget_window`); without that, a resize delivered after the window is gone sends
messages to a released `NSWindow` - the same class of bug that passes every build.

## 2. Never query the window from inside a resize handler

`window.onResized(() => window.isMaximized())` looks harmless but was a feedback
loop on macOS: AppKit recomputes the zoom state while the resize is still being
delivered, and the query makes it emit another resize. Historical macOS
measurement (0.7.x): **2101 resize events in 6 seconds**, a pinned core, and a
window that could not be closed, resized or clicked (moving it still worked,
because the window server moves windows without the app). tao even carries an
`is_checking_zoomed_in` flag for this. That 2101 figure is a historical macOS
measurement; no test reproduces it.

What `945e794` actually did: the loop was cut on the Rust side - `macos_window.rs`
stopped making Tauri calls from the event path (pitfall 1) - and the one JS
listener that was deferred is gone with it (`appCleanup.ts` used to debounce a
minimize-to-tray resize query by 200 ms; that preference no longer exists, so
grep finds no `onResized` there today).

The remaining JS listener was `src/components/layout/WindowTitleBar.tsx`, which
used to call `isMaximized()` directly inside `onResized`. It now defers resize-triggered
reads to an animation frame (#252): one read at a time, events inside a frame
coalesce, and a move during a running read costs exactly one trailing refresh.
Its regression test
(`src/components/layout/__tests__/WindowTitleBar.resize.test.ts`) drives the real
listener with 2101 synthetic events in one burst. Excluding initialization,
`isMaximized` calls fell from 2101 to 1. This is a deterministic test, not a
macOS measurement: whether the current tao/AppKit still storms has not been
re-measured, and native macOS acceptance for this fix is still open. The guard
for the native side of this class of bug remains the resize check in
`scripts/verify-app-startup.sh` below, not the prose here.

## 3. A restored "hidden" state produces an invisible app

`tauri-plugin-window-state` restores a saved `visible: false` regardless of the
configured `StateFlags`, so hiding the window to the tray and quitting left a
later launch running with no window at all. Both halves are in `src-tauri/src/lib.rs`:
the window is shown explicitly at start-up, and `persisted_window_state_flags()`
saves SIZE / POSITION / MAXIMIZED ... without `VISIBLE`.

## Client-side exceptions in dev

Before reloading a failed window, copy the first `[dev-client-failure]` line from the
Tauri dev terminal or the app's `logs.log` (Linux: `$XDG_DATA_HOME/com.kamjin.chatless/logs`,
defaulting to `~/.local/share`; the three-platform table is in `docs/llm-troubleshooting.md`).
`src/lib/dev/reportClientFailure.ts` reports once per page load, development builds only,
including errors caught by Chatless's route and shell boundaries, and writes them at error
level so they survive the log file's level limit. The line carries `kind`, a known route
(`src/lib/dev/clientFailure.ts` keeps an allowlist and prints `[other]` for anything else),
an error name from a fixed set, and up to six bundle positions - deliberately no message
text, no eval frames and no query strings, since those carry user and provider data.
The rest of the log is not sanitized by this reporter; do not share the whole file.

Check `agent-browser` compatibility with `pi-agent-browser-doctor` before a UI verification
batch. If unavailable, use an isolated browser/WebKit profile to verify routing, and keep the
actual Tauri window's diagnostic separate. A fresh browser succeeding does not explain a
crash seen in the existing desktop window. For an isolated dev server on another port,
point `next.config.ts`'s dev `assetPrefix` at that port in the scratch checkout as well;
HTTP 200 on the page is not proof that its JavaScript loaded from the same server.

To smoke-test capture, open a fresh dev page and run
`setTimeout(() => { throw new TypeError('recovery smoke marker'); }, 0)` in DevTools.
Expect one `[dev-client-failure]` line with the current route and `TypeError`, but no marker
text. Throw a second error without reloading and check that it does not emit a second line.
This checks capture, not native close IPC. To verify recovery separately, throw from the
custom title-bar component in a scratch checkout, then remove the throw before using Reload.

## Checking this class of bug

`scripts/verify-app-startup.sh` starts the built app and asserts that
initialisation *finishes* (MCP servers connect) and that CPU stays low at idle
**and after a window resize** - the last part is the one that catches the
resize-loop above. It needs Accessibility permission for the terminal; without
it the resize checks report SKIP instead of PASS - and SKIP does not change the exit code: the
script ends with `[ "$fail" = "0" ]`, so a run that checked nothing about windows still exits 0.
Nothing runs it in CI either; it is a manual gate, and it only means something with accessibility
permission granted.
