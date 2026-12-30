# Pi compaction — how it works, and what it does about drift

Research notes (not a product doc). Compiled 2026-12-29 from the locally installed package
`@earendil-works/pi-coding-agent` at
`<global-node-modules>/@agegr/pi-web/node_modules/@earendil-works/pi-coding-agent/`
(called **PKG** below). Read: `pi/docs/compaction.md`, `pi/docs/sessions.md`, `pi/docs/session-format.md`,
`CHANGELOG.md`, `dist/core/compaction/{compaction,utils,branch-summarization}.js(.d.ts)`,
`dist/core/{agent-session,messages,session-manager}.js`,
`dist/modes/interactive/components/{compaction-summary-message,compacted-history-notice}.js`,
`pi/examples/extensions/{custom-compaction,trigger-compact}.ts`.
Upstream repo confirmed live at https://github.com/earendil-works/pi (`badlogic/pi-mono` 301-redirects
there; verified with `curl -sI`). Upstream TypeScript source and commit history were **not** fetched;
all source-level claims below are from the compiled-but-readable local dist, which the package docs
themselves point at ("For TypeScript definitions in your project, inspect
`node_modules/@earendil-works/pi-coding-agent/dist/`" — PKG `pi/docs/compaction.md`).

Companion note on the evidence side (loss/drift measurements): `compaction-drift-evidence.md`
in this directory.

---

## 1. Trigger rule

- Formula (docs, PKG `pi/docs/compaction.md` §"When It Triggers"):
  > Auto-compaction triggers when: `contextTokens > contextWindow - reserveTokens`
- Defaults (code, PKG `dist/core/compaction/compaction.js:53`):
  ```js
  export const DEFAULT_COMPACTION_SETTINGS = {
      enabled: true,
      reserveTokens: 16384,
      keepRecentTokens: 20000,
  };
  ```
- Who computes tokens: the client, not the provider. `shouldCompact(contextTokens, contextWindow,
  settings)` (`compaction.d.ts`); the token count comes from
  `estimateProjectedContextTokens(projection, branchEntries)` — the last assistant message's
  provider-reported `usage.totalTokens` when available, plus a chars/4 estimate
  (`estimateTokens`: "Estimate token count for a message using chars/4 heuristic. This is
  conservative (overestimates tokens).") for anything after it (PKG `dist/core/compaction/compaction.d.ts`).
  The threshold check is `_exceedsCompactionThreshold()` in `dist/core/agent-session.js:520`, and it
  bails when `model.contextWindow <= 0`.
- When it is checked (PKG `pi/docs/compaction.md` + `dist/core/agent-session.js`):
  1. **Between turns inside a run**: after tools finish and results are appended, before the next
     assistant response — `_compactBeforeNextAssistantResponse()` / `prepareNextTurn`
     (`agent-session.js:525`, doc: "Pi checks the canonical projected context after tools finish ...
     before starting the next assistant response").
  2. **Before a new user prompt** (`agent-session.js:1622-1626,1700` — "Check if we need to compact
     before sending (catches aborted responses)").
  3. **Overflow/length recovery**: "A provider context-overflow error or an early final
     `stopReason: \"length\"` can select one compact-and-retry recovery attempt"
     (`pi/docs/compaction.md`); `_checkCompaction()` + `_overflowRecoveryAttempted`
     (`agent-session.js:2581-2637`) — exactly one recovery attempt, then a user-facing error
     ("Context overflow recovery failed after one compact-and-retry attempt...").
  4. **Virtual-model routing**: the threshold is re-checked against the *routed* model inside
     `prepareRequest` (`agent-session.js:582-583`).
  5. **Manual**: `/compact [instructions]` → `AgentSession.compact()` (`agent-session.js:2420`),
     which is the same path extensions call via `ctx.compact()` (example:
     PKG `pi/examples/extensions/trigger-compact.ts`).
- Manual compaction refuses when the newest entry is already a compaction ("Already compacted") or
  there is nothing to compact (`agent-session.js:2437-2440`); `prepareCompaction()` likewise returns
  `undefined` if the last path entry is a compaction (`compaction.js` prepareCompaction).

## 2. Split rule / boundary choice

- Walk **backwards** from the newest entry accumulating per-message estimates until
  `>= keepRecentTokens` (default 20k), then cut at the first valid cut point at/after that index
  (`findProjectedCutPoint`/`findCutPoint`, PKG `dist/core/compaction/compaction.js` ~560-610;
  docstring: "Walk backwards from newest, accumulating estimated message sizes. Stop when we've
  accumulated >= keepRecentTokens. Cut at that point.").
- Valid cut points (doc, `pi/docs/compaction.md` §"Cut Point Rules"):
  > User messages / Assistant messages / BashExecution messages / Custom messages
  > (custom_message, branch_summary)
  > "Never cut at tool results (they must stay with their tool call)."
  The `.d.ts` adds: "Can cut at user OR assistant messages (never tool results). When cutting at an
  assistant message with tool calls, its tool results come after and will be kept." So tool-call /
  tool-result pairs are protected by construction: the boundary can only land before a call whose
  results follow it in the kept range.
- The cut normally lands at a **user-message boundary** (a turn). When one user span alone exceeds
  `keepRecentTokens`, the cut lands mid-span at an assistant message: `isSplitTurn = true`,
  `turnStartIndex` marks the span start, and the span is split into `turnPrefixMessages`
  (summarized separately) + kept tail (`pi/docs/compaction.md` §"Split user-message spans";
  `CutPointResult` in `compaction.d.ts`).
- On a repeated compaction, the new summarized span starts at the **previous compaction's
  `firstKeptEntryId`**, not at the compaction entry — "This preserves messages that survived the
  earlier compaction by including them in the next summarization pass as well"
  (`pi/docs/compaction.md`; `prepareCompaction()` sets `boundaryStart = prevCompactionIndex + 1`
  after resolving the retained tail, `compaction.js`).
- `tokensBefore` is "recalculated from the rebuilt, context-edited session projection before writing
  the new `CompactionEntry`" (`pi/docs/compaction.md`).

## 3. The summary prompts (verbatim, from PKG `dist/core/compaction/compaction.js` + `utils.js`)

System prompt (`utils.js`, `SUMMARIZATION_SYSTEM_PROMPT`):

```
You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.
```

User prompt, first compaction (`compaction.js`, `SUMMARIZATION_PROMPT`; the conversation is wrapped
as `<conversation>…</conversation>` above the instructions by `generateSummaryWithUsage`):

```
The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.
```

Update prompt, repeated compaction (`UPDATE_SUMMARIZATION_PROMPT` = header + `UPDATE_SUMMARIZATION_INSTRUCTIONS`):

```
The messages above are NEW conversation messages to incorporate into the existing summary provided in <previous-summary> tags.

Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

## Goal
[Preserve existing goals, add new ones if the task expanded]

## Constraints & Preferences
- [Preserve existing, add new ones discovered]

## Progress
### Done
- [x] [Include previously done items AND newly completed items]

### In Progress
- [ ] [Current work - update based on progress]

### Blocked
- [Current blockers - remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context, add new if needed]

Keep each section concise. Preserve exact file paths, function names, and error messages.
```

Split-turn prefix prompt (`TURN_PREFIX_SUMMARIZATION_PROMPT`, `compaction.js` ~669; wrapped as
`# Conversation … # Instructions …`):

```
The messages above are earlier context from an ongoing conversation. Later messages are stored separately and do not need to be reconstructed.

Create a concise checkpoint of the user's request and the progress shown above. This checkpoint will be placed before the later messages so the conversation can continue with the necessary context.

## Original Request
[What did the user ask for?]

## Progress So Far
- [Key decisions and work completed in these messages]

## Context Needed to Continue
- [Information from these messages needed to understand the later work]

Only summarize information explicitly present above. Do not infer or recreate later messages.
```

`/compact` custom instructions are appended as `\n\nAdditional focus: ${customInstructions}`
(`generateSummaryWithUsage`, `compaction.js`).

## 4. Cumulative recompression

- A new compaction **re-summarizes and merges into the existing summary**; it does not append a
  second summary. `generateSummaryWithUsage` picks `UPDATE_SUMMARIZATION_PROMPT` when
  `previousSummary` exists, wraps it in `<previous-summary>` tags, and the update rules say
  "PRESERVE all existing information ... If something is no longer relevant, you may remove it"
  (`compaction.js`). `previousSummary` comes from the previous compaction entry
  (`prepareCompaction`, `compaction.js`).
- Caveat: the merge is lossy-by-design — the model may drop "no longer relevant" items, and there is
  no mechanical check that preserved content survived (no verification step found in the dist).
- Split-turn case: `compact()` generates the history summary and the turn-prefix summary in two LLM
  calls and merges them as
  `${historyText}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixResult.text}`
  (`compaction.js`, `compact()`).
- Guardrails against bad summaries: `getSummarizationFailure()` rejects `stopReason: "length"`
  ("generation hit the token cap and the summary is incomplete") and errors; a summary containing
  tool calls throws ("Summarization attempted to call a tool") (`compaction.js`, `compaction.d.ts`).
  A length-stop "must not become a session checkpoint" (docstring).
- File tracking is cumulative across compactions: `extractFileOperations(messagesToSummarize,
  sourceEntries, prevCompactionIndex)` carries prior lists; output appended to the summary as
  `<read-files>` / `<modified-files>` XML blocks (`utils.js` `formatFileOperations`;
  `pi/docs/compaction.md` §"Cumulative File Tracking"). Extension-provided (`fromHook`) summaries do
  **not** carry file lists forward.

## 5. Storage in the session tree; UI; going back

- The compaction is a **new entry appended as a child of the current leaf**; nothing is deleted:
  `sessionManager.appendCompaction(...)` (`agent-session.js:2487`), entry type `"compaction"` with
  `summary`, `firstKeptEntryId`, `tokensBefore`, optional `usage`, `fromHook`, `details`
  (`pi/docs/session-format.md:128-134`). Example record (PKG `pi/docs/session-format.md:128`):
  `{"type":"compaction","id":"f6g7h8i9","parentId":"e5f6g7h8",...,"summary":"User discussed X, Y, Z...","firstKeptEntryId":"c3d4e5f6","tokensBefore":50000,"systemMessage":{...}}`
- Docs are explicit that history is retained: "It does not delete the original session entries"
  (PKG `pi/docs/sessions.md:56`); "Omitted raw entries remain stored but do not affect cut selection,
  summaries, checkpoints, or token estimates" (`pi/docs/compaction.md`).
- Context rebuild (`buildContextEntries`, PKG `dist/core/session-manager.js` ~194-232;
  `pi/docs/session-format.md:226-248`): the path is walked root→leaf; when a compaction entry is on
  the path, the LLM sees the compaction entry's `systemMessage` checkpoint + summary, then entries
  from `firstKeptEntryId` onward. Older summarized entries "are omitted" from the projection but
  remain in the file. Only the newest compaction contributes a summary; an older compaction entry
  retained inside the new kept range projects to zero messages (`session-manager.js`
  `buildSessionProjection` comment, ~270).
- `CompactionEntry.systemMessage` (newer sessions): "The replayed prompt sections and tool
  declarations at the compaction boundary; it becomes the leading system message of the compacted
  context" (`pi/docs/session-format.md:134`).
- What the model sees after compaction (PKG `dist/core/messages.js:7`):
  `COMPACTION_SUMMARY_PREFIX = "The conversation history before this point was compacted into the
  following summary:\n\n<summary>\n"` + summary + `"\n</summary>"`, delivered as a **user** message
  (`convertToLlm`, `case "compactionSummary"`). So pi does tell the model it was compacted, in the
  message itself, and the summary is placed early (right after system), not at the end.
- UI (PKG `dist/modes/interactive/components/`):
  - `compaction-summary-message.js`: a collapsed `[compaction]` box, "Compacted from N tokens (… to
    expand)"; expanding renders the summary as markdown under "**Compacted from N tokens**".
  - `compacted-history-notice.js`: after a *live* compaction the redrawn chat shows a top box
    "[earlier messages compacted] … Messages before this point (N tokens) were compacted into the
    summary below. /tree shows the full history."
  - Going back: `/tree` navigation to any retained entry; branch summarization exists precisely to
    carry context across branch switches (`pi/docs/compaction.md` §"Branch Summarization": summarize the
    abandoned branch, append a `BranchSummaryEntry` at the navigation point).
- CHANGELOG (PKG `CHANGELOG.md:53`) records the fix that added the top-of-chat notice: the redrawn
  chat used to give "no sign that earlier messages are gone after a compaction".

## 6. What is lost / knobs

- Lost (from docs + code):
  - Everything before `firstKeptEntryId` leaves the model's context except the summary
    (`pi/docs/compaction.md` diagram: "not sent to LLM").
  - Thinking/reasoning blocks: "Thinking blocks are omitted" from the serialized summarization input
    (`pi/docs/compaction.md`; `utils.js` comment: replayed thinking "is often not part of the model's
    live context ... Including it can make the summarization request larger than the context it
    summarizes").
  - Tool results are truncated to 2000 chars **in the summarization input only**
    (`utils.js` `TOOL_RESULT_MAX_CHARS = 2000`, marker "[... N more characters truncated]").
  - The update prompt lets the model drop stale items — summarization is generative, so drift risk
    is inherent; pi's mitigations are the strict format ("Preserve exact file paths, function
    names, and error messages"), the merge-not-append design, and cumulative file lists.
- Knobs (PKG `pi/docs/compaction.md` §"Settings", `pi/docs/settings.md`):
  - `compaction.enabled` / `reserveTokens` / `keepRecentTokens` in `~/.pi/agent/settings.json` or
    `<project>/.pi/settings.json`.
  - `compaction.modelOverrides`: per-`provider/modelId` `reserveTokens`/`keepRecentTokens`;
    fields fall back independently; `enabled` stays global.
  - Summary model is the **session model** by default (`_runDefaultCompaction` uses `request.model`,
    `agent-session.js:2396-2399`); a cheaper summarization model is an extension job —
    `pi/examples/extensions/custom-compaction.ts` swaps in `gemini-2.5-flash` via the
    `session_before_compact` hook and `ctx.modelRegistry.complete()`.
  - Extension hooks: `session_before_compact` (cancel or supply
    `{compaction:{summary,firstKeptEntryId,tokensBefore,usage,details}}`), `session_compact_failed`,
    `session_compact`, `session_before_tree` (`pi/docs/compaction.md`; event wiring in
    `agent-session.js:2443-2534`).
  - `/compact [instructions]` appends "Additional focus: …" to the prompt.

## 7. Tool-result / large-output handling ("microcompact" question)

- There is **no separate microcompact / old-tool-output-clearing pass** in pi. Nothing in the dist
  or docs clears or truncates already-persisted tool results in the live context outside of
  compaction (grep for `microcompact|purge|clear tool` found nothing; the only removal mechanism
  is the compaction projection itself, plus `context_edit` omission entries used by overflow
  recovery to hide a failed attempt — `agent-session.js` / `pi/docs/compaction.md` §"Overflow and
  Length Recovery Ordering").
- Large outputs are bounded **at ingestion** instead: the bash tool truncates to
  `DEFAULT_MAX_LINES` / `DEFAULT_MAX_BYTES` and "full output is saved to a temp file"; the tool
  result text then says "Output truncated. Full output: <path>" so the agent can re-read it
  (PKG `dist/core/tools/bash.js:195,263-278`; `dist/core/messages.js` `bashTruncationNote`).
  That is pi's answer to re-readability: pointer-to-file, not post-hoc eviction.
- Compaction-related context accounting fix: `!!` shell commands stopped counting toward the
  context estimate "even though the model never sees them" (PKG `CHANGELOG.md:270`).

## 8. Prompt-prefix stability / cache reuse

- Summarization calls explicitly **disable cache writes**: `cacheRetention: "none"` in
  `completeSummarization()` (`compaction.js`; comment: "Avoid cache writes for one-off summaries"),
  and docs: "Summarization requests disable prompt-cache writes because these one-off prompts are
  unlikely to be reused" (`pi/docs/compaction.md` §Overview).
- Pi does **not** try to keep the cached prefix stable across a compaction: the compacted context is
  rebuilt from the system checkpoint + summary + kept entries, so the prefix necessarily changes and
  the next request pays a cache miss. No code or doc claims otherwise; the only cache-related user
  surface is a transcript notice setting (`notices.cacheMisses`, `CHANGELOG.md:281-286`).
- The compaction entry stores a `systemMessage` snapshot so the rebuilt context can replay the exact
  prompt sections/tool declarations at the boundary (`pi/docs/session-format.md:134`) — this keeps the
  *system* portion deterministic, but says nothing about preserving the cached message prefix.

## 9. Drift-relevant design summary (pi-specific)

- The model is told, in-band, that history was compacted (`COMPACTION_SUMMARY_PREFIX`), and the
  summary is a *checkpoint for continuing work* ("another LLM will use to continue the work"), with
  Progress/Next-Steps structure aimed at goal continuity rather than faithful transcript.
- Anti-drift measures present: exact-format enforcement; "Preserve exact file paths, function
  names, and error messages" (twice, in both prompts); cumulative `<read-files>`/`<modified-files>`
  lists; split-turn handling that never reconstructs later messages ("Do not infer or recreate
  later messages"); length-stop/tool-call summaries rejected rather than persisted; recovery
  ordering that keeps abandoned attempts visible to extensions but omitted from context.
- Not present (vs. e.g. Manus-style recitation): no end-of-context restatement of the goal, no
  verbatim-preservation pass, no verification that the merged summary retained prior commitments —
  the update prompt's "PRESERVE all existing information" is the only guard, and it is a model
  instruction, not a check. (See companion note `compaction-drift-evidence.md` for the empirical
  side.)

## Unconfirmed / not verified

- Upstream TypeScript source and commit-level history/comments at
  https://github.com/earendil-works/pi (renamed from `badlogic/pi-mono`) were not read; the local
  dist is compiled from it and the package's own docs match it, but I did not diff them.
- The local package version was not pinned against a specific upstream tag.
- Whether any provider-side prompt caching survives a compaction in practice (only the
  `cacheRetention: "none"` write-disable is visible in code).