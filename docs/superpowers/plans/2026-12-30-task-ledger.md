# Compaction task ledger implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preserve task intent and tool evidence through repeated compaction without carrying active task state into unrelated runs.

**Architecture:** Project the current run's delivered user messages and tool receipts independently of the model summary. Only explicit continuation inherits bounded evidence. Keep semantic decisions and next steps advisory, using existing summaries rather than additional model calls. Never turn task history into system policy or permission grants.

**Tech Stack:** TypeScript, Vitest, existing run events and checkpoints. No schema, dependency or permission changes.

## Global constraints

Use synthetic histories only for evaluations. No user data, tool payloads in logs, new UI or automatic resume. Leave all changes uncommitted. Share the runtime across Android and desktop.

## Checks

- [x] Establish baseline: scripted lossy summaries over repeated forced splits; assert against the request actually passed to the model, not just stored events.
- [x] Test then implement bounded event projection in `src/lib/mcp/pipeline/context/taskLedger.ts`. Preserve delivered wording and chronology; distinguish queued inputs, failed, pending and uncertain operations. No raw args or outputs.
- [x] Test then integrate with `src/lib/mcp/agentLoop/AgentRunControlPlane.ts` and explicit continuation in `src/lib/mcp/agentLoop/AgentLoopRunner.ts`. Avoid contaminating fingerprints, shared summaries, unrelated turns and plain chat. Respect budget and tool pair boundaries.
- [x] Exercise native and wrapper modes, conflicting updates, task isolation, summary loss, continuation and tight budgets. Compare a synthetic baseline and protected variant. Separate real-model measurements from deterministic checks.
- [x] Review merged changes and run `pnpm verify:fast` plus `git diff --check`.

## Evaluation notes

The ledger quotes the original request (up to 1,800 characters) and the last four delivered updates (600 each); omissions are marked. It retains up to 12 tool labels and states, not their payloads. The projected note uses at most 12% of available input budget or 1,536 estimated tokens and never displaces the retained tail. Model notes are best effort and stay in the active process. The ledger is neither an access-control mechanism nor a guarantee that a model obeys an instruction.

The [loopback evaluation](../../acceptance/ledger-fidelity.audit.test.ts) ran on Qwen4-35B-A3B. Two trials of the same three-round synthetic task scored 6/13 and 12/13 without the ledger versus 13/13 and 13/13 with it. Scores count marker recall, correctly assigned tool outcomes and publication status, not general task accuracy. A separate deliberate removal of the summary from each probe scored 0/13 in both baseline trials and 13/13 and 12/13 with the ledger. Each arm generated its own summaries; model variation and this small fixture limit conclusions. No actual tools ran.
