# P0 Native Tool Protocol Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Implemented locally 2027-01-02 on baseline `57c08d0` plus the uncommitted Android and text-tool changes. Not published. Hardware and live end-to-end acceptance remain open. Unchecked items below include partially covered matrices; see the execution record.

**Goal:** A user selecting Native must get actual structured tools on a compatible, tool-eligible request, or an actionable explanation, not hidden XML fallback.

**Architecture:** Resolve repository identity, settings and the actual transport route once. Project the resulting immutable choice into the prompt, history, provider payload, event handling, UI and diagnostics; keep execution under the existing pipeline. Separate user preference, endpoint verification and per-round restrictions.

**Tech Stack:** TypeScript, Zustand, Tauri Store, React, Vitest, existing provider adapters, Android WebView and desktop.

**Spec:** [Investigation, evidence, protocol contract and constraints](../specs/2027-01-01-native-tool-protocol.md).

## Global constraints

- No new dependencies, service changes, added approval exemptions, permission expansion, implicit paid probes, automatic retries of actions or automatic Git actions. Preserve native IDs, reasoning metadata, recipient checks, cancellation and commit-before-effect. Logs use finite enums, counts and ephemeral correlation only; no URLs, keys, arguments, raw messages, identifiers derived from secrets or arbitrary error strings.
- Never check in captures, phone logs, private history or credentials. No installation, commits, push, merge, release or live tests against a new endpoint without authorization. Keep the supervisor responsible for contracts, cutover and acceptance. Use `local/Muse-Glimmer-1.5` for bounded implementation/test packages, one writer per file. Verify the diff and commands independently. Mark each step only after its evidence exists.
- P0 Tasks 1–5 precede any rollout. Task 2 and the route-only part of Task 3 can progress independently against a frozen interface. P1 Tasks 6 and 7 are independent of each other. A parser patch must not mask a failed P0 gate.

## Review focus

- Settings written just before a process kill or from a second window: neither an unconfirmed save nor an old read may win silently.
- Two labels pointing to different servers, names containing vendor substrings and a deleted/re-created instance: no cross-instance preference or verification leakage.
- A multi-model gateway, alias or reasoning tier changes the final wire model: cached evidence for another route is invalid.
- Text plus native deltas, a stream disconnect after a valid call, or approval revocation mid-turn: no duplicate or uncommitted effects.
- No eligible tools, disabled tools, regeneration, compacted history and proxy no-op injection: do not confuse schema presence with executable permission.

## Task 1 — P0: pin the incident and identify why a preference was not applied

**Files:** `src/lib/mcp/agentLoop/__tests__/capabilityTrack.test.ts`, `src/lib/mcp/agentLoop/__tests__/AgentLoopRunner.test.ts`, `src/lib/llm/providers/__tests__/nativeToolStreams.test.ts`, `src/lib/mcp/injection/promptBuilder.ts`, `src/lib/llm/providers/OpenAICompatibleProvider.ts`, `docs/llm-troubleshooting.md`.

- [x] Record the working-tree baseline, including the prior text-tool changes. Run `pnpm exec vitest run capabilityTrack resolveAgentToolCapability tool-call-config toolChannelBlock nativeToolStreams promptTrack.test AgentLoopRunner.test textToolCards`. Investigation baseline: 8 files / 103 passing tests. Preserve the old unknown-route behavior test for a genuinely unknown serializer.
- [ ] Add failing tests with a synthetic custom name, Qwen4-35B-A3B, an OpenAI-compatible adapter and enabled script/guide catalog. Use the real preference store with controlled storage promises, real injection and request builder, intercepted HTTP and a recording executor. Assert `tools` includes `skill__guide` and `script__run`, `tool_choice=auto`, no XML tutorial, and one native call/result ID pair. Separately pin the 207-character hybrid as an unreadable prompt fixture. Never use a captured payload.
- [x] Add a bounded diagnostic at the last serializer and decision boundary. Correlate round, preference read state, winning scope, requested mode, effective track, reason, adapter family, eligible and serialized real tool counts, no-op flag, choice class, native deltas, body counts and finish. Distinguish requested Disabled from prompt. Test with secret sentinels. Do not log the preference map or identifying endpoint data.
- [ ] Before changing settings on the affected phone, record the selected strategy and any higher-priority rule, then cold-start/send, select Native/save/send, restart/send. Compare save acknowledgment, persisted read, decision and wire facts. Classify missing save, stale initialization, key collision, rule shadowing, serializer omission or unknown; leave the historical cause open if the original state is unrecoverable. Do not delay automated repairs waiting for device access.

## Task 2 — P0: make preference identity and persistence reliable

**Files:** `src/store/toolCallPreferences.ts`, `src/lib/storage.ts` (reuse strict reads and check save result), `src/lib/provider/types.ts`, `src/lib/provider/ProviderRepository.ts`, `src/lib/provider/transform.ts`, `src/components/settings/AdvancedSettingsDialog.tsx`. Add a focused preference suite under `src/store/__tests__/`.

- [ ] Red tests: two custom instances sharing `unknown`; a custom instance containing OpenAI; display rename; mixed case and delimiter characters; model overrides; malformed model rule; load blocked/rejected; stale load following an edit; save returning false; restart; deletion and re-creation. Include an old Disabled preference and overlapping global, provider and model rules.
- [x] Replace inferred-family keys with a versioned map keyed by exact `ProviderEntity.name` and separately stored model selectors. Use safe map access, not concatenated ambiguous IDs. Reuse the repository primary key; never use `displayName`, icon seed, lower-cased family or URL. Keep credentials and verification out of sync. Invalidate deleted identities.
- [x] Migrate the existing `tool-call-preferences.json` non-destructively. Auto-map only provably unambiguous ownership; a shared `unknown` bucket is not proof even if one service remains today. Keep unresolved entries for user confirmation, do not fan out Native, and prevent any ambiguous Disabled scope from becoming executable. Write versioned data, read back, then mark migration complete. Retain old data for rollback, make restart idempotent and do not erase a newer user edit.
- [x] Introduce one awaited readiness boundary and serialized, acknowledged writes. Distinguish missing from unreadable settings, validate rules before matching, reject invalid saves visibly and prevent silent fallback on error. Test `pnpm exec vitest run toolCallPreferences capabilityTrack` plus `pnpm typecheck:tests`; verify failure recovery and two-instance isolation.

## Task 3 — P0: resolve the actual adapter and one policy decision

**Files:** `src/lib/llm/index.ts`, `src/lib/llm/strategy-factory.ts`, `src/lib/llm/interpreter.ts`, `src/lib/llm/types/tool-capability.ts`, `src/lib/llm/config/tool-call-config.ts`, `src/lib/mcp/agentLoop/resolveAgentToolCapability.ts`. Extract a pure route-aware resolver next to the existing capability logic; do not introduce another provider registry.

- [x] Red-test the real registry route, not a mock inferred from a name: custom OpenAI-compatible with and without keys, multi-provider per-model delegation, effort alias, known incompatible model, native-only adapter, unknown serializer, Ollama, LM Studio, Anthropic and Gemini. Check the actual adapter's serialization support before claiming native capability.
- [x] Define immutable input `{instanceKey, selectedModel, wireModel, adapterFamily, routeRevision, preferences, evidence}` and result `{requested, scope, track, verification, reason, renderMode}`. Use a discriminated blocked outcome for unavailable preferences or unsupported explicit Native. Reuse actual interpreter routing, including keyless and multi rules, without moving API secrets into the resolver. Pin the route for the run; reject inconsistent later routing before transport. Preserve Android photo recipient validation.
- [x] Implement the spec precedence. Auto + supported custom OpenAI-compatible serializer → Native unless explicit negative evidence or curated incompatibility applies. Unknown serializer → preserve compatible prompt fallback. No regex on a user-created name as protocol authority. Native rejection is visible, never a new prompt request. No `stop`, empty answer, auth failure, 429 or timeout is a reason to downgrade. Test changing only a label has no effect.
- [ ] Make existing capability helpers project the decision instead of consulting the store again. Distinguish static model support from actual settings. `pnpm exec vitest run capabilityTrack resolveAgentToolCapability tool-call-config strategyFactoryKeyRequirement` must pass with explicit assertions on both track and source.

## Task 4 — P0: atomically connect composition, history, wire and execution

**Files:** `src/lib/mcp/agentLoop/AgentLoopRunner.ts`, `src/lib/mcp/agentLoop/buildAgentPromptEnvelope.ts`, `src/lib/mcp/promptInjector.ts`, `src/lib/mcp/injection/InjectionManager.ts`, `src/lib/mcp/injection/types.ts`, `src/lib/mcp/injection/promptBuilder.ts`, `src/lib/llm/interpreter.ts`, `src/lib/llm/providers/OpenAICompatibleProvider.ts`, `src/lib/chat/stream/promptTrack.ts`.

- [ ] Red-test an override changing between prompt assembly and transport. Presently the builder and runner independently resolve the mode, and the runner combines two native flags with a nonempty catalog. Assert exactly one run decision, no XML/native mix and no mode with an advertised action but no route to issue it.
- [x] Resolve before initial injection. Pass the decision, not a recomputed boolean, to builder, history renderer and stream track. Allow tool discovery to refresh the eligible catalog, not the protocol. Recheck permissions at dispatch. If the real catalog becomes empty, send a no-tools request with no action instructions, not a text downgrade. Remove unverified claims of endpoint inability. Keep disabled, regeneration and answer-only restrictions stronger than the chosen protocol.
- [ ] Verify final HTTP bodies after parameter policy and proxy handling. Native → real typed schemas and structured history; Prompt → no real schemas, one tutorial, text history; Disabled → no executable definitions, tool hints or actions. Explicitly exercise the interpreter's no-op compatibility exception and prove it cannot execute. Never strip native tool-result pairing, change grants or parse native prose into actions.
- [x] Replay synthetic guide → simulated result → script → simulated result → final answer with search on/off; verify IDs, one card and one committed request per action, no XML and zero extra recovery. Add denial, plan-only, cancellation, truncation, two identical calls with distinct native IDs, old images and adversarial text in reasoning/tool results. Gate with `pnpm exec vitest run nativeToolStreams runtimeEnvironmentBlock toolChannelBlock AgentLoopRunner.test promptTrack.test textToolCards ScriptRunAdapter toolRisk streamTruncated recoveryProjection`.

## Task 5 — P0: make the choice inspectable on both platforms

**Files:** `src/components/settings/AdvancedSettingsDialog.tsx`, `src/components/settings/ProviderModelItem.tsx`, `src/components/settings/ProviderSettings.tsx`, `src/lib/chat/notExecutedCard.ts`, `src/i18n/types.ts`, `src/i18n/locales/zh-CN.ts`, `src/i18n/locales/en-US.ts`, `docs/llm-troubleshooting.md`.

- [x] Test Auto, explicit Native, model shadowing, failed save, pending migration and disabled. Show the selected mode, actual mode for a selected model, reason and verification separately; do not show a static badge as a verified endpoint. Without a model selected, label provider defaults as defaults. Provide retry on settings failure, not silent success.
- [x] Show concise non-execution status with the attempted operation only when safely identified. Keep raw protocol details collapsed, never recommend enabling Native if it was requested, and never imply an operation succeeded. Verify narrow Android layouts, long labels, desktop keyboard access, Chinese and English.
- [ ] On phone and desktop check the same instance after restart and an unrelated instance before and after changing the choice. Compare UI to the safe wire counters from Task 1. Run `pnpm check:i18n` and `pnpm check:i18n-unused`.

## Task 6 — P1: optional live capability test

- [x] Build an opt-in probe using the same adapter and request builder, outside the agent execution path. Show destination, model, possible cost and two-request limit. Mock real HTTP for CI. Request only `chatless_capability_probe(value: integer)` with value 37, auto choice and streaming. Demand exactly one correct call and ID, then return a generated synthetic receipt with the same ID and check the final answer. Never execute model output or include a real catalog, history, photo or private prompt. Stop on cancellation, unexpected tool, invalid args or transport failure.
- [x] Distinguish full success, partial support, explicit unsupported protocol and inconclusive. Never auto-change explicit preferences. Scope evidence locally to instance, destination revision, wire model and adapter/version; invalidate on relevant change and expiry. Verify timeout/auth rejection cannot poison Auto. No probes on startup or unrelated conversations.

## Task 7 — P1: prompt-only compatibility, not a native workaround

- [x] In `src/lib/llm/adapters/decodeTextCall.ts` and `src/lib/mcp/toolInstruction/formats/handlers/qwen.ts`, test the hybrid wrapper against canonical and direct forms. Only allow exact fields and unambiguous eligible tools; validate inner JSON, duplicates, types and limits. Ensure the prompt catalog actually includes the advertised Skill usage tools (currently added to definitions only for native usage). Do not expose new management actions. Never promote quoted, native or disabled content.
- [x] Treat one-shot format correction as a separate decision after measuring residual failures. Default to no retry. If later approved, only a wholly unreadable turn with zero committed, pending or uncertain actions can qualify. Never repair code or repeat a side effect. No new permission or automatic approval. Run `pnpm exec vitest run qwen.test ToolChannelParser promptTrack.test textToolCards ScriptRunAdapter`.

## Release and rollback

- [ ] Run `pnpm verify`, `pnpm check:docs-symbols` and `git diff --check` on the integrated tree. Record baseline, counts, skips and final package identity separately. Verify the full catalog on an authorized ARM64 device and desktop, including cold start and restart, Fibonacci, a normal no-tool answer, explicit Prompt/Disabled, denied grant and an incompatible endpoint. Use offline fixtures unless live access is approved. Keep historical log attribution separate from new evidence.
- [ ] Stop rollout on cross-instance setting changes, silent fallback, duplicate dispatch, unsafe disabled migration, leaked media or mismatched tool IDs. Restore the last coherent composition/transport/stream slice together; do not re-enable two decoders. Keep migration data intact, block tools if old settings cannot represent current restrictions, and disable optional probes and hybrid support independently. No deployment or Git actions without separate authorization.

## Local execution record — 2027-01-02

- Baseline: 78 worktree entries, no staged changes; 103 tests in eight focused suites passed. No APK installation, new live inference, automatic replay, commit, push or release. The January 1 backend probes predate these changes.
- TDD: nine route failures and two composition failures initially; storage, mixed XML and card fixtures added separately. A subsequent red test caught an unacknowledged edit being copied into another write. The store now serializes read/modify/confirm for a single versioned snapshot, using a same-origin lock when available. A second-window simulation, restart, invalid rule, unusual key, migration, failed write and explicit confirmation are covered. No legacy family setting is considered unique on name alone; reselecting even Auto explicitly confirms just this instance. Legacy records stay intact. An unreadable preferences store blocks a run rather than assuming Auto.
- The runner resolves one route before composition. The two-argument capability helper remains a static compatibility preview, not the live agent path. Custom adapter constructors keep the repository key. Review prompted extra tests for a multi delegate selected by an effort alias, HTTP error status preservation and the request collection boundary. The bypass test injects a synthetic handler callback; it is not evidence of a prior real-world bypass. An actual delegate must pass the pinned route check before use.
- Separate tests cover the real Android catalog, the real provider serializer and paired guide/script continuation (fake HTTP, recording execution boundary, search on/off), a pinned decision across a setting change, the exact 207-character hybrid on the real prompt catalog and no executable catalog under Disabled. This is layered evidence, not a single unmocked phone-to-model run. Raw calls stay out of new diagnostics. Native delta counts are instrumented on the OpenAI-compatible transport.
- The opt-in test is currently for the OpenAI-compatible streaming adapter. It sends at most two synthetic turns. Only a complete receipt or explicit HTTP 400/422 unsupported-tools verdict is cached in memory for up to one hour; another model, endpoint or adapter cannot inherit that evidence. No background requests, automatic corrections or business tools. Explicit modes override probe evidence.
- Browser smoke: actual React advanced settings and production CSS, simulated route, probe and storage. Chinese at 360×792 and English at 1280×820: dialog content width matched scroll width (358 and 498 px respectively). Native → rejected Prompt save retained Native → Disabled showed Disabled. No desktop WebView, Android device or paid API used for these checks.
- Integrated `pnpm verify` exited 0 (428 test files passed, 5 skipped; 3,966 tests passed, 7 skipped; 34/34 pages built). No new i18n orphans. The local Xvfb wrapper selected a free display. Real device restart, preference attribution, exact full-catalog wire, card expansion by touch and live desktop smoke remain release gates. Do not overwrite the affected phone's old settings before recording the observed state.
