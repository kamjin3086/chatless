# Agent reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Keep long runs honest, bounded and recoverable.

**Architecture:** Extend existing event boundaries; transient UI activity never decides durable success. Use the existing SQLite log, Next/React, Zustand, Vitest and Rust/Tauri sandbox.

## Global constraints

Keep native and prompt tracks. No new permissions, no tool replay on reconnect. Tests first for each behavior. Run pnpm exec vitest run with each touched suite before handoff.

### Task 1: Preferences and progress
- [x] Test defaults, invalid storage, partial writes and reset in agentLoop/runSettings.ts; expose bilingual fields under AdvancedSettings.
- [x] Test abortable waits and keyed status in agentLoop/runProgress.ts; render countdown and pause reasons in ChatMessage. Verify manual retries release exactly one waiter.
### Task 2: Tool deadlines and folding (independent)
- [x] Reproduce missing timeouts in ToolExecutionPipeline and ShellExecutorAdapter; resolve before execution, after approval. Verify fake-clock timeout and uncertain side effects; check Rust timeout defaults and kill behavior.
- [x] Extend turnProcessFold tests for error, pause, remount, manual, resumed activity; propagate run state through ChatMessage and AIMessageBlock.
### Task 3: Compaction
- [x] Test single-turn overflow, never split tool pairs, abort, toggle and manual compaction in ContextWindowManager and AgentRunControlPlane. Preserve checkpoints and raw history. Wire controls to ContextCompactionNotice.
### Task 4: Model step recovery
- [x] Fail AgentLoopRunner tests for batch limit, transient disconnect, empty step, exhaustion, cancellation and partial tool draft. Implement settings snapshot, bounded retries and final-answer pass. Verify both tracks and stream event handling.
### Task 5: Integration
- [x] Inspect cross-module contracts, run typecheck, test types, focused and full tests, i18n and docs gates, production build and review. Verify without using private provider credentials.
