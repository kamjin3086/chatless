# Android embedded script runtime development plan

> **For agentic workers:** Read `docs/adr/0007-android-embedded-script-runtime.md`,
> `docs/adr/0006-android-has-no-posix-tool-surface.md` and the
> [research note](../../research/notes/android-script-execution.md) before starting.
> Use test-first steps. Track progress with the checkboxes below.

**Goal:** Give the Android Chatless Agent one general-purpose embedded JavaScript
runtime with revocable execution/network grants and host bindings over the
existing SAF directory system, so model-written scripts can do arbitrary data and
file work without adding task-specific tools or adding a POSIX shell.

**Architecture:** Rust embeds QuickJS-NG through `rquickjs` in a cancellable worker
thread inside the app process. A single model tool, `script__run`, routes through
the existing tool pipeline to a Tauri command. QuickJS receives only injected
host APIs: app-private script workspace, attached SAF directory operations,
optional network `fetch`, and clock/timezone. The model and host engine know
nothing about desktop `fs`/`shell` commands or normal Android app-private data.

**Tech stack:** Rust/Tauri v2, `rquickjs`/QuickJS-NG, Kotlin Android SAF plugin,
TypeScript native-tool contribution, Vitest, Android NDK. No new database
migration, no new Android manifest permission, no local model calls.

## Settled decisions

- **Runtime:** embedded JavaScript only on Android in v1. Desktop keeps its
  existing shell; the Rust engine interface remains platform-neutral but desktop
  JS is out of scope.
- **No Shell/Node/Python/Termux in v1:** `/system/bin/sh`, all-files access,
  bundled interpreters and a background service are deferred. Android still has
  no POSIX tool surface (ADR-0006 amendment).
- **Tool surface:** one generic `script__run` tool registered as a separate
  built-in `script` internal extension (static contribution data, lazy adapter
  factory, Android availability), with policy, grants and native execution
  remaining in core/platform modules. No script editor, script catalog UI,
  marketplace or per-task tools. An app-private workspace can hold temporary
  scripts/intermediate data.
- **Host APIs in v1:** attached SAF files, app-private workspace, optional
  network, clock/timezone. Device plugins (photos, documents, countdown) stay
  ordinary tools and are not script bindings yet.
- **Grants:** script execution is on by default for immediate use and can be
  disabled or restricted per conversation in settings; network is a separate
  grant, also on by default and independently revocable. Once enabled, no
  per-command confirmation. Revocation
  cancels running jobs and blocks future calls.
- **Files:** scripts see only the conversation's attached SAF roots and their
  existing writable flag; there is no second file-permission database. Within a
  writable root scripts may create directories and delete files/directories
  without a per-delete prompt (ADR-0007; distinct from ADR-0002's filesystem
  `always` grid).
- **Lifecycle/isolation:** run inside the app process on a worker thread with
  memory, stack, time and output limits and interrupt-based cancellation. Run
  only during an active Agent run; no background service or scheduling. A
  separate Android process is a later option only if device tests require it.

## Baseline and constraints

- Current Android target is SDK 34, min SDK 24
  (`src-tauri/gen/android/app/build.gradle.kts`).
- `src-tauri/src/mobile.rs` registers mobile plugins only; desktop
  `filesystem_*`, shell commands and stdio MCP are not part of the Android
  build. `src/lib/mcp/nativeTools/mobileUnsupported.ts` is the single
  catalog/pipeline guard for that split.
- `AndroidDirectoryPlugin.kt` already owns persisted SAF tree grants and
  revocation; `src-tauri/src/mobile/android_directory.rs` exposes inventory,
  read, write, rename, move and write authorization. Reuse these paths.
- Desktop-only filesystem deletion policy and ADR-0002 approval grid stay
  unchanged. Do not widen default permissions, add dependencies unrelated to the
  engine, or modify host/user files in tests.
- All tests use synthetic strings and a fake/conversation-local SAF workspace;
  never log real user content, credentials or script source.
- Do not call local or paid models for engine tests. No commits, push, tag or
  APK release unless the user explicitly asks.

## Tasks

- [ ] **Task 1 — Validate the Android build path (gate).**
  In an isolated worktree, compile a minimal `rquickjs`/QuickJS-NG engine for
  `aarch64-linux-android` using the existing Tauri NDK toolchain, including
  `bindgen`/libclang if needed. Record the exact dependency version, build
  command, APK size delta and any AGP/NDK/ABI changes. Run a native smoke test
  through the Android debug build if practical. Acceptance: a reproducible
  command proves the engine can be built and invoked on Android without adding a
  shell. If it fails, stop and report the exact upstream/toolchain blocker
  before changing the architecture; do not silently substitute Node/Termux.

  > **Verified build prerequisite (2026-12-31):** the Android cross-build needs
  > `BINDGEN_EXTRA_CLANG_ARGS` (target + NDK sysroot + clang resource dir) on
  > top of what `cargo-ndk` sets; without it the build dies with a misleading
  > missing-headers error. The exact working command, the failure it prevents
  > and the portable derivation of the resource dir are recorded in the
  > [research note](../../research/notes/android-script-execution.md#verified-android-cross-build-prerequisites-bindgen).
  > The on-device smoke test of this task is still open.

- [ ] **Task 2 — Rust script engine core and reliability limits.**
  Add a platform-neutral Rust script runtime module with a worker-run QuickJS
  runtime. Define a single runner contract for input
  code plus context, stdout/diagnostics, JSON-safe result/error and cancellation.
  Enforce configurable memory, stack, wall-time and output limits; use a
  cancellation token/atomic flag and QuickJS interrupt handler. Keep the
  interrupt limitation documented: some QuickJS built-ins/large BigInt work may
  not return promptly. Add Rust/unit tests for normal results, promises,
  `console.log`, syntax/runtime errors, thrown values, timeout, memory/stack
  exhaustion, output cap and cancellation. Run scripts off the Tauri main thread.
  Acceptance: tests prove ordinary scripts and each limit behave deterministically;
  no test hangs.

- [ ] **Task 3 — SAF file host APIs and app-private workspace.**
  Extend the existing Android directory plugin with create-directory and delete
  operations (plus any missing move/write details) under the same tree-URI and
  writable-grant checks; reject read-only roots and malformed/foreign paths.
  Add a host bridge that exposes Promise-based operations to QuickJS for roots,
  directory listing, bounded text read, create/append/overwrite, rename, move,
  mkdir and delete. Expose an app-private script workspace using Rust app-data
  paths; it never appears as an Android attached folder. Recheck the root grant
  on each host call so a revocation during a script stops its next operation.
  Add contract tests for root/write authorization, Unicode names, nested paths,
  stale/revoked roots, binary/text boundaries and delete/mkdir behavior; add
  device smoke steps for actual SAF. Acceptance: a script can read, transform,
  create and delete inside one writable attached root and cannot touch another
  conversation's root or a read-only root.

- [ ] **Task 4 — Network and clock host APIs.**
  Inject `fetch` only when script network authorization is present; implement
  bounded HTTP(S) requests through the existing Rust HTTP facility, with
  configurable timeout/response cap, cancellation on stop/revoke and no
  automatic credentials from Chatless provider settings. Inject `clock.now()` /
  timezone data from the device with local time, weekday, IANA zone, UTC offset
  and Unix milliseconds; include the binding in the model-facing tool docs so
  "what time is it" can be answered by a script instead of guessing from the
  date-only prompt. Add tests proving no `fetch` object without the grant,
  revoke during an in-flight request, response/output caps, clock fields and
  timezone boundaries. Acceptance: offline scripts run with no network object;
  granted local fetch works against a test server; clock returns device-local
  values.

- [ ] **Task 5 — Register the `script` internal extension and preserve plan mode.**
  Add a separate built-in `script` extension through the existing contribution
  contract: tool group/server `script`, tool `run` (`script__run`), schema that
  accepts only the JavaScript source string (runner context comes from the
  adapter), tool docs listing injected host APIs, presentation, Android
  availability and a lazy `loadAdapter` factory for `ScriptAdapter`. Keep the
  contribution data-only: the adapter, Rust engine, Tauri commands, grants and
  plan-mode policy stay in platform/core modules. Register the tool in the
  static builtin assembly and add its conservative `unknown` risk entry in
  `src/lib/mcp/pipeline/policy/toolRisk.ts` so plan mode cannot run arbitrary
  code; do not add it to core `TOOL_GROUPS` or desktop static adapters. Extend
  contribution/registry consistency, mobile tool-set, risk-table and
  adapter-contract tests. Acceptance: the model sees one generic script tool on
  Android through the internal extension, none of desktop `fs`/`shell` returns,
  formatting is bounded, and plan mode blocks it with the existing explanation.

- [ ] **Task 6 — Grants, minimal settings UI and revocation wiring.**
  Extend the access policy/persisted authorization keys with separate
  `script` and `script_network` scopes. Default both on; allow disabling or
  conversation-scoped grant and a persistent global grant via the existing
  approval/settings mechanisms. Once granted, `script__run` dispatches without
  per-command prompts; a first unauthenticated call may ask once with only the
  supported grant choices. Add a minimal settings control (no script editor
  or catalog) for global execution/network and reuse existing conversation
  grant controls for per-conversation revocation. When execution, network or a
  root grant is turned off, invoke the Rust job cancellation path for matching
  jobs, reject new host calls and make subsequent `script__run` calls fail
  clearly. Extend `AndroidDirectoryPlugin.revokeRoot`/host lifecycle tests and
  access-policy tests for default-on/disable, session vs global, network independence
  and revocation. Acceptance: grant/revoke is testable without a model; an
  in-flight script stops or fails its next host call after revoke.

- [ ] **Task 7 — Agent lifecycle, result bounds and error integration.**
  Wire the Tauri command to an active run scope (conversation/assistant
  message/run), cancel jobs on Agent stop/abort and on script grant revocation,
  and clean up worker state on completion. Return bounded script output and
  diagnostics through the normal tool result path; large outputs reuse the
  existing `externalizeLargeToolResult` attachment behavior. Ensure failed
  scripts are reported as tool failures, not silently retried, and that the task
  ledger records the call state without copying script source or output bodies.
  Add end-to-end adapter/pipeline/runner tests for cancellation, timeout,
  large-output externalization, no retry, task-ledger state and no script state
  leaking into an unrelated conversation/run. Acceptance: traces in tests cover
  stop, timeout, revoke, error and success without changing existing
  compaction/tool-result recovery behavior.

- [ ] **Task 8 — Verification and device acceptance.**
  Run Rust tests, targeted Vitest suites, `pnpm verify:fast`, `git diff --check`
  and an Android debug build in an isolated worktree. On a real Android device
  (when available), run synthetic smoke scripts for: clock/timezone query; list,
  read, write, transform, mkdir, rename, move and delete in an attached writable
  folder; read-only root rejection; Unicode names; invalid path/root denial;
  network absent vs granted; cancellation/revoke during a loop; large output;
  app/process restart preserving the Android URI permission while script
  authorization obeys its own scope. Record any gap (device unavailable, NDK
  issue, QuickJS timeout limitation) explicitly. Acceptance: automated gates
  pass and device results are recorded; unsupported devices/build gaps are not
  claimed as verified.

## Out of scope for this plan

Desktop JavaScript host API, Android system Shell, Node.js/Chaquopy, Termux or
bundled Linux, Shizuku/root, all-files access (`MANAGE_EXTERNAL_STORAGE`),
background/foreground-service jobs, script editor/catalog/marketplace UI,
binding photos/documents/countdown into scripts, and automatic permission
expansion. Revisit only with a concrete workload and a new decision record.

## Verification matrix

| Area | Deterministic coverage | Real device check |
|---|---|---|
| QuickJS build and engine | `cargo test` / Rust unit tests, Android debug build | launch smoke script |
| SAF file API | plugin/adapter mocks, authorization and path tests | attached folder CRUD/delete/Unicode |
| Grants and revoke | access-policy/store/pipeline tests | toggle settings and revoke mid-run |
| Network | mock fetch/grant tests | denied vs allowed request |
| Clock/timezone | unit tests around boundaries | device-local clock |
| Agent integration | pipeline/runner/ledger tests | stop and timeout |
| Output bounds | large-output attachment test | large result card |
