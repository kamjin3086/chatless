# Android code execution and file access for a power-first local agent

Research date: 2026-12-30. Scope: a local-first Chatless Agent that should run
model-written scripts and commands, operate on granted files, approve broad
capabilities rather than every command, allow revocation, and stay maintainable
on a phone without a long-running daemon. Sources are official Android/engine
documentation, project repositories and project source checked on that date.

## Short answer

**Use an embedded JavaScript engine as the portable execution layer, and keep
shell execution as a separate backend rather than forcing every task through
it.** On Android, QuickJS embedded in the Tauri process through Rust is the
best first candidate: small C engine, no separate service, configurable memory
and stack limits, and an interrupt hook. Expose granted directories through
the existing SAF-backed directory plugin as asynchronous host functions.
Desktop keeps its existing shell for full desktop power. An Android system-shell
mode can be added later as an advanced option; do not make the Termux package
tree or a bundled Linux distribution the foundation.

This is not a security argument against a powerful app. It is the shortest path
to code execution that works with Android's actual file model and does not
depend on vendor-specific binaries or a second app.

## What Chatless already has

The Android app targets SDK 34 with minimum SDK 24
(`src-tauri/gen/android/app/build.gradle.kts`). It deliberately does not
advertise the desktop `filesystem` and `shell` servers on Android
(`src/lib/mcp/nativeTools/mobileUnsupported.ts`). Instead, Android has native
plugins for documents, photos, countdowns and SAF directories listed in
`src-tauri/src/mobile.rs`.

The directory plugin is already close to the grant model requested here:

- Authorized trees are read from Android's `persistedUriPermissions`, not from
  a parallel custom permission list (`AndroidDirectoryPlugin.kt`).
- New picks take persistent read/write permission; a folder picked earlier can
  be read without write; explicit write authorization asks Android again.
- Roots can be enabled for the Agent, detached from a conversation, or revoked,
  in which case `releasePersistableUriPermission` is called.
- The existing tool surface includes inventory, read, write, rename and move
  in an authorized tree (`src-tauri/src/mobile/android_directory.rs`). Those
  operations are the right implementation behind a script API; do not build a
  second SAF reader.

So the missing part is a **general execution engine with host bindings**, not
another list of task-specific Android tools. File permissions and native device
operations are already being separated from the model loop.

## Platform facts that shape the design

### SAF is the shareable filesystem, not a POSIX path

Android's Storage Access Framework lets the user grant a directory subtree;
`takePersistableUriPermission` keeps that grant across restarts until revoked.
Moving or deleting the document can invalidate access even after persistence.
The app should keep using content-tree URIs and check the current grant for each
operation rather than assuming a `/storage/...` path. The official docs are
linked in the sources below.

`MANAGE_EXTERNAL_STORAGE` ("all files access") is a separate special app access
that can make direct shared-storage paths usable. It is broad, app-wide, user
enabled in system settings, and Google Play restricts distribution for apps
that request it. Chatless is currently distributed as a side-loaded APK, so it
is technically an option for an explicit power mode, but it is not needed for
script code to read and write SAF-authorized folders. It also does not grant
access to other apps' private data.

### W^X blocks executing arbitrary files in app data

On Android 10 and later, apps targeting API 29 or higher cannot `execve()` files
from their writable home directory. Android says binaries should be embedded in
the APK. Termux's current workaround is still `targetSdkVersion=28`, with an
APKLF execution/packaging redesign discussed upstream; that is evidence that
embedding a full package ecosystem is not a small drop-in library. Read-only
system binaries such as `/system/bin/sh` are a different case, but the available
toybox applets and versions vary by Android release and vendor.

This favors an embedded library (QuickJS) over unpacking helper executables into
app data. It does not forbid an optional system-shell executor for short
commands: a shell script can be passed to `/system/bin/sh` without marking the
script executable, and system tools are read-only. That mode is still less
portable than an embedded engine and does not provide Python/Node packages.

### No long-running background assumption

An active Agent turn can run a bounded script while the app is in use. Android
12+ restricts starting foreground services from the background, and foreground
services have timeouts. Do not make a permanent shell daemon or a Linux
distribution the architecture. Run scripts as cancellable jobs owned by the
current Agent run; if genuinely long background jobs become a requirement,
add an explicit foreground service with notification later.

## Candidate comparison

| Option | Generality | Android file integration | Packaging / maintenance | Fit as foundation |
|---|---|---|---|---|
| **Embedded QuickJS via `rquickjs` (recommended)** | High for computation, text, JSON, file transforms; device actions via host bindings | Direct host API over the existing SAF plugin; no raw path needed | Small embeddable C engine; Android needs `bindgen` + NDK/libclang because no Android bindings ship; build support still maturing | **Best first foundation, with a build spike** |
| System `/system/bin/sh` on Android | High for CLI/text tasks on readable paths | SAF URIs are not ordinary paths; needs staging or all-files access; app-private workspace is easy | Almost no engine dependency, but tool set differs by OEM; no Python/Node; W^X limits executable data files | Good optional "power shell" backend, not sole base |
| Node.js Mobile | Very high; full Node modules and npm ecosystem | Node `fs` uses normal paths, so SAF needs a custom native module; app-private paths work | Latest release is v18.20.4 (2024-10-07), based on Node 18 (EOL 2025-04); arm64 artifact's unstripped `libnode.so` measured about 62.5 MB, with 4 KB pages; needs a C++/JNI shim and no official Rust/Tauri bridge | Optional only if npm compatibility is essential |
| Chaquopy (CPython on Android) | High, strongest for Python data/science packages | Python calls Java bridge for SAF; Rust/Tauri host capabilities need Kotlin/JNI glue | Active Gradle plugin (17.2.0, Oct 2026); docs list Python 3.10–3.15, API 24+, AGP 7.3–9.5; MIT; no direct Rust API, cooperative interruption, several MB per ABI | Optional if real Python packages are required |
| Termux / bundled Linux / proot | Maximum CLI ecosystem | Depends on shared-storage access, Termux app or copied trees | Package paths are tied to the Termux package; target SDK/W^X, process limits, large rootfs, separate updater | Not embedded foundation; optional external power connector |
| Shizuku / root | Higher system controls | Not a file/script model by itself | User must install/start another app; Shizuku setup needs repeating after reboot on non-root devices | Optional advanced connector only |
| More native task tools | Narrow per task | Good per-tool integration | Must keep enumerating scenarios; high long-term maintenance | Keep as shortcuts/bindings, not the only layer |

### Why QuickJS specifically

The official QuickJS documentation describes a small embeddable engine with
`JS_SetMemoryLimit`, `JS_SetMaxStackSize` and `JS_SetInterruptHandler` for
timeouts. `rquickjs` (0.15.0, Nov 2026) is a maintained MIT Rust binding to the
QuickJS-NG fork (v0.19.0, Dec 2026), with ES promise ↔ Rust future integration
and no built-in filesystem/web APIs:
that absence is useful because every file and network capability must be
injected deliberately.

Three cautions matter for a local Agent:

QuickJS-NG lists Android NDK 26+ as "limited testing"; rquickjs ships no
prebuilt Android bindings, so a build uses its `bindgen` feature with the NDK,
`cargo-ndk` and libclang. An open upstream rquickjs PR (Dec 2026) is fixing
Android target/API handling. Treat the Android toolchain spike as a real gate,
not a formality. The verified `bindgen` invocation for the Fedora build host,
including the exact failure it prevents, is recorded under
[Verified Android cross-build prerequisites](#verified-android-cross-build-prerequisites-bindgen).

1. **The interrupt hook is not a complete hard kill.** At research time
   QuickJS-NG had open reports that some Array built-ins and long BigInt
   operations do not consult the interrupt handler, plus an ongoing memory
   safety audit. Run scripts on a worker thread, enforce memory/stack/output
   limits, add pathological-script tests, and track the engine version. If
   guaranteed kill of runaway/corrupt scripts becomes a requirement, host the
   engine in a separate Android process or a dedicated native process; that can
   be an incremental later step, not part of the first binding.
2. **Do not run model code in Chatless's existing Tauri WebView.** The page has
   the app's origin, storage and privileged bridge. A separate embedded engine
   with an explicit host API gives a clear boundary and avoids coupling the UI
   lifetime to script execution.

## Recommended architecture

```text
model tool call
  script__run({ code, language: "javascript" })
        |
        v
Rust ScriptEngine job (worker thread, cancellation tied to the Agent run)
  QuickJS runtime, limits, stdout/result capture
        |
        +-- app-private scripts/data workspace
        +-- grantedFs: existing Android SAF directory operations
        +-- network: host fetch only when granted
        +-- device bindings: existing native capabilities (time, directory, documents, photos, ...)
        |
        v
bounded tool result -> existing large-result externalization if needed
```

### One generic tool, not scenario tools

Register one cross-platform execution server/tool (for example a `script`
server with `run`). The model writes JavaScript for arbitrary computation and
uses the injected async API for files. The API documentation injected with the
tool must be concise and discoverable; the model should not need a new tool for
"sum invoices", "convert CSV" or "rename matching files". Existing device tools
remain available and their native implementations are reused as script
bindings. A saved script/workspace library can later let frequently used
workflows become reusable local tools without new native code.

Suggested first host API surface, backed by existing implementations:

- `grantedFs.roots()` — names, aliases and writable status of the current
  conversation's attached SAF trees.
- list directory, read text in bounded chunks, write/create/append, rename,
  move within a granted tree. Use root alias plus relative name, never accept a
  raw path from the model for SAF.
- app-private `workspace` for temporary scripts and intermediate data.
- `fetch` only while network is granted; return bounded responses.
- Existing device operations exposed gradually (clock/timezone first, then
  document/photo/directory actions) rather than reproducing them in JavaScript.

Desktop can expose the same JavaScript host API over its workspace roots and
keep the existing shell tool as a separate backend. The model sees which
engines the current platform offers; unsupported engines are not advertised.

### Grants and revocation

Use capabilities already in the product rather than inventing per-command
policies:

- An execution toggle is granted once for a conversation or remembered as the
  default. Once on, code may run without per-command confirmation.
- A SAF tree is selected by the user and attached to the conversation exactly
  as today. New picks take read/write persistently; the Agent only sees roots
  enabled for it. Scripts call the same authorization checks as native tools.
- Network is a separate grant. Scripts without it have no `fetch` object, not
  a model-level instruction to avoid the network.
- Revoking a root calls the existing release-persistable-permission path and
  cancels matching running jobs. Each host call rechecks the grant, so a
  revoke during a loop stops the next read/write even without killing the JS
  thread. Turning execution or network off blocks the tool and cancels active
  jobs.
- Keep root grant state in one place: Android's persisted URI permissions plus
  the existing attached-root selection. Do not maintain a second script-only
  permission database.

This gives "approve once, then use it" without reducing the user's ability to
revoke. Per-command allowlists and approval popups are unnecessary for the
JavaScript binding model because capabilities are injected objects.

### The honest shell trade-off

A raw shell process runs with the app UID and OS-enforced access, not with the
script binding's narrower object set. It can read Chatless's own app-private
state unless the runtime isolates it, and on Android direct shared-storage paths
need either SAF staging or all-files access. That is why shell is useful as an
explicit optional backend: approve broad shell capability once, let it use the
app's readable paths, and revoke by terminating the process and disabling the
tool. It cannot offer the same per-directory injection as the embedded engine.
Do not promise filesystem confinement for an arbitrary shell without an OS
sandbox; that would require a separate design, not a flag.

For a user who wants maximum power, a later Android "power mode" can offer
short `/system/bin/sh` commands in an app-private staging workspace, optionally
with the system all-files toggle. It should not replace `script__run` as the
portable foundation because its commands are vendor-dependent and it does not
provide modern language packages.

## Why this avoids enumerating every scenario

The bounded primitives are execution, computation, file operations, network and
device actions. Scenarios are compositions written by the model. New data
workflows need no product change; a new device action only needs one native
binding, exposed once to both native tools and scripts. The maintenance cost
shifts from dozens of task adapters to one engine with a small, tested host API.
This matches how general coding agents expose a workspace with command and file
operations while keeping policy separate; OpenHands' workspace contract, for
example, separates `execute_command`, file reads/writes and transport (local
subprocess vs remote container), and OpenCode exposes a general bash tool with
allow/deny/ask policy rather than a task-specific tool per intent.

## Suggested implementation spike

Before committing to the full feature, build a bounded prototype on an Android
device in an isolated worktree:

1. Compile `rquickjs`/QuickJS for `aarch64-linux-android` through the existing
   Tauri NDK toolchain (including `bindgen`/libclang); record APK size delta and
   any NDK/AGP issues. The upstream QuickJS "210 KiB of x86 code" figure is not
   an Android measurement. Keep engine initialization lazy.
2. Register a native `script__run` test tool that executes a string in a worker
   thread with memory, stack, wall-time, output-size and cancellation limits.
   Test ordinary scripts, infinite loops, huge arrays, large strings, BigInt
   work and cancellation; record any QuickJS-NG interrupt gaps instead of
   assuming a timeout is a hard kill.
3. Expose read/list/write on one current SAF root and an app-private workspace.
   Verify Unicode, binary/text boundaries, stale documents, nested folders,
   write-permission behavior and revoke during a running script.
4. Measure a real phone for UI responsiveness, memory, time to first run and
   APK size. Repeat the principal checks on desktop. No local model is needed
   for these engine tests.

If the prototype passes, implement the grant UI, host API and persistent script
library. Defer Node/Python, Termux integration, Shizuku, all-files access and a
separate engine process until a concrete workload justifies them.

## Verified Android cross-build prerequisites (bindgen)

Verified 2026-12-31 on the Fedora 44 build host: NDK 27.0.12077973,
`rquickjs-sys` 0.15.0 with the `bindgen` feature, host `clang-libs` 22.1.8
(`/usr/lib64/libclang.so.22.1`), rustup toolchain with the
`aarch64-linux-android` target installed.

**The failure without the environment variable.** `cargo ndk` (via `tauri
android build`) sets `CC`/`AR`/`RANLIB`/linker to the NDK toolchain, but it
does not set `BINDGEN_EXTRA_CLANG_ARGS`, and rquickjs's build script adds no
sysroot or target flags for Android. bindgen then runs the host libclang with
neither: libclang loaded as a library has an empty `InstalledDir`, so clang
cannot derive its resource directory (the builtin headers such as
`stdbool.h`), and without a sysroot the NDK target headers are invisible. The
build dies in `rquickjs-sys`'s build script with
`fatal error: 'stdbool.h' file not found` / "Unable to generate bindings" -
which reads like a missing package, not a missing flag. Host (`x86_64`) builds
never hit this: rquickjs ships bundled x86_64 bindings and does not run
bindgen.

**The fix.** Export three clang arguments before the Android build; all three
are required:

- `--target=aarch64-linux-android24` - pins NDK API 24, matching the
  `aarch64-linux-android24-clang` driver `cargo-ndk` sets as `CC`. bindgen's
  default, taken from cargo's `TARGET`, has no API suffix. The x86_64 emulator
  build needs `x86_64-linux-android24` instead (no Android bindings are
  bundled for any target).
- `--sysroot=$NDK/toolchains/llvm/prebuilt/linux-x86_64/sysroot` - the NDK
  target headers.
- `-resource-dir=<clang resource dir>` - the builtin headers. Pass the parent
  directory: clang appends `include` itself, so pointing this at an
  `.../include` directory fails with the same missing-header error.

libclang itself needs no configuration on this host: clang-sys finds the
system `/usr/lib64/libclang.so.22.1` from the `clang-libs` package. On a host
where detection fails, set `LIBCLANG_PATH` to the directory containing
`libclang.so`.

**Deriving the resource dir without brittle absolute paths.** Where the clang
driver is on PATH, `clang -print-resource-dir` prints it. Host quirk on this
Fedora machine: only `clang-libs` is installed, there is no driver binary, and
that command is unavailable - the directory is `/usr/lib/clang/<major>` and can
be globbed (`ls -d /usr/lib/clang/*/`); the version number moves with clang
upgrades, so derive it rather than hardcoding `22`. The portable alternative,
verified here, is the resource dir the NDK ships next to the sysroot
(`<NDK>/toolchains/llvm/prebuilt/linux-x86_64/lib/clang/18` for r27), which
keeps the whole flag set derived from `$NDK` - a path the build already
requires. Nothing host-specific belongs in repo build scripts; the host tooling
outside the repo (`chatless-android-apk`) supplies `JAVA_HOME`/`ANDROID_HOME`/
`NDK_HOME` and runs `pnpm tauri android build`.

Exact working command (device build; the export must happen in the same shell
as the build, and `~/.cargo/bin` must precede `/usr/bin` on PATH per the
Android build notes in `AGENTS.md`):

```bash
NDK="${NDK_HOME:-$HOME/Android/Sdk/ndk/27.0.12077973}"
export BINDGEN_EXTRA_CLANG_ARGS="--target=aarch64-linux-android24 \
--sysroot=$NDK/toolchains/llvm/prebuilt/linux-x86_64/sysroot \
-resource-dir=$NDK/toolchains/llvm/prebuilt/linux-x86_64/lib/clang/18"
chatless-android-apk device
```

The Cargo comment on the `rquickjs` dependency in `src-tauri/Cargo.toml` points
here; keep the two in sync when either changes.

## Primary sources

- Android Storage Access Framework and directory trees:
  <https://developer.android.com/training/data-storage/shared/documents-files>
- Android ContentResolver (`releasePersistableUriPermission`):
  <https://developer.android.com/reference/android/content/ContentResolver>
- Android 10 execute-permission / W^X change:
  <https://developer.android.com/about/versions/10/behavior-changes-10>
- Android all-files access (`MANAGE_EXTERNAL_STORAGE`):
  <https://developer.android.com/training/data-storage/manage-all-files>
- Android foreground-service launch restrictions:
  <https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start>
- QuickJS official documentation (memory, stack, interrupt):
  <https://bellard.org/quickjs/quickjs.html>
- QuickJS-NG and active interrupt-handler reports:
  <https://github.com/quickjs-ng/quickjs/issues/1753>,
  <https://github.com/quickjs-ng/quickjs/issues/2029>,
  <https://github.com/quickjs-ng/quickjs/issues/1902>
- `rquickjs` Rust bindings (including Android build issue #600 and PR #834):
  <https://github.com/DelSkayn/rquickjs>,
  <https://github.com/DelSkayn/rquickjs/issues/600>,
  <https://github.com/DelSkayn/rquickjs/pull/834>
- QuickJS-NG supported platforms (Android NDK 26+, limited testing):
  <https://quickjs-ng.github.io/quickjs/supported_platforms>
- Node.js Mobile:
  <https://github.com/nodejs-mobile/nodejs-mobile>
- Chaquopy versions and licensing:
  <https://chaquo.com/chaquopy/doc/current/versions.html>,
  <https://chaquo.com/chaquopy/license/>
- Termux execution environment and package/path constraints:
  <https://github.com/termux/termux-packages/wiki/Termux-execution-environment>
- Termux app W^X workaround (`targetSdkVersion=28`):
  <https://github.com/termux/termux-app/blob/master/gradle.properties>
- OpenHands workspace execution/file contract:
  <https://docs.openhands.dev/sdk/arch/workspace>
- OpenCode tool permission model:
  <https://opencode.ai/docs/permissions/>
- Shizuku introduction and setup:
  <https://shizuku.rikka.app/introduction/>,
  <https://shizuku.rikka.app/guide/setup/>
