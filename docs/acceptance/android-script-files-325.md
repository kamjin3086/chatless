# Android granted files in embedded scripts acceptance (#325)

Use an ARM64 debug APK from this integration branch and a physical Android
phone. Record the build commit, Android/WebView versions, model, and Documents
provider. This is device evidence for the SAF host API; host tests use synthetic
plugins and cannot prove real provider behavior.

## Current verification gap

Automated validation covers the Promise host bridge, path/root validation,
read-only and write-grant behavior, receipt mapping, revocation during a run and
the Android Kotlin/Rust debug build. No Android device was attached on
2026-12-30, so the physical-device checks below remain unverified.

## Device checks

1. Create a new conversation and attach one writable folder containing a text
   file, a nested folder, and a file with a Chinese or emoji name.
2. Confirm script execution defaults on (disable/re-enable it in Run settings to test both states), then ask the
   Agent to run a script that lists roots and reads the named file with a
   bounded `files.read` call. Confirm the result shows the authorized root and
   text, and that no absolute path or content URI is exposed.
3. Run a script that creates a directory, writes a new file, appends to it and
   overwrites it. Confirm the results through the normal Android folder tools or
   a file manager.
4. Run a script that renames and moves files within the same root, then deletes
   a generated file and generated directory. Confirm the write grant allows
   these operations without a separate per-file delete prompt.
5. Attach a read-only folder (or remove write authorization), confirm listing
   and reading still work, and confirm create/write/append/rename/move/mkdir and
   delete fail with explicit permission errors without changing files.
6. Try a root name from another conversation, a traversal path (`../x`) and an
   absolute path or URI. Confirm each is rejected before reaching a provider.
7. Start a long script that performs repeated reads, revoke the folder grant
   from the Android settings while it is looping, and confirm the next host
   call fails and the script is cancelled rather than completing silently.
8. Start a long script, stop the Agent run, and confirm cancellation; also
   test moving or deleting the authorized document outside Chatless and
   confirm the next operation reports a recoverable missing/stale-root error.
9. Verify a conversation without an attached folder receives a clear
   no-authorized-roots error and can still use the app-private script workspace.

Record pass/fail and the exact provider for each item; a build success or
mocked SAF suite is not a substitute for these checks.
