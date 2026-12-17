/**
 * Tests for scripts/perf-startup.mjs, the Linux startup visibility probe
 * behind pnpm perf:startup (issue #170).
 *
 * Everything here is deterministic. The xdotool contract is pinned twice over:
 * the exact argv the probe must send, and a fake that emulates xdotool's own
 * matching rules (every condition must hold, and a window that exists but is
 * not visible never answers to the visible-only flag). The polling loop takes
 * its clock and its sleep as parameters, so timing assertions are exact.
 *
 * Nothing here launches the real app and nothing needs a desktop. The CLI
 * cases only reach refusal paths - help, bad arguments, missing
 * prerequisites, the internal mode outside its wrapper - which all fail
 * before any session starts, so they run on any platform; the two cases that
 * need Linux say so and skip elsewhere.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  REQUIRED_TOOLS,
  WINDOW_TITLE_PATTERN,
  buildProbeEnv,
  buildSearchArgs,
  buildWrapperCommand,
  buildWrapperEnv,
  checkInnerInvocation,
  createProbeLayout,
  findMissingTools,
  parseArgs,
  parseSearchOutput,
  pollUntilVisible,
  removeProbeLayout,
  resolveExecutable,
  terminateProbeGroup,
} from '../perf-startup.mjs';

const SCRIPT_SOURCE = fileURLToPath(
  new URL('../perf-startup.mjs', import.meta.url),
);
const isPosix = process.platform !== 'win32';

/** Temp roots created by a test, removed after each one. */
const tempRoots = [];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-startup-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    fs.rmSync(tempRoots.pop(), { recursive: true, force: true });
  }
});

/**
 * A fake xdotool search: counts the windows it knows about the way the real
 * xdotool would - only when every condition in the argv holds, and a window
 * that exists but is not visible never answers to the visible-only flag.
 * The argv it receives is the one buildSearchArgs produced, so a window owned
 * by another pid, or under another title, can never be counted.
 */
function fakeSearch(windows) {
  const seenPids = [];
  const search = (pid) => {
    seenPids.push(pid);
    const args = buildSearchArgs(pid);
    const wantPid = args.includes('--pid')
      ? args[args.indexOf('--pid') + 1]
      : null;
    const wantName = args.includes('--name')
      ? new RegExp(args[args.indexOf('--name') + 1])
      : null;
    const visibleOnly = args.includes('--onlyvisible');
    return windows.filter(
      (window) =>
        String(window.pid) === wantPid &&
        visibleOnly &&
        window.visible &&
        (wantName === null || wantName.test(window.title)),
    ).length;
  };
  return { search, seenPids };
}

/** A clock the test advances itself, so elapsed times are exact. */
function fakeClock(stepMs) {
  let elapsed = 0;
  return {
    now: () => elapsed,
    sleep: async () => {
      elapsed += stepMs;
    },
  };
}

function runCli(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [SCRIPT_SOURCE, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

describe('parseArgs', () => {
  it('takes at most one executable path', () => {
    expect(parseArgs([])).toEqual({
      help: false,
      inner: false,
      executable: null,
      error: null,
    });
    expect(parseArgs(['/tmp/chatless'])).toEqual({
      help: false,
      inner: false,
      executable: '/tmp/chatless',
      error: null,
    });
    expect(parseArgs(['/a', '/b']).error).toMatch(/one executable/);
  });

  it('recognizes the help flags and the internal probe mode', () => {
    expect(parseArgs(['--help']).help).toBe(true);
    expect(parseArgs(['-h']).help).toBe(true);
    expect(parseArgs(['--inner']).inner).toBe(true);
    expect(parseArgs(['--inner', '/x']).error).toMatch(/internal probe mode/);
  });

  it('refuses unknown flags', () => {
    expect(parseArgs(['--nope']).error).toMatch(/unknown/);
  });
});

describe('resolveExecutable', () => {
  it('defaults to the release build under the given repo root', () => {
    const root = tempRoot();
    const target = path.join(
      root,
      'src-tauri',
      'target',
      'release',
      'chatless',
    );
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '#!/bin/sh\n', { mode: 0o700 });
    const result = resolveExecutable(null, root);
    expect(result.ok).toBe(true);
    expect(result.path).toBe(target);
  });

  it('accepts an explicit existing file and refuses a missing one', () => {
    const root = tempRoot();
    const file = path.join(root, 'fake-chatless');
    fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o700 });
    expect(resolveExecutable(file, root).ok).toBe(true);
    const missing = resolveExecutable(path.join(root, 'nope'), root);
    expect(missing.ok).toBe(false);
    expect(missing.reason).toMatch(/no executable/);
  });

  it.skipIf(!isPosix)(
    'refuses a non-executable file before starting the wrapper',
    () => {
      const root = tempRoot();
      const file = path.join(root, 'not-executable');
      fs.writeFileSync(file, '', { mode: 0o600 });
      expect(resolveExecutable(file, root).ok).toBe(false);
    },
  );

  it('refuses a directory', () => {
    expect(resolveExecutable(tempRoot(), tempRoot()).ok).toBe(false);
  });
});

describe('findMissingTools', () => {
  it('reports every required tool that is not an executable on the search path', () => {
    const dir = tempRoot();
    fs.writeFileSync(path.join(dir, 'xdotool'), '#!/bin/sh\n');
    fs.chmodSync(path.join(dir, 'xdotool'), 0o755);
    const missing = findMissingTools(dir);
    expect(missing).not.toContain('xdotool');
    for (const tool of REQUIRED_TOOLS) {
      if (tool !== 'xdotool') {
        expect(missing).toContain(tool);
      }
    }
  });

  it('reports everything missing when the search path is empty', () => {
    expect(findMissingTools('')).toEqual([...REQUIRED_TOOLS]);
  });
});

describe('buildSearchArgs', () => {
  it('asks xdotool for visible windows of exactly the launched pid under the app title', () => {
    expect(WINDOW_TITLE_PATTERN).toBe('^Chatless$');
    expect(buildSearchArgs(4242)).toEqual([
      'search',
      '--all',
      '--pid',
      '4242',
      '--onlyvisible',
      '--name',
      '^Chatless$',
    ]);
  });
});

describe('parseSearchOutput', () => {
  it('counts window ids and reads empty output as no match', () => {
    expect(parseSearchOutput('12345\n678\n')).toBe(2);
    expect(parseSearchOutput('')).toBe(0);
    expect(parseSearchOutput('  \n')).toBe(0);
    expect(parseSearchOutput('789')).toBe(1);
  });
});

describe('pollUntilVisible', () => {
  const intervalMs = 100;

  it('includes time spent spawning before polling starts', async () => {
    const result = await pollUntilVisible({
      pid: 22,
      start: 15,
      now: () => 53,
      search: () => 1,
      isChildAlive: () => true,
      intervalMs,
      timeoutMs: 500,
    });
    expect(result.msToFirstObservedVisible).toBe(38);
  });

  it('reports process-to-visible milliseconds once pid and title match', async () => {
    const fake = fakeSearch([{ pid: 4242, title: 'Chatless', visible: true }]);
    const clock = fakeClock(intervalMs);
    let ticks = 0;
    const askedPids = [];
    const result = await pollUntilVisible({
      pid: 4242,
      search: (pid) => {
        askedPids.push(pid);
        return ticks++ >= 3 ? fake.search(pid) : 0;
      },
      isChildAlive: () => true,
      timeoutMs: 10_000,
      intervalMs,
      sleep: clock.sleep,
      now: clock.now,
    });
    expect(result).toEqual({
      msToFirstObservedVisible: 300,
      pollIntervalMs: intervalMs,
    });
    // Only the launched process is ever asked about - no unrelated processes.
    expect(askedPids).toEqual([4242, 4242, 4242, 4242]);
  });

  it('keeps polling when the window exists but is not visible', async () => {
    // The mapped-flag fixture: the window is created but never becomes
    // viewable, so the visible-only search answers nothing and the probe must
    // fail, not succeed.
    const fake = fakeSearch([{ pid: 4242, title: 'Chatless', visible: false }]);
    const clock = fakeClock(intervalMs);
    await expect(
      pollUntilVisible({
        pid: 4242,
        search: fake.search,
        isChildAlive: () => true,
        timeoutMs: 500,
        intervalMs,
        sleep: clock.sleep,
        now: clock.now,
      }),
    ).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringContaining('no visible window'),
    });
  });

  it('fails when the app exits before its window is observed', async () => {
    const fake = fakeSearch([{ pid: 4242, title: 'Chatless', visible: false }]);
    const clock = fakeClock(intervalMs);
    let polls = 0;
    await expect(
      pollUntilVisible({
        pid: 4242,
        search: fake.search,
        isChildAlive: () => polls++ < 1,
        timeoutMs: 10_000,
        intervalMs,
        sleep: clock.sleep,
        now: clock.now,
      }),
    ).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringContaining('exited'),
    });
  });

  it('does not count a window owned by another process', async () => {
    const fake = fakeSearch([{ pid: 9999, title: 'Chatless', visible: true }]);
    const clock = fakeClock(intervalMs);
    await expect(
      pollUntilVisible({
        pid: 4242,
        search: fake.search,
        isChildAlive: () => true,
        timeoutMs: 300,
        intervalMs,
        sleep: clock.sleep,
        now: clock.now,
      }),
    ).rejects.toMatchObject({ exitCode: 1 });
  });
});

describe('buildProbeEnv', () => {
  const runtimeRoot = '/tmp/probe-root';

  it('points every profile directory at the fresh runtime root and forces X11', () => {
    const base = {
      PATH: '/usr/bin',
      HOME: os.homedir(),
      DISPLAY: ':0',
      XAUTHORITY: '/tmp/probe-root/tmp/Xauthority.aaa',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/probe-root/tmp/bus',
      TMPDIR: '/tmp/probe-root/tmp',
      WAYLAND_DISPLAY: 'wayland-0',
      XDG_CURRENT_DESKTOP: 'GNOME',
    };
    const env = buildProbeEnv({
      runtimeRoot,
      base,
    });
    expect(env.HOME).toBe(path.join(runtimeRoot, 'home'));
    expect(env.XDG_CONFIG_HOME).toBe(path.join(runtimeRoot, 'config'));
    expect(env.XDG_DATA_HOME).toBe(path.join(runtimeRoot, 'data'));
    expect(env.XDG_CACHE_HOME).toBe(path.join(runtimeRoot, 'cache'));
    expect(env.XDG_STATE_HOME).toBe(path.join(runtimeRoot, 'state'));
    expect(env.XDG_RUNTIME_DIR).toBe(path.join(runtimeRoot, 'runtime'));
    expect(env.GDK_BACKEND).toBe('x11');
    expect(env.PERF_STARTUP_INNER).toBeUndefined();
    expect(env.PERF_STARTUP_RUNTIME).toBeUndefined();
    expect(env.PERF_STARTUP_BIN).toBeUndefined();
    // Session variables the wrappers set pass through; desktop leakage does not.
    expect(env.DISPLAY).toBe(':0');
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe(
      'unix:path=/tmp/probe-root/tmp/bus',
    );
    expect(env.WAYLAND_DISPLAY).toBeUndefined();
    expect(env.XDG_CURRENT_DESKTOP).toBeUndefined();
    expect(env.HOME).not.toBe(os.homedir());
  });
});

describe('buildWrapperEnv', () => {
  const dirs = {
    root: '/tmp/probe-root',
    tmp: '/tmp/probe-root/tmp',
    home: '/tmp/probe-root/home',
    runtime: '/tmp/probe-root/runtime',
  };

  it('passes the actual wrapper profile through the inner guard', () => {
    const layout = createProbeLayout(tempRoot());
    const config = fs.readFileSync(
      path.join(layout.root, 'session.conf'),
      'utf8',
    );
    expect(config).toContain('<type>session</type>');
    expect(config).not.toMatch(/servicedir|include/);
    const env = buildWrapperEnv({
      dirs: layout,
      base: {},
      executable: process.execPath,
    });
    expect(checkInnerInvocation(env)).toEqual({ ok: true });
  });

  it('drops the user session from the wrapper chain and carries the probe sentinels', () => {
    const base = {
      PATH: '/usr/bin',
      HOME: os.homedir(),
      DISPLAY: ':0',
      XAUTHORITY: '/home/user/.Xauthority',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      WAYLAND_DISPLAY: 'wayland-0',
      XDG_CURRENT_DESKTOP: 'GNOME',
      TMPDIR: '/tmp',
    };
    const env = buildWrapperEnv({ dirs, base, executable: '/opt/chatless' });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe(path.join(dirs.root, 'home'));
    expect(env.TMPDIR).toBe('/tmp/probe-root/tmp');
    expect(env.XDG_RUNTIME_DIR).toBe(path.join(dirs.root, 'runtime'));
    expect(env.PERF_STARTUP_INNER).toBe('1');
    expect(env.PERF_STARTUP_RUNTIME).toBe('/tmp/probe-root');
    expect(env.PERF_STARTUP_BIN).toBe('/opt/chatless');
    // No inherited user bus, no wayland, no user X authority.
    expect(env.DISPLAY).toBeUndefined();
    expect(env.XAUTHORITY).toBeUndefined();
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
    expect(env.WAYLAND_DISPLAY).toBeUndefined();
    expect(env.XDG_CURRENT_DESKTOP).toBeUndefined();
  });
});

describe('buildWrapperCommand', () => {
  it('wraps the inner probe in a fresh session and X server, with no shell and no TCP listening', () => {
    const command = buildWrapperCommand({
      nodePath: '/usr/bin/node',
      scriptPath: '/repo/scripts/perf-startup.mjs',
      configFile: '/probe/session.conf',
    });
    expect(command).toEqual([
      'dbus-run-session',
      '--config-file=/probe/session.conf',
      '--',
      'xvfb-run',
      '-a',
      '--',
      '/usr/bin/node',
      '/repo/scripts/perf-startup.mjs',
      '--inner',
    ]);
    // -l would enable TCP listening; xvfb-run's default is -nolisten tcp.
    expect(command).not.toContain('-l');
    expect(command).not.toContain('--listen-tcp');
  });
});

describe('checkInnerInvocation', () => {
  const runtimeRoot = path.join(os.tmpdir(), 'probe-root');

  function validEnv(overrides = {}) {
    return {
      PERF_STARTUP_INNER: '1',
      PERF_STARTUP_RUNTIME: runtimeRoot,
      PERF_STARTUP_BIN: '/opt/chatless',
      HOME: path.join(runtimeRoot, 'home'),
      XDG_CONFIG_HOME: path.join(runtimeRoot, 'config'),
      XDG_DATA_HOME: path.join(runtimeRoot, 'data'),
      XDG_CACHE_HOME: path.join(runtimeRoot, 'cache'),
      XDG_STATE_HOME: path.join(runtimeRoot, 'state'),
      XDG_RUNTIME_DIR: path.join(runtimeRoot, 'runtime'),
      ...overrides,
    };
  }

  it('accepts an environment fully inside the probe runtime root', () => {
    expect(checkInnerInvocation(validEnv()).ok).toBe(true);
  });

  it('refuses the internal mode when its wrapper did not set it up', () => {
    expect(checkInnerInvocation({}).ok).toBe(false);
    const noSentinel = validEnv();
    delete noSentinel.PERF_STARTUP_INNER;
    expect(checkInnerInvocation(noSentinel).ok).toBe(false);
    const noRuntime = validEnv();
    delete noRuntime.PERF_STARTUP_RUNTIME;
    expect(checkInnerInvocation(noRuntime).ok).toBe(false);
  });

  it('refuses to run with a real profile: every directory must sit inside the runtime root', () => {
    const realHome = checkInnerInvocation(validEnv({ HOME: os.homedir() }));
    expect(realHome.ok).toBe(false);
    expect(realHome.reason).toMatch(/HOME/);
    const realRuntime = checkInnerInvocation(
      validEnv({ XDG_RUNTIME_DIR: path.join(os.tmpdir(), 'real-runtime') }),
    );
    expect(realRuntime.ok).toBe(false);
    expect(realRuntime.reason).toMatch(/XDG_RUNTIME_DIR/);
  });
});

describe('createProbeLayout and removeProbeLayout', () => {
  it('creates the fresh profile directories owner-only and removes them again', () => {
    const root = tempRoot();
    const dirs = createProbeLayout(root);
    for (const dir of Object.values(dirs)) {
      expect(fs.statSync(dir).isDirectory()).toBe(true);
    }
    if (isPosix) {
      for (const dir of Object.values(dirs)) {
        expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      }
    }
    removeProbeLayout(root);
    expect(fs.existsSync(root)).toBe(false);
    removeProbeLayout(root); // idempotent
  });
});

describe('cleanup hygiene', () => {
  it('the script never uses a global process-name kill or a shell string', () => {
    const source = fs.readFileSync(SCRIPT_SOURCE, 'utf8');
    expect(source).not.toMatch(/\bpkill\b/);
    expect(source).not.toMatch(/\bkillall\b/);
    expect(source).not.toMatch(/shell:\s*true/);
  });
});

describe('terminateProbeGroup', () => {
  it.skipIf(!isPosix)('kills only the targeted process group', async () => {
    const spawnIdle = (detached) =>
      spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        detached,
        stdio: 'ignore',
      });
    const decoy = spawnIdle(false);
    const target = spawnIdle(true);
    const exited = new Promise((resolve) => target.once('exit', resolve));
    await new Promise((resolve) => setTimeout(resolve, 300));
    terminateProbeGroup(target);
    await exited;
    expect(target.exitCode !== null || target.signalCode !== null).toBe(true);
    // The decoy shares this test runner's process group and must survive.
    expect(decoy.exitCode).toBe(null);
    expect(() => process.kill(decoy.pid, 0)).not.toThrow();
    decoy.kill('SIGKILL');
    await new Promise((resolve) => decoy.once('exit', resolve));
  });
});

describe('cli', () => {
  it.skipIf(
    process.platform !== 'linux' ||
      findMissingTools().length > 0 ||
      !fs.existsSync('/usr/bin/false'),
  )(
    'runs a real isolated wrapper, rejects an early exit and removes its profile',
    () => {
      const tmp = tempRoot();
      const result = runCli(['/usr/bin/false'], { TMPDIR: tmp });
      expect(result.status, result.stderr).toBe(1);
      // Some xvfb-run versions redirect the wrapped command's stderr to stdout.
      expect(result.stdout + result.stderr).toContain('exited before');
      expect(result.stdout).not.toContain('msToFirstObservedVisible');
      expect(fs.readdirSync(tmp)).toEqual([]);
    },
    15000,
  );

  it('prints help and exits zero on any platform', () => {
    const { status, stdout } = runCli(['--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('perf:startup');
  });

  it('refuses unknown arguments with exit code 2', () => {
    expect(runCli(['--nope']).status).toBe(2);
  });

  it('refuses the internal mode outside its wrapper', () => {
    const { status, stderr } = runCli(['--inner'], {
      PERF_STARTUP_INNER: '',
      PERF_STARTUP_RUNTIME: '',
      PERF_STARTUP_BIN: '',
    });
    expect(status).toBe(2);
    expect(stderr).not.toBe('');
  });

  it.skipIf(process.platform !== 'linux')(
    'fails with exit code 3 when the executable is missing',
    () => {
      const { status, stderr } = runCli([
        '/nonexistent/chatless-probe-fixture',
      ]);
      expect(status).toBe(3);
      expect(stderr).toMatch(/no executable/);
    },
  );

  it.skipIf(process.platform !== 'linux')(
    'fails with exit code 3 when the required tools are missing',
    () => {
      const root = tempRoot();
      const fakeBin = path.join(root, 'chatless-fixture');
      fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');
      fs.chmodSync(fakeBin, 0o755);
      const emptyPath = path.join(root, 'empty-bin');
      fs.mkdirSync(emptyPath);
      const { status, stderr } = runCli([fakeBin], { PATH: emptyPath });
      expect(status).toBe(3);
      expect(stderr).toMatch(/missing required tools/);
    },
  );
});
