# Platform-selected built-in skills refactor plan

Date: 2026-12-31
Status: proposed for implementation (not started)
Review: GO with revisions — reviewed against the current codebase; the revisions below are folded in.

## Goal

Make desktop platforms use the same built-in Skill mechanism that Android already uses, so task guidance is selected by platform and loaded on demand instead of living in PC-specific blocks of the shared prompt builder.

Keep platform behavior consistent at the architecture level:

```text
platform facts + mandatory contract (always on)
        ↓
platform-filtered built-in skill index (small, stable)
        ↓
skill__guide(id) loads the matching workflow on demand
        ↓
tool definitions, permissions and runtime checks stay authoritative
```

Android prompt isolation is already pinned in `src/lib/mcp/injection/__tests__/runtimeEnvironmentBlock.test.ts`; this refactor extends the same model to desktop and removes the remaining desktop hardcoded guidance without adding more `if (platform)` branches.

## Current implementation seams

- Built-in manifest: `src/lib/skills/builtin/sources.ts` plus `SKILL.md` files under `src/lib/skills/builtin/*/`.
- Platform filtering: `BuiltinSkillSource.platforms` in `src/lib/skills/types.ts` and `builtinSkillsForPlatform()` in `src/lib/skills/builtin/index.ts`. `SkillManager.builtinsHere()` already asks for the current platform on every platform, and `skillIndexBlocks()` is already injected into desktop prompts.
- Prompt assembly: `src/lib/mcp/injection/promptBuilder.ts`:
  - `runtime-environment` comes from `getShellGuidance()` in `src/lib/utils/runtimePlatform.ts`.
  - `git-guidance` is a separate hardcoded conversation block currently guarded away from Android.
  - `session-workspace` combines the dynamic selected path with static working-directory rules.
  - `capabilities` and `tool-channel` must list only platform-available servers (already platform-filtered for Android; keep this invariant).
- Fixed contract: `src/lib/mcp/prompt/agentContract.ts` holds cross-platform mandatory behavior and a small platform-specific location/background note.
- Skill display: `src/components/skills/skillDisplay.ts`, `src/components/skills/SkillCard.tsx`, `SkillDetailDialog.tsx`, `AndroidSkillsSection.tsx`; i18n keys live in `src/i18n/types.ts`, `src/i18n/locales/zh-CN.ts`, and `src/i18n/locales/en-US.ts`. **Desktop `SkillCard` currently renders raw `skill.name`/`skill.description`; it must use `skillDisplayCopy` before desktop built-ins are added.**
- Android guidance and budgets are pinned in `src/lib/android/__tests__/androidGuidanceBudget.test.ts`; manifest/index budgets are pinned in `src/lib/skills/__tests__/builtinSkills.test.ts`.

## Proposed built-in skills

Use `platforms: ['windows', 'macos', 'linux']` for desktop-only guidance. Keep bodies concise and model-facing English; the UI gets localized titles/summaries through `skillDisplayCopy`.

1. **`desktop-git`** — migrate the workflow portion of the current `git-guidance` block: `git`/`gh` through `shell__run`, authentication failure handling, commits and pull requests. The block should disappear from `promptBuilder`; only a short always-on fact that stdin is closed (commands that wait for input hang/fail) remains in the runtime environment block, so the agent does not have to discover that by hanging before it reads the skill.
2. **`desktop-shell`** — move desktop *workflow* guidance out of `getShellGuidance()`: shell selection/quoting examples, `shell__run` versus background `shell__start`, and reading long-running logs. Keep only the minimal platform fact/required shell binding in the always-on runtime block and tool schema.

Do **not** add `desktop-workspace`. The existing `session-workspace` block is conditional on a real attached working directory, is short, and contains permission-adjacent facts; a platform-scoped skill cannot be gated on that condition and would add always-on index noise. Leave `session-workspace` as-is; keep `@WorkDir`/path rules in the prompt and runtime checks.

Do not create a new skill for every tool. Tool schemas, permission rules, approval behavior, dynamic paths/mount state and critical truthfulness/contract rules stay in runtime/tool definitions. A skill is justified when it carries multi-step workflow guidance or replaces a repeated unconditional prompt block.

## Tasks

- [ ] **Task 1 — Pin the *current* platform matrix and budgets before moving text.**
  Extend `src/lib/skills/__tests__/builtinSkills.test.ts` with the current platform matrix: Android gets only Android skills; Windows/macOS/Linux get only sources declared for those platforms; unknown gets none unless declared without `platforms`. Pin the built-ins-only index budget per platform against `SKILL_INDEX_BUDGET_CHARS` (currently Android's three; desktop's two after this refactor). Do not pin post-refactor skill names/body content yet; those assertions belong with Tasks 2–3. Also pin current Android prompt isolation and current desktop prompt expectations in `src/lib/mcp/injection/__tests__/runtimeEnvironmentBlock.test.ts`; note that removing `git-guidance`/shell examples will require updating the existing assertions in that file and `src/lib/utils/__tests__/runtimePlatform.test.ts`.

- [ ] **Task 2 — Add desktop built-in skill sources and localize desktop cards.**
  Create `desktop-git/SKILL.md` and `desktop-shell/SKILL.md` under `src/lib/skills/builtin/`, with concise routing descriptions and bodies migrated from the existing prompt blocks. Register them in `BUILTIN_SKILL_SOURCES` with desktop-only `platforms`. Add `skillDisplayCopy` entries and zh-CN/en-US keys for their titles/summaries. Route `SkillCard` (and confirm `SkillsPage`/`SkillGrid`) through `skillDisplayCopy` so zh-CN users do not see raw English frontmatter; keep the existing per-card built-in badge and read-only behavior (no desktop built-in grouping UI is required by this plan; Android already has its grouped settings view). Keep model-facing skill bodies English.

- [ ] **Task 3 — Remove desktop prompt hardcoding (ship together with Task 2).**
  Delete the standalone `git-guidance` block from `promptBuilder.ts` and trim desktop `getShellGuidance()` to minimal platform facts plus the required shell binding. Preserve a one-line always-on stdin-closed fact in the runtime block for desktop (`stdin is closed; commands that wait for input hang or fail`). Leave `session-workspace`, `agent-contract` invariants, and permission/approval text in runtime prompts. Keep Android runtime facts and the pinned Android skill-use rule working. The shared `skills-index` standing line already tells desktop models to read a guide before acting; do not add a second desktop skill-use line or force artificial symmetry with Android's pinned rule.

  Tasks 2 and 3 must land together: between them desktop would briefly have both the hardcoded block and the new skill guidance, violating the no-duplication constraint. Removing `git-guidance` also means the `unknown` platform loses desktop git/shell workflow guidance because it is not in `platforms: ['windows','macos','linux']`; state this consequence in the docs/tests and keep only runtime facts there.

- [ ] **Task 4 — Keep capability disclosure platform-accurate.**
  Preserve the fixed `capabilities` and `tool-channel` server derivation: never list `fs`/`shell` on Android, and list only actual available extension servers. Ensure desktop capability disclosure still includes its core servers and no Android servers. Add/retain tests for both native and prompt tracks; skills must not be used to hide missing tools.

- [ ] **Task 5 — Update docs and verify read-only display.**
  Update `docs/skills-architecture.md` (manifest list, count, desktop/Android split) and relevant maintenance notes. Confirm the desktop detail/card surfaces and Android grouped section display built-ins read-only with localized copy and no enable/edit/delete controls. No new toggle is added.

- [ ] **Task 6 — Verification and review.**
  Run targeted skill/prompt tests including `src/lib/skills/__tests__/builtinSkills.test.ts`, `src/lib/mcp/injection/__tests__/runtimeEnvironmentBlock.test.ts`, `src/lib/utils/__tests__/runtimePlatform.test.ts`, `src/lib/android/__tests__/androidGuidanceBudget.test.ts`, and skill localization/display tests. Run `pnpm verify:fast`, `pnpm check:docs-symbols`, `pnpm check:i18n-unused`, and `git diff --check`. Inspect actual composed blocks for Android, Linux, Windows and macOS, not only helper outputs. Update the plan checkboxes with evidence; leave implementation uncommitted unless separately authorized.

## Out of scope

Moving tool schemas, approval/permission logic, runtime availability checks, provider protocol details or critical truthfulness/contract rules into skills. Adding desktop tool functionality, changing Android behavior/tool names, adding remote MCP server documentation to built-in skills, adding desktop grouping UI, or translating model-facing prompts away from English.

## Risks and mitigations

- **Skill index budget:** only two desktop built-ins and three Android built-ins are visible per platform, so the built-ins-only budget is bounded; user-installed skills still share `SKILL_INDEX_BUDGET_CHARS` (1200) and may trigger the names-only rung on any platform. Pin the built-ins-only budget per platform; do not claim a static total budget for user-installed skills.
- **Model skips a guide:** keep short routing descriptions in the index and critical failure facts (including stdin-closed on desktop) in always-on runtime/contract blocks; add platform prompt tests verifying both triggers and fallback facts.
- **Behavior drift:** Tasks 2 and 3 ship together; never keep a rule in both a skill and the prompt builder. Preserve the existing `session-workspace` dynamic block and runtime permission enforcement.
- **UI leakage:** desktop `SkillCard` currently bypasses `skillDisplayCopy`; localize it first, test both locales and inherited read-only controls.
- **Unknown/platform fallback:** desktop skills are intentionally absent on `unknown`; runtime platform facts remain, and the docs/tests should state the behavior rather than silently relying on desktop-only platforms.
