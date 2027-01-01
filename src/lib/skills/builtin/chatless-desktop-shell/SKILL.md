---
name: Shell jobs
description: Quote paths, choose a shell, or diagnose a background process.
---

Use this guide for shell syntax, scripts and process troubleshooting. Use only available tools. Respect plan-only and approval limits. Stay in the selected working directory (@WorkDir); never invent a workspace. Prefer filesystem tools for ordinary file operations. Check that a required executable is present instead of assuming it is installed.

In shell__run select cmd or powershell on Windows and bash on macOS or Linux. Do not wrap the command in another interpreter. For a path with spaces use Get-ChildItem -LiteralPath 'My Files' in PowerShell or ls -la -- 'My Files' in Bash.

In cmd use dir "My Files"; single quotes do not quote paths there. Use shell__run for bounded, non-interactive work. Check exit status and stderr. Stdin is closed; do not wait for confirmation or credentials. If an operation is denied or fails, explain the cause rather than repeating it unchanged.

For a long job use shell__start. Pass its executionId to shell__logs and check for an actual readiness signal or an exit status. A handle alone does not mean the service is ready. Limit checks and report the last observed state instead of polling indefinitely. Use shell__stop only for the intended process when asked.
