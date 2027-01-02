# Text-tool delivery and answer recovery implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Work through the checkboxes, recording evidence. Do not commit, push, merge or install without authorization.

**Goal:** Make the observed phone clock call work once, make unsupported calls visible without executing them, and prevent old photos from disabling safe text answers.

**Architecture:** One prompt-track text decoder sits between provider events and the existing agent execution boundary. Provider-specific transport, reasoning and native tools stay in place. Answer recovery and web-search diagnosis have separate acceptance and rollback criteria.

**Tech Stack:** TypeScript, Vitest, React, Tauri, Rust, Android WebView.

**Spec:** [Lossless text-tool delivery and safe answer recovery](../specs/2027-01-01-text-tool-delivery.md). Rechecked 2027-01-01 on `57c08d0` plus uncommitted Android work; not a claim about clean `main` or the published PR.

## Local execution record — 2027-01-01

- Baseline: Chatless 0.9.2, `57c08d0` plus the earlier Android working-tree changes. No published revision or APK is implied by this record. The provider and runner replay use synthetic HTTP, not a live model. Isolated fixture, dialect, projection and search work overlapped; the supervisor integrated and tested the ownership switch before accepting the dialect.
- Red evidence: 197 provider replay failures before removing the old gate; the runner then exposed the extra framing newlines in the source. A separate historical-photo test observed only one request instead of two. A real card-handler test caught compact JSON being reused as a native ID. A deadline test with the production `web` server name caught the old alias in the timeout classification.
- Green evidence: the 47/103 replay with and without search in the catalog produced one committed request and one result, with no answer recovery. Real coordinator/card tests, adapter grant spies and serialized recovery-request checks are separate from the mocked runner execution boundary. The decoded script action also failed the plan-only allow check as required. Scripts use their existing grant rather than a per-command approval; general approval tests are separate.
- The focused matrix passed 715 tests in 30 files. `pnpm verify` passed 3,901 tests in 423 files (7 tests and 5 files skipped), including both type checks, lint and documentation checks; 34/34 production pages generated. `git diff --check` passed. The native search backend and timeout settings were not changed. The two original live search failures remain unattributed.
- Physical phone and live desktop smoke tests remain open. No service, grant, deployment or remote branch was changed.

## Execution boundaries

- [x] Record `git status --short`, `git rev-parse HEAD`, and the actual implementations of `createPromptToolTrack`, `StepOutput`, `normalizeTextCall` and the runner recovery guard. Establish an integration baseline that includes the local fixes before isolating work; do not silently branch from a commit missing them, stash other work, or stage phone logs. Recheck [constraints](../../agents/constraints.md) and [troubleshooting](../../llm-troubleshooting.md).
- [x] Keep the supervisor responsible for interfaces, cutover, review and acceptance. Give Muse one bounded fixture, decoder or test matrix at a time, with explicit files and a failing command. No concurrent writers to a shared reader/decoder. Review the actual diff and rerun each gate. Stop and narrow assignments that drift.
- [ ] Use red → green → cleanup for each task. Task 1 precedes 2–4; complete 2 before the ownership switch in 3; admit the new dialect in 4 only after 3. Task 5 depends on the outcome contract in 2–3. Task 6 is independent. Task 7 is acceptance, not an implicit release.

## Task 1 — Pin the incident at three boundaries

**Files:** Provider fixtures beside `src/lib/llm/providers/__tests__/reasoningChannel.test.ts`; `src/lib/chat/stream/__tests__/promptTrack.test.ts`; `src/lib/mcp/agentLoop/__tests__/AgentLoopRunner.test.ts`. Add a dedicated cross-layer replay test; do not mock the text decoder or thinking strategy in that test.

- [x] Build a deterministic OpenAI-compatible SSE fixture with this exact ASCII body (LF separators, no trailing LF). Use generated placeholder reasoning, a synthetic historical image and a text-only current question. Never check in the capture or a usable photo.

```xml
<tool_call>
<function=script__run>
<parameter=source>
clock.now()
</parameter>
</function>
</tool_call>
```

- [x] Reproduce the observed boundaries: first assistant-role delta with empty content; reasoning lengths `[4,5,8,5,1,4,7,6,4,3]`; subsequent content lengths `[11,1,1,8,1,6,2,3,1,1,1,9,1,6,1,1,5,4,2,1,2,9,1,1,2,8,1,1,12]`; empty delta with `stop`, then `[DONE]`. Assert the joined body is 103 characters and reasoning 47. Also run single-frame, every two-way split and one-character chunks; use a separate UTF-8/CJK fixture for byte-boundary tests.
- [x] Pin three failures independently: provider loses content; direct parsing misroutes or drops `source`; a historical image suppresses recovery for a separate genuine thinking-only turn. Do not let the latter simulate a successful tool call.
- [x] Drive the real provider → track → runner with fake HTTP and a recording tool boundary. Assert **one committed request**, **one allowed invocation** with `{source: 'clock.now()'}`, one result in the next request, a visible final answer and zero recovery requests. The second model step is normal tool continuation, not recovery. Reuse the grant and native invocation spies in `src/lib/mcp/pipeline/adapters/__tests__/ScriptRunAdapter.test.ts` to verify denial separately.
- [x] Run `pnpm exec vitest run reasoningChannel promptTrack AgentLoopRunner.test ScriptRunAdapter` plus the new replay file. Save red assertions, not raw payloads. Keep the end-to-end red test local until Task 4 passes; no broken intermediate PR.

## Task 2 — Make text disposition explicit and measurable

**Files:** `src/lib/llm/adapters/ToolChannelParser.ts`, `src/lib/chat/stream/promptTrack.ts`, `src/lib/chat/notExecutedCard.ts`, `src/lib/mcp/agentLoop/answerRecovery.ts`, `src/lib/mcp/agentLoop/AgentLoopRunner.ts`, `src/lib/llm/providers/OpenAICompatibleProvider.ts` and their tests.

**Interface:** Preserve the public event shapes. Internally classify each candidate as literal, parsed or not executed, retaining its source span until disposition. Use `tool_call` with `notExecuted: true` for the existing card, never as a runnable request. Use one per-step finalizer for callback-only completion, `stream_complete`, repeated completion and flush. Keep cancellation and transport failure distinct from completion.

- [x] Test split opening markers, text before/after and in the same delta as a call, adjacent calls, a valid plus an unreadable call in both orders, fenced/quoted examples, incomplete markup and a repeated completion. Verify no partial tag leak, no discarded prose and no double delivery. Test cancellation and truncation with **zero** effects.
- [x] Replace suppress-to-end and whole-turn fallback with bounded candidate buffering and incremental literal forwarding. Hold only a possible marker suffix in normal prose. Specify and test a finite candidate limit against existing tool/source limits; overflow produces a bounded not-executed outcome, never execution of a prefix. Reset per stream. Preserve existing supported non-XML markers and legacy dedup semantics; distinguish duplicate parser hits on a span from separate native call IDs.
- [x] Separate provider content count **before** the thinking strategy from downstream content and visible answer counts. Keep reasoning separate. Report parsed, unreadable, deduplicated and dispatched counts separately, with a finite reason vocabulary for failures and recovery decisions. Distinguish endpoint `stop` from callback-only completion. Never log provider data or exception bodies verbatim. Add a sentinel privacy test and update `docs/llm-troubleshooting.md` with counter definitions.
- [x] Gate: `pnpm exec vitest run ToolChannelParser promptTrack notExecutedCard AgentLoopRunner.test streamTruncated`. An unreadable card must prevent empty-output recovery even when it is the only output. No new tool may be dispatched by telemetry.

## Task 3 — Move ownership once, not parser by parser

**Files:** `src/lib/llm/providers/thinking/` (base strategy, content parser, strategy factories and tests), `src/lib/llm/providers/OpenAICompatibleProvider.ts`, `src/lib/chat/stream/promptTrack.ts`, `src/lib/chat/stream/handlers/ToolCallEventHandler.ts`, `src/lib/mcp/agentLoop/AgentLoopRunner.ts`.

- [x] Enumerate strategy consumers first: standard, Ollama, reasoning-specific strategies, non-agent chat/title paths and native adapters. Pin which ones receive text vs structured events. Update the provider-level expectation in `tag-parsing.test.ts` only alongside an equivalent track-level assertion; do not simply delete a passing behavior test.
- [x] Remove executable text recognition from the thinking pipeline, including gated close, buffered content and buffered reasoning re-parses. Preserve thinking boundaries, code handling, native deltas, provider metadata, usage and stream truncation detection. Only prompt-mode **assistant content** can form a textual request. Never promote calls found inside hidden reasoning, inline think blocks, tool results or model-quoted examples.
- [x] Pin the mode matrix: prompt text → decoder; native structured call → existing native path; native text or disabled text → no execution; regeneration/answer-only → no dispatch even for unsolicited structured events. Test an endpoint emitting both structured and textual representations. Preserve original call IDs and do not merge distinct native requests by argument equality. Check no alternate executor bypasses the runner.
- [x] Gate: `pnpm exec vitest run tag-parsing turn-boundary turnBoundaryStream reasoningChannel nativeToolStreams streamTruncated ToolChannelParser promptTrack AgentLoopRunner.test`. Replaying Task 1 must now deliver all 103 characters to the text owner; unrecognized syntax must not be silently lost. Do not ship a bridge that runs old and new parsers simultaneously.

## Task 4 — Decode the Qwen envelope conservatively

**Files:** `src/lib/mcp/toolInstruction/formats/handlers/xml.ts`, `src/lib/chat/tool-call-cleanup.ts`, `src/lib/mcp/toolNaming.ts` (reuse, do not invent a second registry), `src/lib/mcp/injection/promptBuilder.ts` (verify existing canonical hint), and focused XML/track tests.

- [x] Test the captured nested form, existing `use_mcp_tool`, JSON `tool_call`, and legacy function-with-JSON syntax side by side. Reserve a recognized outer envelope as one span: an inner function must not also be emitted by a second matcher or generic fallback.
- [x] Decode parameter names and values without evaluating them. Preserve source indentation, line endings, quotes, comparison operators, JSON-looking strings and Unicode; remove only documented envelope framing. Use existing schema validation for non-string fields, not broad coercion. Reject duplicate or unsafe keys, conflicting names, ambiguous delimiters, partial closing tags and ambiguous resolution. Do not fall back to an argument-free default call on any of these failures.
- [x] Resolve the qualified name against the current eligible catalog and existing naming rules. Exact `script__run` resolves to `script` / `run`; do not assume every double underscore is a safe split. Cover same-name external tools, unavailable script, revoked grants, approval denial and plan-only mode. No implicit enablement, auto-approval, new network use or script repair.
- [x] Gate: rerun Task 1 end to end and `pnpm exec vitest run toolInstruction promptTrack toolChannelBlock ScriptRunAdapter nativeToolStreams`. Check visible card count, committed request count and actual adapter invocation count separately. Verify the incident now has zero silent drops and zero extra calls.

## Task 5 — Recover text answers without resending historical images

**Files:** `src/lib/mcp/agentLoop/answerRecovery.ts`, `src/lib/mcp/agentLoop/AgentLoopRunner.ts`, `src/lib/chat/HistoryBuilder.ts` and provider request builders as inspection points; runner and wire-format tests.

- [x] Test the four combinations of current/older images and the latest steered input. Determine current input from the active user turn, not the first or last array element after provider rewriting. Include new chat, continuation, compaction and a provider with raw multimodal fields.
- [x] Preserve the current-photo exclusion. For text-only current input with historical photos, derive a non-mutating text-only request from safe fields. Preserve system ordering, tool-call/result pairing and already established textual facts. Omit original image payloads and unsafe raw fields; do not substitute a fabricated visual description. If required provider metadata cannot be preserved safely, skip with a reason. Tell the model images are omitted and to ask for reattachment when visual evidence is essential.
- [x] Inspect the **serialized second request**, not just `Message.images`. Assert no image objects, bytes, data URLs, image references or raw provider-carried media; original history and ordinary first request unchanged. No second request for current photos, filters, length stops, cancellation, regeneration, unreadable calls or exhausted rounds. Preserve the existing single-attempt rule and no-tool guard even on a second failure.
- [x] Gate: `pnpm exec vitest run AgentLoopRunner.test androidPhotoSend draftIsolation streamTruncated`. Tool replay and media resend are release blockers. Do not use recovery to hide a decoder miss.

## Task 6 — Diagnose search separately

**Files:** `src/lib/mcp/pipeline/adapters/WebSearchAdapter.ts`, `src/lib/extensions/websearch/contribution.ts`, `src-tauri/src/web_search/commands.rs`, the selected backend and existing error mapping.

- [x] Trace search (not fetch) from the conversation toggle to credentials, request construction, native provider, error mapping and log line. Reproduce offline with mocked credential absence, timeout, cancellation, HTTP 429/5xx, malformed body and successful empty results. Include native string errors and `Error` objects. Do not infer the backend or error from the observed durations.
- [x] Preserve safe failure categories and elapsed time through the boundary. No queries, URLs, keys, response bodies or unbounded errors in new diagnostics. Do not change timeouts, bypass the toggle, switch services or add retries without new evidence. Track any confirmed provider fix separately.
- [x] Gate: `pnpm exec vitest run websearch WebSearchAdapter` including a new focused adapter suite. If Rust changes, run `chatless-build cargo test --manifest-path src-tauri/Cargo.toml --lib web_search --locked` and verify nonzero coverage. Live endpoint checks require an approved test configuration. A search outage must never disable local clock execution.

## Task 7 — Acceptance and rollback

- [x] Run `pnpm typecheck:tests`, `pnpm check:docs-symbols`, `pnpm verify` and `git diff --check` on the final tree. Record counts, skips and build identity. Re-run the exact fixture offline with search both on and off. Confirm unrelated chat, skill discovery, approval and native calls are unchanged.
- [ ] On a physical ARM64 phone with Qwen and on a desktop prompt-track model: start with a photo, ask an unrelated time question, then ask about the photo. Verify a single clock invocation, correct local time, no spurious photo transfer on recovery, no blank bubble and no duplicated markup/card. Repeat with script denied, then a malformed fixture and one native model. Distinguish live observations from fixtures. Record missing platforms explicitly.
- [x] Keep the provider/track ownership switch atomic. If text can run on a forbidden track, counts duplicate, content disappears, or media leaks, stop rollout. Revert the affected slice on the integration branch after approval; never turn two parsers on together. Revert dialect support to visible non-execution; revert image projection to conservative skip. Retain regression fixtures and safe counters. Keep search changes independently reversible.

## Review focus

| Failure most likely to escape a happy-path test | Required evidence |
|---|---|
| Both provider completion and callback flush dispatch the same call | Tasks 1–3: invocation spy, not just a deduplicated card |
| A valid span hides an invalid neighbor or trailing prose | Task 2: both orders, all split positions |
| Reasoning, examples or a disabled track trigger a real operation | Tasks 3–4: zero committed calls and effects |
| A raw replay field reintroduces a previous image | Task 5: inspect final serialized request and unchanged source |
| Search logs expose user data or imply an unverified cause | Task 6: sentinel redaction and category matrix |
