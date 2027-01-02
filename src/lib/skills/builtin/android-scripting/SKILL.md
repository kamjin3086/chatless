---
name: Run scripts on the phone
description: >-
  Use for JavaScript calculations, data conversion, batch file work, or HTTP
  API calls on Android: covers script__run, workspace, files and optional fetch.
version: 1.0.0
tags:
  - android
  - scripts
  - files
  - automation
category: android
---

# Run scripts on the phone

`script__run` runs one self-contained JavaScript snippet in the embedded
QuickJS runtime. Prefer it when the task is a calculation, date/time read,
JSON/CSV/text transformation, or a loop over several files; use the dedicated
Android tools for a simple list/read/rename the user can review directly. The
tool is available when script execution is enabled (on by default on Android);
`fetch` exists only when the separate network grant is also enabled. Return a
JSON-serializable value; `console.log` lines are captured as stdout.

Pass the snippet in the required string field `source`. The last expression is the result. For the device time, use `{"source":"clock.now()"}`, not a network request. When the tool protocol separates server and tool, use server `script` and tool `run`.

This is QuickJS, not Node.js or a browser. Do not use a top-level return, import a module or rely on DOM globals. For a multi-step calculation, finish with the value itself, e.g. `const squares = [1, 2, 3].map(x => x * x); squares`. Convert BigInt results to strings before returning them.

## What the script sees

- `console.log/info/warn/error` — captured as stdout; do not print secrets or
  large file bodies just to inspect them.
- `workspace.readText(name)`, `workspace.writeText(name, text)`,
  `workspace.list()`, `workspace.remove(name)` — flat, app-private files for
  intermediate data. Names are one segment, not paths.
- `clock.now()` — the device clock snapshot, including `unixMs`, `isoUtc`,
  `isoLocal`, `utcOffsetMinutes`, `weekday`, `timeZone`, and calendar fields.
- `files` — Promise-based operations over the folders the user attached to this
  conversation; see below.
- `fetch(url, options)` — Promise-based HTTP(S), only when the network grant is
  active; see below.

There is no shell, no Node/npm module loader and no ambient filesystem. A
script runs on a worker thread with memory, stack, time (default 30 seconds,
up to 120 seconds) and output limits. Do not loop forever or retry a failed
run automatically.

## Files attached by the user

All `files` methods return a Promise and take a root name from
`files.listRoots()` plus a relative name path such as `notes/2026.md` — never
an absolute path or content URI:

- `files.listRoots()` — names and `writable` status of the attached roots.
- `files.list(root, path)` — direct children of a folder (empty/omitted path is
  the root).
- `files.read(root, path, offset?, limit?)` — bounded UTF-8 text from a file.
- `files.write(root, path, content, mode?)` — `create` (default), `append` or
  `overwrite`.
- `files.rename(root, path, newName)`, `files.move(root, path, to)` — within the
  same authorized root.
- `files.mkdir(root, path)` — create nested folders inside a writable root.
- `files.delete(root, path)` — delete a file or folder inside a writable root.

Read-only roots allow `listRoots`, `list` and `read` but refuse every mutation.
A rejection carries `{ code, message, path }` (for example `NO_ROOTS`,
`ROOT_NOT_FOUND`, `READ_ONLY`, `EXISTS`, `NO_SUCH_PATH`). Re-check the listing
when a name is missing instead of retrying the same arguments. Every call uses
the user's live Android folder grant: if the user revokes a folder, the next
call fails and the running script is cancelled. Only act on the folders the
user handed over; never invent a path. Deleting is allowed only inside a
writable attached root and should be part of the plan the user agreed to.

## Network requests

Without the network grant there is no `fetch` global at all. When the grant is
active and the user has authorized the destination, define the URL in the snippet and return a Promise as the last expression. Use this wrapper for asynchronous file operations too, instead of top-level await:

```js
(async () => {
  const response = await fetch(url, {
    method: 'GET', // GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS
    headers: { Accept: 'application/json' },
    body: undefined, // string for a request body
    timeoutMs: 10000, // optional; bounded by the script deadline
  });
  // Also available: headers, body, bodyTruncated and text().
  if (!response.ok) return { status: response.status };
  return await response.json();
})()
```

HTTP 4xx/5xx responses resolve with `ok: false` and their status/body; a
network failure, timeout or cancellation rejects with a clear error. Requests
are HTTP(S) only, response bodies are bounded (`bodyTruncated` says when the
limit was hit), and no Chatless provider key, cookie or browser profile is
sent. If the task needs network, tell the user to enable script network access
in Settings when it is off.
