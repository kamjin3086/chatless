# Android gets an embedded JavaScript runtime with SAF host bindings, not a POSIX shell

## Context

The phone already has SAF-backed directory grants, a revocable attach/detach model
and a set of task-specific Android tools (`android_directory`, documents, photos,
countdown). A general script capability would let the model compose arbitrary file
and data work without adding a tool per scenario. The two tempting shortcuts are
weak foundations:

- Running `/system/bin/sh` exposes a vendor-dependent toybox surface, cannot see
  SAF content URIs as ordinary paths, and leads toward all-files access or staging.
- Embedding Node.js, CPython or a Termux rootfs brings a second runtime, normal
  POSIX paths and an update/ABI problem; Android 10+ W^X also blocks `execve` from
  writable app data for a target-34 app.

The source review is in [Android code execution and file access](../research/notes/android-script-execution.md).

## Decision

### Runtime

Android gets one generic model-facing tool, `script__run`, backed by an embedded
QuickJS-NG engine through Rust `rquickjs` on a worker thread in the app process.
It is not a terminal and does not add `/system/bin/sh`, desktop `filesystem_*` or
shell commands to the phone. Desktop keeps its existing shell; the Rust engine
interface is kept platform-neutral, but desktop JavaScript execution is deferred
until there is a concrete cross-device script requirement.

The tool surface is registered as a separate built-in `script` extension through
the existing internal extension contribution contract: it declares the tool
group, tool definition, risk, presentation, Android availability and a lazy
adapter factory. The contribution remains static capability data and does not
own policy, grants or native execution. The Rust engine, Android bridge, adapter,
authorization and plan-mode gate stay in their existing platform/core modules,
so the extension adds no second policy or permission system.

The engine receives only explicitly injected host APIs: app-private script
workspace, the current conversation's attached Android SAF directories, an
optional network `fetch`, and clock/timezone. Photos, documents, countdown and
other Android actions remain ordinary tools and may become bindings later.
Large script output goes through the existing externalized-result path rather
than creating an unbounded tool message.

Runs belong to an active Agent run. They support timeout, manual cancellation,
memory/stack/output limits and cancellation when execution or a folder grant is
revoked. There is no background service or scheduled execution. QuickJS's
interrupt hook is not a hard kill for every built-in; pathological scripts are
tested and a separate Android process is a later option only if device evidence
requires it.

### Grants and file access

Script execution is enabled by default on a fresh install so the tool is
usable immediately; the user can disable it in settings, or restrict it to
current-conversation grants while the global switch is off. Script network
access is a separate grant, also enabled by default and independently
revocable; without it the script has no `fetch` host object.

File access reuses the already attached Android SAF roots and their existing
writable flags. Scripts get no arbitrary POSIX path and no second directory
permission list. App-private script workspace is always available for temporary
scripts and intermediate data. Revoking a root releases the existing persistable
URI permission and makes the next host call fail; turning execution/network off in
settings also cancels active jobs and requests.

Within a writable attached root, a script may perform the full supported file
operation set, including creating directories and deleting files/directories,
without a per-delete confirmation. This is a deliberate difference from the
filesystem tool's "remember directory" rule in ADR 0002: that grid describes
per-tool approval answers; this decision describes a separate script capability
whose grant plus writable root is the authority. Existing desktop filesystem
delete approval policy is unchanged.

## Consequences

- Arbitrary computation and data workflows do not require a new task-specific
  tool; file operations remain bounded by the existing SAF grant system.
- QuickJS/rquickjs adds a native build and NDK/AGP validation cost, and upstream
  interrupt coverage is a tracked reliability risk.
- No new `MANAGE_EXTERNAL_STORAGE` or raw filesystem permission is required for the
  baseline. Android shell, Node, Python, Termux, Shizuku and all-files access are
  outside this decision.
- The phone still has no POSIX tool surface; this is an extension of ADR 0006,
  recorded there as an amendment.
