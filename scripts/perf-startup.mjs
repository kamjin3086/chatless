/**
 * pnpm perf:startup - the Linux startup visibility probe (issue #170).
 *
 * Launches the built app inside a throwaway session (dbus-run-session plus
 * xvfb-run, X11 forced) with a fresh empty profile, polls xdotool for the
 * first window owned by the launched process whose title is exactly Chatless
 * and that is mapped visible, and prints one JSON line: the milliseconds from
 * process launch to first observed visibility, plus the poll resolution.
 *
 * This is an X11 visibility probe under Xvfb. It is not a first-paint
 * measurement, not a UI-ready signal, and it does not instrument the
 * webview. A fresh profile is not cold caches. The reader-facing write-up
 * lives in docs/agents/maintenance.md under "Information access".
 *
 * Exit codes: 0 success; 1 measurement failed (no visible window in time, the
 * app exited early, or the probe session timed out); 2 refused (not Linux,
 * bad arguments, or the internal probe mode invoked outside its wrapper);
 * 3 a prerequisite is missing (the executable or a required tool).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Tools the wrapper chain and the probe itself need on PATH. */
export const REQUIRED_TOOLS = [
  'dbus-run-session',
  'xvfb-run',
  'Xvfb',
  'dbus-daemon',
  'xdotool',
  'xauth',
  'mcookie',
];

/** The window title the app is built with (src-tauri/tauri.conf.json). */
export const WINDOW_TITLE_PATTERN = '^Chatless$';

/** Poll resolution of the xdotool search, in milliseconds. */
export const POLL_INTERVAL_MS = 100;

/** How long the inner probe waits for a visible window before failing. */
export const RUN_TIMEOUT_MS = 60_000;

/** How long the outer script lets the whole wrapper chain run before killing it. */
export const WRAPPER_TIMEOUT_MS = 90_000;

const DEFAULT_EXECUTABLE = path.join(
  'src-tauri',
  'target',
  'release',
  'chatless',
);

/** Appended to the JSON report so the number is never read as something it is not. */
const REPORT_NOTE =
  'process launch to first observed visible window under Xvfb (X11 visibility only - not first paint, not UI-ready)';

/** Environment variables the wrapper chain keeps from the caller's environment. */
const WRAPPER_KEEP = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE'];

/** Environment variables the inner probe passes through to xdotool. */
const SEARCH_KEEP = ['PATH', 'DISPLAY', 'XAUTHORITY'];

/** Profile directories that must all sit inside the probe runtime root. */
const INNER_DIR_VARS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
];

const HELP = `perf:startup - Linux-only startup visibility probe for the built app.

Usage: pnpm perf:startup [path/to/executable]

Launches the executable in a throwaway session (dbus-run-session + xvfb-run,
X11 forced) with a fresh empty profile, then polls xdotool for the first
visible window owned by the launched process and titled exactly Chatless.
Prints one JSON line with the milliseconds from process launch to first
observed visibility and the poll resolution.

The default executable is the release build under src-tauri/target/release;
pass a path to measure another one. Required tools on PATH: dbus-run-session,
dbus-daemon, xvfb-run, Xvfb, xdotool, xauth, mcookie.

Read the number as an X11 visibility probe under Xvfb and nothing more: not
first paint, not UI-ready, and it does not instrument the webview. A fresh
profile is not cold caches. See docs/agents/maintenance.md.

Exit codes: 0 ok, 1 measurement failed, 2 refused, 3 prerequisite missing.
`;

/** A probe failure carrying the exit code main should report. */
class ProbeError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** The directory layout of one probe run, all of it under a single root. */
export function probeDirs(root) {
  return {
    root,
    tmp: path.join(root, 'tmp'),
    home: path.join(root, 'home'),
    config: path.join(root, 'config'),
    data: path.join(root, 'data'),
    cache: path.join(root, 'cache'),
    state: path.join(root, 'state'),
    runtime: path.join(root, 'runtime'),
  };
}

/** Creates the fresh profile directories; owner-only, whatever the umask says. */
export function createProbeLayout(root) {
  const dirs = probeDirs(root);
  for (const dir of Object.values(dirs)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
  }
  // A normal session bus activates desktop portals and GVfs, whose FUSE
  // mounts can outlive the measured process. No service directories here.
  fs.writeFileSync(
    path.join(root, 'session.conf'),
    `<busconfig>
    <type>session</type>
    <listen>unix:tmpdir=/tmp</listen>
    <auth>EXTERNAL</auth>
    <policy context="default">
      <allow user="${process.getuid?.() ?? 0}"/>
      <allow own="*"/><allow send_destination="*"/><allow receive_sender="*"/>
    </policy>
  </busconfig>`,
  );
  return dirs;
}

/** Removes the whole probe tree; safe to call twice. */
export function removeProbeLayout(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

/** Keeps only the named variables from a source environment. */
function pickFrom(source, names) {
  const kept = {};
  for (const name of names) {
    if (source[name] !== undefined) {
      kept[name] = source[name];
    }
  }
  return kept;
}

/** True when target sits strictly inside root. */
function isUnder(root, target) {
  const relative = path.relative(root, target);
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

export function parseArgs(argv) {
  let help = false;
  let inner = false;
  let executable = null;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--inner') {
      inner = true;
      continue;
    }
    if (arg.startsWith('-')) {
      return {
        help: false,
        inner: false,
        executable: null,
        error: `unknown argument: ${arg}`,
      };
    }
    if (executable !== null) {
      return {
        help: false,
        inner: false,
        executable: null,
        error: 'only one executable path may be given',
      };
    }
    executable = arg;
  }
  if (help) {
    return { help: true, inner: false, executable: null, error: null };
  }
  if (inner && executable !== null) {
    return {
      help: false,
      inner: true,
      executable: null,
      error: 'the internal probe mode takes no executable path',
    };
  }
  return { help, inner, executable, error: null };
}

/** Resolves the executable to measure: the default release build, or an explicit path. */
export function resolveExecutable(argument, repoRoot) {
  const candidate = argument
    ? path.resolve(argument)
    : path.join(repoRoot, DEFAULT_EXECUTABLE);
  if (!isExecutableFile(candidate)) {
    return {
      ok: false,
      reason: `no executable at ${argument ?? DEFAULT_EXECUTABLE}`,
    };
  }
  return { ok: true, path: candidate };
}

function isExecutableFile(candidate) {
  try {
    const stat = fs.statSync(candidate, { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      return false;
    }
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Every required tool that is not an executable file on the given PATH string. */
export function findMissingTools(searchPath = process.env.PATH ?? '') {
  const dirs = searchPath.split(path.delimiter).filter(Boolean);
  return REQUIRED_TOOLS.filter(
    (tool) => !dirs.some((dir) => isExecutableFile(path.join(dir, tool))),
  );
}

/** The exact xdotool argv: every condition must hold, visible windows of one pid only. */
export function buildSearchArgs(pid) {
  return [
    'search',
    '--all',
    '--pid',
    String(pid),
    '--onlyvisible',
    '--name',
    WINDOW_TITLE_PATTERN,
  ];
}

/** Counts the window ids xdotool printed; empty output is no match. */
export function parseSearchOutput(text) {
  return text.split('\n').filter((line) => line.trim() !== '').length;
}

/**
 * Polls until a visible window of pid shows up. The clock, the sleep and the
 * search are parameters so tests can drive the loop deterministically.
 */
export async function pollUntilVisible({
  pid,
  search,
  isChildAlive,
  timeoutMs,
  intervalMs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => performance.now(),
  start = now(),
}) {
  for (;;) {
    if (!isChildAlive()) {
      throw new ProbeError('the app exited before its window was observed', 1);
    }
    if (search(pid) > 0) {
      return {
        msToFirstObservedVisible: Math.round(now() - start),
        pollIntervalMs: intervalMs,
      };
    }
    if (now() - start >= timeoutMs) {
      throw new ProbeError(
        `no visible window for pid ${pid} within ${timeoutMs} ms`,
        1,
      );
    }
    await sleep(intervalMs);
  }
}

/**
 * The environment the app itself runs with: the wrapper-provided session
 * variables plus a fresh profile rooted at the runtime directory. Wayland,
 * the desktop hint and everything else the caller happens to carry are left
 * behind; the sentinels never reach the app because this is a whitelist.
 */
export function buildProbeEnv({ runtimeRoot, base }) {
  const dirs = probeDirs(runtimeRoot);
  return {
    ...pickFrom(base, [
      'PATH',
      'DISPLAY',
      'XAUTHORITY',
      'DBUS_SESSION_BUS_ADDRESS',
      'TMPDIR',
      'LANG',
      'LC_ALL',
      'LC_CTYPE',
    ]),
    HOME: dirs.home,
    XDG_CONFIG_HOME: dirs.config,
    XDG_DATA_HOME: dirs.data,
    XDG_CACHE_HOME: dirs.cache,
    XDG_STATE_HOME: dirs.state,
    XDG_RUNTIME_DIR: dirs.runtime,
    GDK_BACKEND: 'x11',
  };
}

/**
 * The environment the wrapper chain (dbus-run-session, xvfb-run, the inner
 * probe) runs with: no user display, no user bus, no user X authority, no
 * wayland - the wrappers create their own session - plus the sentinels the
 * inner probe validates against.
 */
export function buildWrapperEnv({ dirs, base, executable }) {
  return {
    ...buildProbeEnv({
      runtimeRoot: dirs.root,
      base: pickFrom(base, WRAPPER_KEEP),
    }),
    PERF_STARTUP_INNER: '1',
    PERF_STARTUP_RUNTIME: dirs.root,
    PERF_STARTUP_BIN: executable,
    TMPDIR: dirs.tmp,
  };
}

/**
 * The wrapper command as an argv array - never a shell string. dbus-run-session
 * creates a private session bus; xvfb-run -a picks a free display and its
 * default server args keep TCP listening off (-nolisten tcp).
 */
export function buildWrapperCommand({ nodePath, scriptPath, configFile }) {
  return [
    'dbus-run-session',
    `--config-file=${configFile}`,
    '--',
    'xvfb-run',
    '-a',
    '--',
    nodePath,
    scriptPath,
    '--inner',
  ];
}

/**
 * The internal probe mode only runs inside its wrapper. Everything it is
 * allowed to touch must sit inside the runtime root the wrapper created, so an
 * accidental direct invocation - with the caller's real profile still in the
 * environment - is refused instead of launching the app against it.
 */
export function checkInnerInvocation(env) {
  if (env.PERF_STARTUP_INNER !== '1') {
    return {
      ok: false,
      reason:
        'the internal probe mode only runs inside its wrapper (dbus-run-session + xvfb-run)',
    };
  }
  const runtime = env.PERF_STARTUP_RUNTIME;
  const bin = env.PERF_STARTUP_BIN;
  if (!runtime || !path.isAbsolute(runtime)) {
    return {
      ok: false,
      reason: 'the probe runtime directory is missing or not absolute',
    };
  }
  if (!bin || !path.isAbsolute(bin)) {
    return {
      ok: false,
      reason: 'the probe executable is missing or not absolute',
    };
  }
  for (const name of INNER_DIR_VARS) {
    const value = env[name];
    if (!value || !path.isAbsolute(value) || !isUnder(runtime, value)) {
      return {
        ok: false,
        reason: `${name} does not point inside the probe runtime directory`,
      };
    }
  }
  return { ok: true };
}

/** Kills the child's whole process group - nothing else on the machine. */
export function terminateProbeGroup(child, signal = 'SIGTERM') {
  if (process.platform === 'win32') {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
}

function text(buffer) {
  return buffer ? buffer.toString('utf8') : '';
}

/** One xdotool search against the wrapper-provided display. */
function xdotoolSearch(pid) {
  const result = spawnSync('xdotool', buildSearchArgs(pid), {
    timeout: 3000,
    env: pickFrom(process.env, SEARCH_KEEP),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) {
    throw new ProbeError('xdotool could not be started', 1);
  }
  if (result.status === 0) {
    return parseSearchOutput(text(result.stdout));
  }
  // xdotool exits 1 both when nothing matched and when the X session is
  // unusable; silence on stderr is the difference.
  if (result.status === 1 && text(result.stderr).trim() === '') {
    return 0;
  }
  throw new ProbeError('xdotool search failed; the X session is not usable', 1);
}

/** The inner probe: launches the app and measures process-to-visible-window. */
async function runInnerProbe(env) {
  const guard = checkInnerInvocation(env);
  if (!guard.ok) {
    return fail(guard.reason, 2);
  }
  const executable = env.PERF_STARTUP_BIN;
  const appEnv = buildProbeEnv({
    runtimeRoot: env.PERF_STARTUP_RUNTIME,
    base: env,
  });
  // The monotonic clock starts directly before the spawn, so the reported
  // milliseconds are process launch to first observed visibility.
  const start = performance.now();
  const child = spawn(executable, [], { env: appEnv, stdio: 'ignore' });
  let childAlive = true;
  let spawnError = null;
  child.on('exit', () => {
    childAlive = false;
  });
  child.on('error', (err) => {
    spawnError = err;
    childAlive = false;
  });
  try {
    const measured = await pollUntilVisible({
      pid: child.pid,
      start,
      search: xdotoolSearch,
      isChildAlive: () => childAlive,
      timeoutMs: RUN_TIMEOUT_MS,
      intervalMs: POLL_INTERVAL_MS,
    });
    child.kill('SIGKILL');
    process.stdout.write(
      `${JSON.stringify({ ...measured, note: REPORT_NOTE })}\n`,
    );
    return 0;
  } catch (err) {
    child.kill('SIGKILL');
    if (spawnError) {
      return fail('the executable could not be launched', 1);
    }
    return fail(err.message, err.exitCode ?? 1);
  }
}

/** The outer half: prerequisites, a throwaway session, and the wrapper chain. */
async function runWrapper(executableArgument) {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const resolved = resolveExecutable(executableArgument, repoRoot);
  if (!resolved.ok) {
    return fail(resolved.reason, 3);
  }
  const missing = findMissingTools(process.env.PATH);
  if (missing.length > 0) {
    return fail(`missing required tools on PATH: ${missing.join(', ')}`, 3);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chatless-perf-startup-'));
  try {
    return await runWrapperProcess(resolved.path, createProbeLayout(root));
  } finally {
    removeProbeLayout(root);
  }
}

/** Spawns dbus-run-session + xvfb-run around the inner probe and bounds the run. */
function runWrapperProcess(executable, dirs) {
  return new Promise((resolve) => {
    const command = buildWrapperCommand({
      nodePath: process.execPath,
      scriptPath: import.meta.filename,
      configFile: path.join(dirs.root, 'session.conf'),
    });
    const child = spawn(command[0], command.slice(1), {
      detached: true,
      stdio: 'inherit',
      env: buildWrapperEnv({ dirs, base: process.env, executable }),
    });
    let timedOut = false;
    let stopping = false;
    const stopGroup = () => {
      if (stopping) return;
      stopping = true;
      terminateProbeGroup(child, 'SIGTERM');
      // The leader can exit before a descendant. Keep the fallback alive
      // until the whole owned group has had a chance to stop.
      setTimeout(() => {
        terminateProbeGroup(child, 'SIGKILL');
        settle(1);
      }, 2000);
    };
    const onSignal = stopGroup;
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    const outerTimer = setTimeout(() => {
      timedOut = true;
      stopGroup();
    }, WRAPPER_TIMEOUT_MS);
    const settle = (code) => {
      clearTimeout(outerTimer);
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      resolve(code);
    };
    child.on('error', () => {
      console.error('perf-startup: the probe session could not be started');
      settle(1);
    });
    child.on('exit', (code) => {
      if (timedOut) {
        console.error(
          'perf-startup: the probe session did not finish in time and was stopped',
        );
      }
      if (!stopping) settle(code ?? 1);
    });
  });
}

function fail(message, exitCode) {
  console.error(`perf-startup: ${message}`);
  return exitCode;
}

export async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (parsed.error) {
    return fail(parsed.error, 2);
  }
  if (process.platform !== 'linux') {
    return fail(
      'perf:startup is Linux-only; it measures X11 window visibility under Xvfb',
      2,
    );
  }
  if (parsed.inner) {
    return runInnerProbe(process.env);
  }
  return runWrapper(parsed.executable);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`perf-startup: ${err?.message ?? err}`);
      process.exit(1);
    },
  );
}
