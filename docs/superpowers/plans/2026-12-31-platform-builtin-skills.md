# Platform-selected built-in skills implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Work through the checkboxes and record evidence. Keep changes uncommitted unless authorized.

**Goal:** Give each platform a coherent, reliable assistant. Share prompt assembly and the skill lifecycle, not the assumption that every device is a desktop.

**Architecture:** A shared composer combines the agent contract, a platform-owned description of the device, the current session, callable tools and a platform-filtered skill index. Platform-specific procedures ship as bundled skills. First-action constraints remain visible even when no guide can be read.

**Tech stack:** TypeScript, Next.js raw Markdown imports, Tauri, Zustand, Vitest.

**Design basis:** [Skills architecture](../../skills-architecture.md), [product constraints](../../agents/constraints.md), [prompt language](../../prompt-language.md). Baseline `17cb5d8`, 2026-12-31. The maintainer approved architecture and reliability over prompt savings. This supersedes the earlier cost-based hold.

## Execution record

Implemented on the working branch. The [platform matrix](../../acceptance/desktop-skills.audit.test.ts) exercises the real composer and manifest with stubbed disk and platform inputs, including an unavailable index and both overflow levels. The adapter test in `src/lib/mcp/pipeline/__tests__/desktopSkillGuide.test.ts` passes the IDs returned by list into guide. English and Chinese card and detail checks use server rendering; they are not device tests. The earlier simulation is superseded by real composition. Set `DESKTOP_SKILL_AUDIT=1` when running the matrix to print measurements without changing the verdict.

`pnpm verify:fast` and `pnpm build` passed. Live model routing, approval interactions and physical devices remain unverified. A test reading a guide by ID does not establish that a particular model will choose it unaided.

## Decision rules

1. Correctness, safety, usability and cross-platform consistency decide acceptance. If a model misses a guide, it must still have enough information to avoid an invalid or unsafe first action. Keep useful repetition across contract, platform facts, tool schema and guide.
2. The platform supplies knowledge, not permission. Never infer an installed executable, login, workspace, grant or server from an OS or skill. A guide cannot authorize a write or override plan-only mode. No new tools, dependencies, permissions, settings or automatic Git actions.
3. Measure size to detect surprises, not to veto a platform. The previous empty-library native simulation added 614 serialized characters on Linux/macOS and 160 on Windows. Those estimates are neither token counts nor quality measurements. Do not trade guidance for a smaller number. Keep the existing index fallback mechanism, not a requirement that the whole request shrink.

## Responsibilities and review focus

| Layer | Owner | Required behavior |
| --- | --- | --- |
| Shared contract | `src/lib/mcp/prompt/agentContract.ts` | Truthfulness, respecting user limits, denied operations, verification. Device identity and execution constraints come from platform context, including a neutral unknown fallback. |
| Platform context | `src/lib/utils/runtimePlatform.ts` and a platform prompt module beside the contract | Resolve content from `getRuntimePlatform()`; render each device's facts and guide routing. Do not confuse UA fallback with native capability detection (`isAndroidTauri()`). |
| Session and tools | `src/lib/mcp/injection/promptBuilder.ts` | Assemble blocks; keep real workspaces, attachments, plan-only, approval and tool disclosure dynamic. No Git tutorial or command cookbook in the shared builder. |
| Procedures | `src/lib/skills/builtin/sources.ts` and bundled Markdown | Android file work, organization and scripting; desktop Git/GitHub and shell operations. A new workflow normally needs a guide, manifest metadata, display copy and tests, not another builder branch. |
| Discovery | `SkillManager` and `src/lib/skills/skillIndex.ts` | Use the same inventory snapshot for discovery and routing. Prefer the matching guide for relevant work, not ordinary chat. Handle names-only, list-only, missing index and disabled tools without inventing calls. |
| User data and display | Skill manager, store, sync adapter and skill surfaces | Built-ins are read-only, localized and not synced. A same-ID user skill on another platform is still user-owned. |

## Task 1 — Protect user data and preserve the baseline

- [x] Capture the original focused baseline (10 files, 82 tests). In `src/lib/skills/__tests__/builtinSkills.test.ts` validate every source on its declared platforms, not just Android. Keep an unrestricted fixture and an explicit unknown case.
- [x] In `src/lib/skills/SkillManager.ts` distinguish global reservation for new installs from active ownership of existing records. Test platform collision, stale store protection, inactive local toggle/uninstall and recovery of a shadowed disk copy.
- [x] In `src/lib/sync/adapters/SkillAdapter.ts` exclude built-ins from collection, individual and existence reads without leaking same-ID tombstones. In `src/store/skillStore.ts` retain ownership across rehydration. Preserve normal user deletions and existing inbound protection.
- [x] In `src/components/skills/skillDisplay.ts` require built-in provenance before translating a known ID. Verify both local and remote collisions.

## Task 2 — Deliver platform workflows and localized discovery

- [x] Promote the two audit drafts into `src/lib/skills/builtin/` as `chatless-desktop-git` and `chatless-desktop-shell`, with one English `SKILL.md` each. Register raw imports only for Windows, macOS and Linux. Keep all three Android IDs and their workflows. No duplicate fixture source.
- [x] Git guide: inspect repository and user scope first, preserve unrelated changes, require authorization for commits/push/PRs, use non-interactive messages, distinguish missing programs, denial and credentials, direct login outside the tool and verify outcomes. A Git task should not require reading both guides.
- [x] Shell guide: distinguish Windows cmd and PowerShell from Bash, quote spaces correctly, avoid nested interpreters, prefer available file tools and use the selected workspace. Cover bounded foreground jobs and background start, execution ID, log tail, readiness, failures and intentional stop.
- [x] Add English and Simplified Chinese titles/summaries in `src/i18n/`. Make `SkillCard` and detail use the same copy. Search displayed text alongside raw name, ID, description and tags without storing translations. Preserve filters, counts and read-only behavior. Verify a locale switch and installed same-ID records.

## Task 3 — Assemble platform prompts consistently

- [x] Write failures against composed blocks before changing the builder. Take one platform reading for the contract and runtime block. Keep only the assembly call in the builder. Move platform-specific identity, shell and background facts out of the shared contract text. Preserve block order, workspace and time behavior.
- [x] On Windows keep explicit cmd/PowerShell choice, syntax distinctions, path quoting and no extra wrapper; on macOS/Linux retain explicit Bash. Preserve closed stdin, approval, non-interactive commands, authentication fallback, and long-running job rules without relying on the model reading a guide. Do not change the schema's optional `auto` semantics.
- [x] On Android preserve phone limits, no desktop paths, attachment requirements, and proactive guidance when callable. On unknown, identify the OS before choosing a shell; no desktop guide, desktop identity or assumed device capabilities. Do not grant native tools based on UA.
- [x] Couple guide hints to available, model-invocable built-ins on the current platform and a usable track. For a crowded index preserve a reliable route to matching guides without excluding user skills. Suppress dead hints on disabled or missing index. Keep normal questions free of forced tool calls.
- [x] Remove `git-guidance` and the command example renderer together with registration. Do not create a parallel skills registry, workspace guide or second tool selection policy.

## Task 4 — Acceptance and evidence

- [x] Exercise the real manifest, manager and `SkillUnifiedAdapter` list → guide path. Verify distinct bodies, unavailable-platform lookups, immutable writes, explicit requests, and user inventory overflow. The existing 1,200-character index should fit each bundled-only inventory with descriptions.
- [x] Replace the simulated hold audit with a real-composition matrix. Cover Windows, macOS, Linux, Android Tauri and unknown; native, prompt and disabled; clean and user-populated inventories. Check protocol and actual tool names, not just substring matches. The capability summary can abbreviate; the protocol must still route calls. Report size separately if useful.
- [x] Run focused skill, UI, sync, runtime, Android budget and prompt-language tests; `pnpm verify:fast`, `pnpm build`, `git diff --check`. Update `docs/skills-architecture.md` and `docs/README.md` with the shipped inventory and verification paths.
- [ ] When devices and a configured model are available, check ordinary chat, read-only Git status, a quoted path, background readiness, Android folder attachment, permission denial and both display locales. Include a small model. Record actual guide selection, first action, outcome and any limitations. Never substitute prompt tests for device or model evidence.

A behavior regression calls for correcting the affected context or skill and rechecking the workflow. A larger request by itself is not a regression in usability, accuracy or reliability.
