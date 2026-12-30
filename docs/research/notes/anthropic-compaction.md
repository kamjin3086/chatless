# Anthropic stack — how it compacts agent context, and what it does about summary distortion / goal drift

Research notes (not a product doc). Compiled 2026-12-29 with `curl` against primary sources only:
official Claude Code docs (`code.claude.com/docs`), Claude Developer Platform docs
(`platform.claude.com/docs`; `docs.anthropic.com` 301-redirects there), Anthropic engineering/news
blogs, the official cookbook, and strings extracted from the first-party npm distribution of
Claude Code (`@anthropic-ai/claude-code-linux-x64@2.1.358`, compiled binary — minified, not
human-readable source). Tag legend: **[doc]** official docs, **[news]** Anthropic news post,
**[blog]** Anthropic engineering/research blog, **[binary]** string found in the official Claude
Code binary v2.1.358 (first-party artifact; behavior inferred from strings, not from source),
**[changelog]** official Claude Code changelog, **[unverified]** flagged in the last section.

No blog aggregators or Medium posts used. Secondhand claims are marked as such.

---

## 0. Source inventory (all fetched 2026-12-29)

| ID | URL | What it is |
| -- | --- | ---------- |
| CW | https://code.claude.com/docs/en/context-window | "Explore the context window" — what loads, what survives compaction |
| HCC | https://code.claude.com/docs/en/how-claude-code-works | "When context fills up" section |
| MC | https://code.claude.com/docs/en/model-config | Auto-compact window, default thresholds, 400K-on-1M |
| SR | https://code.claude.com/docs/en/settings-reference | `idleCompaction`, `autoCompactWindow` |
| PC | https://code.claude.com/docs/en/prompt-caching | "Compacting the conversation" — how the summary request is made |
| TS | https://code.claude.com/docs/en/troubleshooting | "Auto-compaction stops with a thrashing error" |
| GL | https://code.claude.com/docs/en/glossary | "Compaction", "CLAUDE.md", "Auto memory" entries |
| MEM | https://code.claude.com/docs/en/memory | CLAUDE.md + auto memory |
| HK | https://code.claude.com/docs/en/hooks-guide | "Re-inject context after compaction" (SessionStart `compact` matcher) |
| CP | https://code.claude.com/docs/en/checkpointing | "Rewind and summarize" |
| SA | https://code.claude.com/docs/en/sub-agents | Subagent auto-compact window, forks |
| SDK-LOOP | https://code.claude.com/docs/en/agent-sdk/agent-loop | SDK "Automatic compaction" |
| SDK-SUB | https://code.claude.com/docs/en/agent-sdk/subagents | SDK subagent context isolation |
| SDK-SKILLS | https://code.claude.com/docs/en/agent-sdk/skills | "Compact history with /compact" |
| CHG | https://code.claude.com/docs/en/changelog | Official changelog |
| CMP | https://platform.claude.com/docs/en/build-with-claude/compaction | Platform compaction overview |
| CMP-OD | https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand | On-demand compaction |
| CMP-TH | https://platform.claude.com/docs/en/build-with-claude/compaction-threshold | Threshold compaction + default prompt |
| CMP-KRT | https://platform.claude.com/docs/en/build-with-claude/compaction-keep-recent-turns | Keep recent turns word for word |
| CMP-BG | https://platform.claude.com/docs/en/build-with-claude/compaction-background | Background compaction |
| CMP-TB | https://platform.claude.com/docs/en/build-with-claude/compaction-thinking-blocks | Compaction + preserved thinking |
| CE | https://platform.claude.com/docs/en/build-with-claude/context-editing | Tool-result + thinking clearing, SDK compaction default prompt |
| PE | https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-1 | "Tell the model what to preserve in compaction summaries" |
| MT | https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool | Memory tool |
| MAM | https://platform.claude.com/docs/en/managed-agents/memory | Managed-agent memory stores |
| BLOG-CE | https://www.anthropic.com/research/effective-context-engineering-for-ai-agents | "Effective context engineering for AI agents" (the `/engineering/...` URL 301s to `/research/...`) |
| BLOG-HR | https://www.anthropic.com/research/effective-harnesses-for-long-running-agents | "Effective harnesses for long-running agents" (Nov 26, 2025) |
| NEWS | https://www.anthropic.com/news/context-management | Context editing + memory tool launch post |
| COOK | https://platform.claude.com/cookbook/tool-use-memory-cookbook | Official "Memory & context management" cookbook |
| BIN | npm `@anthropic-ai/claude-code-linux-x64@2.1.358` → `package/claude` (ELF); strings extracted with `strings -n 12` + targeted `dd` windows | First-party binary strings |

---

## 1. Claude Code `/compact` and automatic compaction

### What triggers it

- Auto-compact window = how full the context gets before Claude Code compacts. Default: compact at
  the model's context limit, except: Sonnet 4.6 / Opus 4.6 without extended context compact at the
  200K boundary; current 1M-native models (Fable, Sonnet 5+, Haiku 5.5, Opus 4.7+) default to
  `auto` = 400K (compaction actually runs at ~367K); `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` forces
  200K; unrecognized model IDs compact at the assumed window. **[doc]** MC
  (#context-window-and-auto-compaction, #default-auto-compact-thresholds,
  #compaction-near-400k-on-a-1m-model)
- Overridable per session/model/every-model via `/autocompact <tokens>` (≥100K),
  `autoCompactWindow` setting, `--autocompact` flag, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` env var
  (env wins over all). Per-subagent window via the subagent's `autoCompactWindow` field (≥100K).
  **[doc]** MC, SR (#autocompactwindow), SA (#subagent-auto-compact-window)
- Idle compaction: on by default when an interactive session on 1h prompt-cache TTL has ≥200K tokens
  (threshold changeable) and ~1h idle; next message sends the summary instead of the whole
  conversation; notices `Compacted while idle, before the prompt cache expired` /
  `Resumed from a summary to save usage`. **[doc]** SR (#idlecompaction); **[binary]** same strings
  plus `Compacted because the prompt cache expired, using a summary written earlier`
- Manual: `/compact`, optionally with a focus: `/compact focus on the auth bug fix` — "The summary
  keeps what you choose instead of what the automatic pass guesses is important." **[doc]** CW
  (#when-your-context-fills-up)
- `/rewind` → "Summarize from here" / "Summarize up to here" compress a chosen range and leave a
  "Summarized conversation" marker. **[doc]** CP (#rewind-and-summarize)

### How the summary request is made

- Compaction sends a **separate request** that repeats the conversation's system prompt, tools, and
  the history being summarized, and ends with a summarization instruction. With a warm cache it
  reads the prefix from cache, so a mid-session `/compact` costs a fraction of what the context size
  suggests. Compaction invalidates the conversation cache layer; project context (CLAUDE.md, auto
  memory, unscoped rules) is reloaded from disk and re-cached. **[doc]** PC
  (#compacting-the-conversation)
- Fallback-model guardrail: a compaction fallback chain "won't fall back to a model with a smaller
  context window than the primary's, since summarizing there would cut off part of the conversation
  first." **[doc]** MC (model-chain section)

### What is preserved (the survival table) **[doc]** CW (#what-survives-compaction)

| Mechanism | After compaction |
| --- | --- |
| System prompt + output style | Still apply |
| Project-root CLAUDE.md + unscoped rules | Reloaded from disk |
| Auto memory | Reloaded from disk |
| Skill descriptions | Rebuilt and reloaded (v2.1.304+) |
| Git status snapshot | Fresh one read from the repo |
| Plan-mode plan | Reloaded from disk |
| `paths:`-scoped rules, subdirectory CLAUDE.md / rules | Reloaded on demand (can still be summarized away) |
| Files read/edited | v2.1.345+: paths of up to **five most recently modified files** so Claude can re-read them |
| Invoked skill bodies | Added back up to per-skill + total token limits; oldest dropped first; truncation keeps the file start |
| Background commands / subagents | Keep running; Claude is reminded which are still running |
| Hook-added context | Summarized with the rest |
| SessionStart hooks matching `compact` source | Run, and their output is added to the compacted context |

- What is dropped: "detailed instructions from early in the conversation can get lost" / "may be
  lost"; the summary "keeps your requests and key code snippets". **[doc]** HCC (#when-context-fills-up)
- Worked token example: 22,225 tokens before `/compact` → 10,195 after, of which the conversation
  summary is 1,725 tokens. **[doc]** CW (token accordion)
- Guidance: persistent rules belong in CLAUDE.md because it survives and is re-read fresh; a
  "Compact Instructions" section in CLAUDE.md (or `/compact` with a focus) controls what's
  preserved. **[doc]** HCC, GL (#compaction, #claude-md: "Project-root CLAUDE.md survives
  compaction and is re-read fresh from disk afterward")

### What the compaction prompt asks the model to write **[binary]** BIN

The bundled prompt (v2.1.358) asks for a summary with these sections, verbatim fragments:

1. "Your task is to create a detailed summary of the conversation so far, paying close attention
   to the user's explicit requests and your previous actions."
2. "Note any security-relevant instructions or constraints the user stated (e.g., sensitive files
   or data to avoid, operations that must not be performed, credential or secret handling rules).
   These MUST be preserved verbatim in the summary so they continue to apply after compaction."
3. Sections: "1. Primary Request and Intent … 2. Key Technical Concepts … 3. Files and Code
   Sections (… include full code snippets … why this file read or edit is important) … 4. Errors
   and fixes (… especially if the user told you to do something differently) … 5. Problem Solving
   … 6. All user messages (List ALL user messages that are not tool results … Preserve any
   security-relevant instructions or constraints verbatim …) … 7. Pending Tasks … 8. Current Work
   (… precisely what was being worked on immediately before this summary request …) … 9. Optional
   Next Step …"
4. Anti-drift guardrail on section 9: "IMPORTANT: ensure that this step is DIRECTLY in line with
   the user's most recent explicit requests, and the task you were working on immediately before
   this summary request. … Do not start on tangential requests or really old requests that were
   already completed without confirming with the user first. If there is a next step, include
   direct quotes from the most recent conversation showing exactly what task you were working on
   and where you left off. This should be verbatim to ensure there's no drift in task
   interpretation."
5. Resume guardrail: "Pick up the last task as if the break never happened. (the full transcript
   mentioned above still has it)"
6. Escape hatch to the full transcript: "If you need specific details from before compaction (like
   exact code snippets, error messages, or content you generated), read the full transcript at:
   <path>" — the summary carries a pointer to the on-disk transcript instead of every detail.
7. User-instruction channel: the prompt embeds examples of how CLAUDE.md instructions are injected —
   "<example>## Compact Instructions When summarizing the conversation focus on typescript code
   changes and also remember the mistakes you made and how you fixed them.</example>" and
   "# Summary instructions … Include file reads verbatim." — with the guard "There may be
   additional summarization instructions provided in the included context. If so, remember to
   follow these instructions when creating the above summary."
8. Injection defense for that channel: "Everything else in the instructions above still holds. This
   paragraph is about how to write this summary. The user did not write it."
9. Re-compaction rule: when an earlier summary is already in the conversation, "An earlier summary
   is only a passage of a user-role turn that begins with …" (the new summary supersedes it; the
   rule tells the model not to treat the old summary as original history).
10. A second prompt variant exists for summaries placed at the start of a continuing session:
    "This summary will be placed at the start of a continuing session; newer messages that build on
    this context will follow after your summary (you do not see them here). Summarize thoroughly so
    that someone reading only your summary and then the newer messages can fully understand what
    happened and continue the work." (same 6 content sections + security-verbatim rule)
11. Also: "The next context cannot see what happened here, so record in the summary each check that
    was run and what it showed, pass or fail, and anything you changed that you did not create."

Note: "Continue from where you left off" as an exact phrase exists in the binary, but in
session-migration ("This session moved to a new runner…") and output-limit-continuation contexts,
not the compaction prompt; the compaction guardrail is the "Pick up the last task as if the break
never happened" line above. A changelog entry confirms the carry-on instruction existed: "Fixed
Claude being told to carry on with its last task and ask you nothing after `/compact`, or when a
compaction runs just before your new prompt." **[changelog]** CHG

### Guardrails against information loss / drift (Claude Code) **[doc]** unless noted

- CLAUDE.md + auto memory survive and are re-injected from disk (see table). **[doc]** CW, GL
- SessionStart hook with `compact` matcher re-injects critical context after every compaction
  ("This can lose important details. Use a `SessionStart` hook with a `compact` matcher…").
  **[doc]** HK (#re-inject-context-after-compaction)
- Summary points at the full transcript file for re-reading. **[binary]** BIN
- Security constraints must be preserved verbatim. **[binary]** BIN
- Next-step section must quote the recent conversation verbatim "to ensure there's no drift in task
  interpretation". **[binary]** BIN
- Thrashing circuit breaker: "If a single file or tool output is so large that context refills
  immediately after each summary, Claude Code stops auto-compacting after a few attempts and shows
  an error instead of looping." Error text: "Autocompact is thrashing: the context refilled to the
  limit within 3 turns of the previous compact, 3 times in a row." Recovery: read large files in
  chunks, `/compact` with a focus that drops the large output, move large-file work to a subagent,
  `/autocompact 1M`, `/clear`. **[doc]** HCC, TS (#auto-compaction-stops-with-a-thrashing-error);
  **[binary]** same string + flags `tengu_auto_compact_circuit_breaker`,
  `tengu_auto_compact_rapid_refill_breaker`
- Subagents keep large reads out of the parent window entirely (see §4). **[doc]** CW, HCC
- Changelog guardrails: "Changed compaction so that uploaded files, downloads and saved tool
  results are no longer re-attached afterwards; Claude can read them again when it needs them";
  "Improved compaction on Bedrock, Vertex and Foundry …: Claude is told which skills were cut
  short, so that it can load them again"; "Improved compaction speed: `/compact`, auto-compact and
  `/rewind` now write the summary directly, without a draft first"; "Improved todo list handling
  during compaction" (v1.0.11, 2025-06-04). **[changelog]** CHG

---

## 2. Microcompaction / context editing, thresholds, order of operations

### Platform "context editing" (the documented API-level mechanism) **[doc]** CE

- `clear_tool_uses_20250919`: "clears tool results when conversation context grows beyond your
  configured threshold … clears the oldest tool results in chronological order … replaces each
  cleared result with placeholder text". Optional `clear_tool_inputs: true` also clears tool-call
  parameters; default keeps Claude's original tool calls visible.
- Defaults: `trigger` = 100,000 input tokens (or `tool_uses` count); `keep` = **3 most recent tool
  use/result pairs** ("The API removes the oldest tool interactions first, preserving the most
  recent ones"); `clear_at_least` (minimum tokens per activation, cache-invalidation awareness);
  `exclude_tools` (never clear).
- `clear_thinking_20251015`: clears thinking blocks from earlier turns; `keep` options
  (e.g. `thinking_turns: 2`) preserve recent thinking "to maintain reasoning continuity".
  Ordering rule: "you must list the `clear_thinking_20251015` strategy first in the `edits`
  array."
- Server-side: "The API edits the context before the prompt reaches Claude. Your application keeps
  the full, unmodified conversation history." On preserved-thinking models, server-side context
  management never invalidates thinking blocks (client-side edits do).
- Tool-result clearing invalidates cached prefixes when it fires; `clear_at_least` exists to make
  the cache break worthwhile. Thinking-block clearing preserves the cache when blocks are kept.
- Async tools answered with `status: "running"` are never cleared.
- Memory-tool pairing: "As the context nears the clearing threshold, the API also warns Claude to
  save important information before it's cleared." On Opus 5.6 / Sonnet 5.6 that warning is not
  sent; use `exclude_tools` instead. (CE #using-with-the-memory-tool)
- Docs positioning: "For most use cases, server-side compaction is the primary strategy… The
  strategies on this page are useful for specific scenarios where you need more fine-grained
  control over what content is cleared." (CE #overview)

### "Microcompaction" in Claude Code itself **[binary]** BIN — term not in any public doc

- The word "microcompact" appears nowhere in the Claude Code or platform docs (verified via docs
  search + full-text greps of every relevant page). It exists in the binary as:
  - `microcompact_boundary` — a system-message subtype alongside `compact_boundary` (a distinct,
    lighter compaction event in the stream);
  - `tengu_time_based_microcompact` — a Statsig feature flag (time-based microcompaction), with
    telemetry "tengu_time_based_microcompact stall(s), total stall time:";
  - `compact_micro_keep_recent` — a flag implying microcompaction keeps recent messages;
  - placeholder `[Old tool result content cleared]` inserted in place of cleared tool results;
  - `[Orphaned tool result removed due to conversation resume]` for resume-time cleanup;
  - related telemetry flags: `tengu_tool_result_clearing_after_idle_planned`,
    `no_cleared_results_note`, `tool_inputs_kept_estimating_cleared_threw`,
    `too_much_old_thinking_lost`, `no_old_thinking`.
- Interpretation (inferred from strings, **not** from documented source): Claude Code runs a
  lighter, possibly time-based pass that clears stale tool results (and possibly old thinking)
  while keeping recent turns, distinct from full conversation summarization. The exact algorithm
  (which results, when, how many kept) is not verifiable from the binary strings.

### Order of operations (clear tool outputs before summarizing the transcript)

- **Not explicitly documented as a sequence anywhere I could find.** What is documented:
  - Platform: context editing is "applied before the prompt reaches Claude" (per-request,
    server-side). **[doc]** CE
  - BLOG-CE: "An example of low-hanging superfluous content is clearing tool calls and results –
    once a tool has been called deep in the message history, why would the agent need to see the
    raw result again? One of the safest lightest touch forms of compaction is tool result
    clearing, most recently launched as a feature on the Claude Developer Platform." — i.e.
    clearing is framed as the cheapest first line, with summarization as "the first lever" for
    heavier management. This is framing, not an explicit ordered pipeline.
  - Claude Code costs doc lists "compaction" and "clearing old tool results from context" as two
    separate expected prompt-cache rebuild events. **[doc]**
    https://code.claude.com/docs/en/costs (#prompt-cache-expected-rebuilds, line found via grep)
  - Binary: `microcompact_boundary` and `compact_boundary` are separate event types, consistent
    with microcompaction running as its own pass, but no documented ordering statement. **[binary]**
- **[unverified]** The specific claim "Claude Code clears old tool outputs before summarizing the
  whole transcript, as a documented order of operations" is not stated in any primary source I
  could reach. The closest primary statements are the two bullets above.

---

## 3. Memory tool / persistent memory (offloading instead of summarizing)

### Platform memory tool (`memory_20250818`, beta → stable) **[doc]** MT, NEWS

- "The memory tool lets Claude store and retrieve information across conversations in a directory
  of memory files… building up knowledge over time without keeping everything in the context
  window." File-based system under `/memories`; client-side: "Claude requests file operations, and
  your application runs them. You control where and how the data is stored."
- "Memory supports just-in-time context retrieval. Rather than loading all relevant information up
  front, an agent records what it learns in memory files and reads them back on demand. This keeps
  the active context focused on the current task, which matters for long-running sessions that
  would otherwise overwhelm the context window."
- "When the memory tool is enabled, Claude automatically checks its memory directory before
  starting a task."
- Commands (the patch-like operations): `view` (dir/file, line ranges), `create`, `str_replace`
  (exact `old_str` → `new_str` replacement; omitting `new_str` deletes), `insert`, `delete`,
  `rename`. No feature is called "memory patches" in the docs — `str_replace`/`insert` are the
  closest documented operations; Managed Agents memory stores add versioning/redaction
  (MAM #audit-memory-changes).
- Auto-injected system prompt when the tool is present (MT #prompting-guidance), verbatim:
  "IMPORTANT: ALWAYS VIEW YOUR MEMORY DIRECTORY BEFORE DOING ANYTHING ELSE. MEMORY PROTOCOL:
  1. Use the `view` command … to check for earlier progress. … As you make progress, record
  status / progress / thoughts etc in your memory. ASSUME INTERRUPTION: Your context window might
  be reset at any moment, so you risk losing any progress that is not recorded in your memory
  directory."
- Multisession pattern (MT #multisession-software-development-pattern): initializer session writes
  a progress log + feature checklist + startup script reference; later sessions open by reading
  those files ("restores the project state without re-exploring the code base"); each session
  ends by updating the progress log. "Work on one feature at a time. Mark a feature complete only
  after end-to-end verification…"
- Why offloading beats keeping/summarizing everything **[news]** NEWS: "reference previous learnings
  without having to keep everything in context"; measured (vendor claim, internal evals):
  memory tool + context editing = **+39%** over baseline on an internal agentic-search eval;
  context editing alone = **+29%**; 100-turn web-search eval: context editing "enabled agents to
  complete workflows that would otherwise fail due to context exhaustion—while reducing token
  consumption by 84%."
- Pairing with compaction (MT #using-with-compaction): "compaction keeps the active context small
  without client-side bookkeeping, and memory preserves the information that must survive
  summarization." Context editing + memory: Claude writes details to memory files, then looks them
  up after results are cleared (CE #using-with-the-memory-tool).

### Claude Code "auto memory" (the in-product counterpart) **[doc]** MEM, GL

- "Notes Claude writes for itself based on your corrections and preferences", per git repo under
  `~/.claude/projects/<project>/memory/`, shared across worktrees; four typed notes: `user`,
  `feedback`, `project`, `reference`; loads up to first 200 lines / 25KB of `MEMORY.md`; survives
  compaction (reloaded from disk); Claude "skips anything it can derive from the codebase" and
  anything CLAUDE.md already says; if the index exceeds limits Claude is told to rewrite it
  (one line per entry, detail into topic files). Subagents can have their own memory scope
  (`memory: user|project|local` in subagent frontmatter).
- In the Agent SDK, auto memory is loaded into the system prompt at session start and "The agent
  writes new memories there with the standard `Write` and `Edit` tools rather than a dedicated
  memory tool". **[doc]**
  https://code.claude.com/docs/en/agent-sdk/claude-code-features (auto-memory row)

### Why notes beat summarizing (Anthropic's stated reasoning) **[blog]** BLOG-CE, BLOG-HR

- BLOG-CE: "Structured note-taking, or agentic memory, is a technique where the agent regularly
  writes notes persisted to memory outside of the context window… This strategy provides persistent
  memory with minimal overhead. Like Claude Code creating a to-do list, or your custom agent
  maintaining a NOTES.md file, this simple pattern allows the agent to track progress across
  complex tasks, maintaining critical context and dependencies that would otherwise be lost across
  dozens of tool calls." And: "After context resets, the agent reads its own notes and continues…
  This coherence across summarization steps enables long-horizon strategies that would be
  impossible when keeping all the information in the LLM's context window alone."
- BLOG-HR: "compaction isn't sufficient" — Opus 4.5 on the Agent SDK in a loop across windows
  still fails at production-quality apps; two failure modes: (a) one-shotting until context runs
  out mid-implementation, leaving the next session "a feature half-implemented and undocumented";
  (b) later instances "look around, see that progress had been made, and declare the job done"
  (goal drift). "compaction … doesn't always pass perfectly clear instructions to the next agent."
  Solution: initializer agent (init.sh + `claude-progress.txt` log + initial git commit) and a
  coding agent that makes incremental progress and leaves structured updates; a 200+ item feature
  list marked "failing" so later agents know what "done" means; clean mergeable state at session
  end. The progress file + git history is "the key insight… for agents to quickly understand the
  state of work when starting with a fresh context window."

---

## 4. Claude Agent SDK / Developer Platform context management

### Agent SDK (Claude Code harness embedded in your app) **[doc]** SDK-LOOP

- "When the conversation approaches the auto-compact window, the SDK automatically compacts it,
  summarizing older history to free space and keeping your most recent exchanges and key decisions
  intact." Emits a `system` message with `subtype: "compact_boundary"` when it happens.
- "Compaction replaces older messages with a summary, so specific instructions from early in the
  conversation may not be preserved. Persistent rules belong in CLAUDE.md … rather than in the
  initial prompt, because CLAUDE.md content is re-injected on every request."
- Customization channels: (1) "Summarization instructions in CLAUDE.md: The compactor reads your
  CLAUDE.md like any other context… The compactor matches on intent, so the section header is
  free-form" — example section: "always preserve: the current task objective and acceptance
  criteria; file paths that have been read or modified; test results and error messages; decisions
  made and the reasoning behind them"; (2) `PreCompact` hook "before context compaction … archive
  full transcript before summarizing", receives `trigger` (`manual` | `auto`); (3) manual
  compaction by sending `/compact` as a prompt string.
- Long-running strategies: "Use subagents for subtasks. A subagent returns only its final response,
  so your main agent's context grows by a summary, not by the subtask's transcript." Plus
  selective tools, MCP tool-search deferral, low effort for routine tasks.
- `/compact` from the SDK: "reduces the size of your conversation history by summarizing older
  messages while preserving important context… reads the `compact_boundary` system message that
  reports the result." **[doc]** SDK-SKILLS (#compact-history-with-/compact)

### Sub-agent isolation (why a fresh window protects the parent) **[doc]** SDK-SUB, SA, BLOG-CE

- SDK-SUB: "Context isolation: each subagent runs in its own conversation, which starts fresh
  unless the subagent is a fork… intermediate tool calls and results stay inside the subagent;
  only its final message returns to the parent… The parent receives a concise summary, not every
  file the subagent read." Also parallelization, specialized instructions, tool restrictions.
- HCC: "A subagent starts fresh unless it's a fork, which starts with a copy of your conversation
  so far. Either way, the subagent's tool calls stay out of your context, and Claude gets back a
  summary when the subagent finishes."
- CW timeline: subagent research "handles the research in its own separate context window, so the
  large file reads stay out of yours. Only the summary and a small metadata trailer come back."
- BLOG-CE: "Each subagent might explore extensively, using tens of thousands of tokens or more,
  but returns only a condensed, distilled summary of its work (often 1,000-2,000 tokens)… the
  detailed search context remains isolated within sub-agents, while the lead agent focuses on
  synthesizing and analyzing the results." (cross-ref: "How we built our multi-agent research
  system", https://www.anthropic.com/research/multi-agent-research-system — linked from BLOG-CE,
  not fetched here)
- Claude Code subagents can carry their own `autoCompactWindow` (≥100K) and their own persistent
  memory scope. **[doc]** SA (#subagent-auto-compact-window, #enable-persistent-memory)

### Platform compaction (server-side, beta `compact-2026-09-04`) **[doc]** CMP, CMP-OD, CMP-TH

- Overview: "Compaction replaces the older turns of a conversation with a summary that Claude
  writes on the server… It keeps a long conversation or agent task inside the context window, and
  it keeps the active context small, because response quality degrades as a conversation grows."
  Two kinds: on-demand (you trigger; beta header `compact-2026-09-04`, top-level `compaction`
  parameter) and threshold (API triggers at your token threshold; `compact_20260112` edit in
  `context_management.edits`). "Use on-demand compaction wherever it is available."
- On-demand mechanics: separate compaction request → response contains one `compaction` block
  (summary text + `signature`); the block replaces the messages it summarizes and goes first in
  `messages`; "Remove exactly the summarized messages… Send exactly one `compaction` block on
  every later request." Two silent failure modes: block left out → "Claude gets no summary";
  summarized messages left in → "the API sends them to Claude again."
- What a summary can't carry (distortion guardrails): "Images, documents, `container_upload`
  blocks, and fetched URLs inside the summarized messages are gone once the block replaces them.
  Restate or re-upload anything a later turn still needs." Mid-conversation `role: "system"`
  messages inside the summarized range "are summarized too, so their text instructions stop
  applying once the block replaces them… If an instruction or effort level still matters, state it
  again in a `role: "system"` message" right after the next user turn.
- Re-compaction: "The new block summarizes the old summary and everything after it. From then on,
  send only the newest block." (CMP-OD #compact-again)
- Keep-recent-turns (CMP-KRT): no parameter sets which turns are kept — "You pick a cut point";
  kept turns "go back to Claude at full length" including thinking blocks; "Put the cut where no
  tool call is left open, with each tool call and its result on the same side."
- Background compaction (CMP-BG): request runs while work continues; swap the block in when it
  arrives; turns taken during the write "follow the block unchanged."
- Preserved thinking (CMP-TB): kept turns keep their thinking under conditions; "Thinking blocks
  from before a `compaction` block aren't carried forward, so the summary is all the model has of
  that earlier work." Client-side edits to earlier turns invalidate thinking; server-side
  compaction/context-editing do not (on preserved-thinking models).
- Threshold default prompt (CMP-TH #custom-summarization-instructions), verbatim: "You have written
  a partial transcript for the initial task above. Please write a summary of the transcript. The
  purpose of this summary is to provide continuity so you can continue to make progress towards
  solving the task in a future context, where the raw history above may not be accessible and will
  be replaced with this summary. Write down anything that would be helpful, including the state,
  next steps, learnings etc. You must wrap your summary in a <summary></summary> block." — "The
  default summarization prompt varies by model."
- Custom `instructions` "replaces that prompt entirely"; "In your `instructions`, say what the
  summary must retain and tell the model not to call tools." If the model calls a tool instead of
  writing the summary, `stop_reason: "tool_use"` → resend with instructions not to call tools.
  On Opus/Sonnet 5.6 the default prompt also "tells Claude to leave out values that your system
  prompt or system messages say not to reveal… Keep the rule that protects each value." With
  custom instructions on Fable 5.x/Mythos 5.x/Opus 5.6/5.5, "the following models summarize from
  the visible conversation alone, so details found only in earlier thinking blocks don't reach the
  summary. If the summary needs those details, keep the default prompt."
- SDK client-side compaction (`compaction_control`, TS/Ruby `tool_runner`; deprecated — "Anthropic
  recommends server-side compaction over SDK compaction"; removed in Python SDK v1.0): default
  summary prompt has 5 sections — "1. Task Overview (core request, success criteria, constraints)
  2. Current State (completed, files modified, artifacts) 3. Important Discoveries (constraints,
  decisions, errors resolved, failed approaches) 4. Next Steps (actions, blockers, priority)
  5. Context to Preserve (user preferences, domain details, commitments)" — full prompt text on
  CE (#default-summary-prompt) ends "Be concise but complete—err on the side of including
  information that would prevent duplicate work or repeated mistakes… Wrap your summary in
  <summary></summary> tags." Default `context_token_threshold` 100,000.
- Official guidance on what a summary must contain (PE
  #tell-the-model-what-to-preserve-in-compaction-summaries), verbatim: "Summarize the transcript
  inside <summary></summary> tags. Include relevant information in the summary such that this
  conversation will be continued by a new context window without needing to redo work or be
  reprovided with relevant constraints or context. Be sure to preserve: (1) any difficulties or
  problems that came up, and how they were handled or resolved; (2) any possibilities, options, or
  approaches that were raised, tried, or set aside, and why; (3) anything that was asked for,
  decided, agreed, ruled out, or established as a preference, constraint, or boundary — stated
  exactly; (4) exactly where things stand now — what has been covered, settled, or completed so
  far; (5) anything still open, unresolved, promised, or expected to happen next; (6) specific
  details that would be hard to reconstruct — names, numbers, dates, exact wording, links or
  references — kept exactly. Be complete on these even at the cost of length; keep everything else
  concise. Weight the two voices differently: keep what the user said, asked for, shared, or
  established carefully and close to their own words; your own explanations and reasoning can be
  condensed much further, to what they concluded or produced — as long as nothing in the six items
  above is dropped."
- PE also notes: "Compacting early to save cost can be the wrong trade-off between cost and
  intelligence, so experiment with later compaction points." And for client-side compaction on
  Fable 5.1: "replace the whole history with one summary message plus the new user turn, and
  nothing else" (no thinking carries over; model thinks afresh).

---

## 5. Anthropic engineering writing on context engineering (the "why")

All from BLOG-CE unless noted.

- **Context rot**: "as the number of tokens in the context window increases, the model's ability to
  accurately recall information from that context decreases… this characteristic emerges across all
  models. Context, therefore, must be treated as a finite resource with diminishing marginal
  returns."
- **Attention budget**: "LLMs have an 'attention budget' that they draw on when parsing large
  volumes of context. Every new token introduced depletes this budget… good context engineering
  means finding the smallest possible set of high-signal tokens that maximize the likelihood of
  some desired outcome."
- **Compaction as first lever**: "Compaction typically serves as the first lever in context
  engineering to drive better long-term coherence. At its core, compaction distills the contents
  of a context window in a high-fidelity manner, enabling the agent to continue with minimal
  performance degradation."
- **Claude Code specifically**: "In Claude Code, for example, we implement this by passing the
  message history to the model to summarize and compress the most critical details. The model
  preserves architectural decisions, unresolved bugs, and implementation details while discarding
  redundant tool outputs or messages. The agent can then continue with this compressed context
  plus the five most recently accessed files."
- **Tuning guidance (anti-distortion)**: "The art of compaction lies in the selection of what to
  keep versus what to discard, as overly aggressive compaction can result in the loss of subtle but
  critical context whose importance only becomes apparent later… Start by maximizing recall to
  ensure your compaction prompt captures every relevant piece of information from the trace, then
  iterate to improve precision by eliminating superfluous content."
- **Tool result clearing**: "once a tool has been called deep in the message history, why would the
  agent need to see the raw result again? One of the safest lightest touch forms of compaction is
  tool result clearing, most recently launched as a feature on the Claude Developer Platform."
- **Note-taking outside the compacted region**: "Like Claude Code creating a to-do list, or your
  custom agent maintaining a NOTES.md file, this simple pattern allows the agent to track progress
  across complex tasks, maintaining critical context and dependencies that would otherwise be lost
  across dozens of tool calls." The task/objective note that survives compaction is exactly this
  pattern; in Claude Code the documented survivors are CLAUDE.md, auto memory, plan-mode plans,
  skill bodies (budgeted), and the 5-most-recent-files pointer (CW table), plus the
  `claude-progress.txt` pattern from BLOG-HR and the memory-tool progress log from MT.
- **Sub-agents**: see §4.
- BLOG-HR adds the goal-drift evidence: compaction alone leaves agents one-shotting or declaring
  victory; durable state must live in files (feature list, progress log, git history) that every
  fresh window re-reads.

---

## 6. Could NOT verify from a primary source (flagged)

1. **"Microcompaction" as a documented Claude Code feature**: the term appears in no Anthropic
   doc. Verified only as binary strings (`microcompact_boundary`, `tengu_time_based_microcompact`,
   `compact_micro_keep_recent`, `[Old tool result content cleared]`). The clearing algorithm
   (what, when, how many kept) is not documented and not recoverable from minified strings.
2. **Explicit order of operations "clear old tool outputs before summarizing the whole
   transcript"**: no primary source states this sequence for Claude Code. Closest documented
   statements: context editing "applied before the prompt reaches Claude" (CE); BLOG-CE's
   "lightest touch" framing; the costs doc listing clearing and compaction as separate cache
   rebuilds. Treat the ordering claim as inference, not documentation.
3. **"Continue from where you left off" as the compaction guardrail**: the exact phrase exists in
   the binary only in session-migration and output-limit contexts. The compaction prompt's
   equivalent is "Pick up the last task as if the break never happened" + the verbatim-quote
   no-drift rule (BIN). A changelog entry confirms a "carry on with its last task and ask you
   nothing after /compact" instruction existed in some version.
4. **"Keep the last N messages" for Claude Code compaction**: no documented N for the summary
   itself. Verified "last N" forms: 5 most-recently-modified file paths (CW + BLOG-CE "five most
   recently accessed files"); `keep: 3` tool use/result pairs (CE default); developer-chosen cut
   point (CMP-KRT); `compact_micro_keep_recent` flag (BIN, undocumented).
5. **Memory "patches"**: no documented feature by that name. Closest: memory tool `str_replace` /
   `insert` commands (MT #tool-commands); Managed Agents memory-store versions/redaction (MAM).
6. **The full default compaction prompt set for threshold compaction**: CMP-TH publishes "one of
   the default prompts" and says the prompt "varies by model"; the complete per-model set is not
   published.
7. **Claude Code source**: the GitHub repo `anthropics/claude-code` ships issues/docs, and the npm
   package is a compiled binary (Bun-style ELF); prompt text above is extracted from v2.1.358
   binary strings — first-party artifact, but minified; section boundaries and exact wording of
   some fragments could not be double-checked against readable source.
8. **Platform docs model names**: docs reference future-dated models (Opus 5.6, Sonnet 5.6, Fable,
   Mythos…) and beta headers (`compact-2026-09-04`, `context-management-2025-06-27`); quoted as
   the primary sources state them, without independent confirmation of GA status.
9. **The 39%/29%/84% numbers** (NEWS) are Anthropic-internal evaluation claims, not
   independently measured; marked **[vendor]**.
10. BLOG-CE's referenced "How we built our multi-agent research system" article was not fetched;
    only its description in BLOG-CE is cited here.