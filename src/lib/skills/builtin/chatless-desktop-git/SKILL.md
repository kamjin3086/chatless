---
name: Git and GitHub
description: Review diffs, commit, push, or work with issues and PRs.
---

Use this workflow for Git status, reviews, commits, pushes, GitHub issues and pull requests. Use only tools available in this chat. Respect plan-only mode and shell approval; a request to inspect a repository is not permission to change it.

Check the selected repository, branch and status before changing anything. Use git status --short and inspect both git diff and git diff --cached as needed. Inspect the diff and keep unrelated changes out of the commit. Use shell__run only when permitted. Do not commit, push or open a PR unless requested. Use git commit -m with a quoted message; avoid interactive prompts.

For a requested pull request or issue, check the target repository and gh auth status before making changes. Select the intended remote explicitly when a fork is involved. Use non-interactive title and body flags. Do not run gh auth login inside a tool with closed stdin.

If the command is missing or approval was denied, report that and stop. For authentication failures check gh auth status when relevant, then ask the user to sign in outside the tool. Never ask for tokens or retry the same failing command. Verify the result with the commit ID, remote status or returned URL before claiming success.
