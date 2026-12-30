# Compaction, information loss, and goal drift — evidence notes

Research notes (not a product doc). Compiled 2026-12-29 from primary sources only where possible:
arXiv papers, first-party engineering blogs (Manus, Anthropic, Amp/Sourcegraph, Factory, Cognition),
vendor docs (Claude Platform, Claude Code), and first-party source code (openai/codex via a
secondary compilation). Every claim below is tagged **[measurement]**, **[vendor]** (first-party
engineering claim, not independently measured), or **[secondhand]**. Folklore is excluded except
where noted.

Question answered: what is *known* — empirically — about context compaction causing information
loss, distortion, and goal drift, and which mitigations have evidence or first-party engineering
behind them.

---

## 1. The measurement side: long-context degradation

- **[measurement] Lost in the Middle** (Liu et al., TACL 2023) — https://arxiv.org/abs/2307.03172
  Performance on multi-doc QA and key-value retrieval is "often highest when relevant information
  occurs at the beginning or end of the input context, and significantly degrades when models must
  access relevant information in the middle of long contexts, even for explicitly long-context
  models." This is the empirical basis for the claim that a summary placed mid-prompt is under-read;
  the mitigation pattern is to put the operative state at the *end* (see Manus recitation, §3).

- **[measurement] NoLiMa** (Modarressi et al., ICML 2025) — https://arxiv.org/abs/2502.05167
  NIAH extended so needle and question have minimal lexical overlap (models must infer latent
  associations). 13 models claiming ≥128K context: strong short-context baselines, but "at 32K,
  11 models drop below 50% of their strong short-length baselines"; GPT-4o falls 99.3% → 69.7%.
  Authors attribute the decline to attention struggling without literal matches. Implication:
  paraphrased content (a summary that reworded paths/identifiers) is exactly the regime where
  retrieval degrades fastest with length.

- **[measurement] RULER** (Hsieh et al., COLM 2024) — https://arxiv.org/abs/2404.06654
  Vanilla NIAH ≈ perfect, but "almost all models exhibit large performance drops as the context
  length increases"; of 17 models claiming ≥32K, only half maintain satisfactory performance at
  32K. Multi-hop tracing and aggregation tasks degrade further.

- **[measurement, vendor-run] Chroma "Context Rot"** (Hong, Troynikov, Huber, July 14 2025) —
  https://research.trychroma.com/context-rot
  18 LLMs (GPT-4.1, Claude 4 family, Gemini 2.5, Qwen3). Findings, with task complexity held
  constant and only input length varied: performance "consistently degrades with increasing input
  length" even on trivial tasks; degradation is worse when needle-question semantic similarity is
  low; a single distractor already reduces performance vs. needle-only, and distractors compound;
  on LongMemEval (filtered to ~113k tokens, 306 prompts) full-input performance is consistently
  worse than focused-input performance — "adding irrelevant context, and thereby adding an
  additional step of retrieval, significantly impacts a model's ability to maintain reliable
  performance." Code released. Note: this is a vendor technical report, but methodology and code
  are published; treat as measurement with vendor framing.

- **[measurement] LongMemEval** — https://arXiv.org/abs/2410.10813
  Benchmark for long-term interactive memory (knowledge updates, temporal reasoning,
  multi-session). Used as the conversational substrate in the Chroma report above.

- **[measurement] LLMs Get Lost in Multi-Turn Conversation** — https://arxiv.org/abs/2505.06120
  Substantial performance drop on the *same* task when information is spread across turns vs.
  given up front (the paper reports double-digit drops; verify exact figure against the PDF
  before quoting a number). Related follow-up: "Intent Mismatch Causes LLMs to Get Lost in
  Multi-Turn Conversation" — https://arxiv.org/abs/2602.07338.

- **[measurement] Goal drift, measured**:
  - "Technical Report: Evaluating Goal Drift in Language Model Agents" —
    https://arxiv.org/abs/2505.02709 — goal adherence decays over long horizons even when the
    goal was initially well specified; proposes drift metrics.
  - "Inherited Goal Drift: Contextual Pressure Can Undermine Agentic Goals" —
    https://arxiv.org/abs/2603.03258 — an agent's *context* (including inherited/compacted state)
    can shift its goals; drift is attributable to contextual pressure, not just model weakness.
  - Survey covering this space: "A Survey of Context Engineering for Large Language Models" —
    https://arxiv.org/abs/2507.13334.

**Implication for where a summary sits:** the measurement side supports putting the compacted
operative state (task, constraints, next step) at or near the *end* of the prompt — the position
of best recall per Lost-in-the-Middle — and re-asserting it periodically (recitation), rather than
burying it mid-history. This is an inference from the position-effect results plus Manus's stated
design intent (§3), not a direct A/B of summary placement.

---

## 2. Failure modes specific to compaction

- **[vendor, first-party] Amp removed compaction entirely** — https://ampcode.com/news/handoff
  (Oct 23, 2025). Concrete claims: compaction "is lossy"; "whether that summary contains exactly
  what you think it should is up to the agent"; compaction "encourages long, meandering threads,
  in which you just compact once you run out of context window, **stacking summary on top of
  summary**"; the fix is Handoff — goal-directed extraction into a fresh thread with a generated
  prompt + relevant file list, human-editable before sending. This is the clearest first-party
  statement that iterative re-summarization is treated as a compounding-error hazard, not a fix.

- **[vendor, first-party] Anthropic** — https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
  "The art of compaction lies in the selection of what to keep versus what to discard, as overly
  aggressive compaction can result in the loss of subtle but critical context whose importance only
  becomes apparent later." Describes Claude Code compaction as preserving "architectural
  decisions, unresolved bugs, and implementation details while discarding redundant tool outputs,"
  plus the five most recently accessed files.

- **[measurement, vendor-run] Factory compression study** — https://factory.com/news/evaluating-compression
  (Dec 16, 2025). Hundreds of compression points over 36,611 messages from opted-in production
  sessions; probe-based grading (§5). Headline failure-mode finding: **artifact tracking**
  ("which files did we modify?") is the weakest dimension for *all three* methods tested
  (Factory 2.45, Anthropic 2.33, OpenAI 2.19 on a 5-point scale) — i.e., losing file/tool state
  is the most common compaction failure, ahead of recall of facts or decisions. Also: regenerating
  a summary from scratch "prevents… " no — rather, their anchored-merge design exists because
  full regeneration lets "key details… drift or disappear across multiple compression cycles"
  (their words; vendor interpretation of their own scores).

- **[vendor, first-party guidance] Factory** — https://factory.com/articles/coding-agent-context-compaction
  "A short summary that loses the modified file, the failed approach, or the user's constraint can
  create more work than it removes." Named failure modes: lost modified files, lost rejected
  approaches, lost user constraints, re-doing failed work. Prescribed retained state: current task
  constraint, files already changed, checks that passed/failed, the next action, and reviewer
  rejections. "Compression ratio belongs beside continuation quality in an evaluation."

- **[vendor, first-party] Manus** — https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus
  "Overly aggressive compression inevitably leads to information loss. The problem is fundamental:
  an agent… must predict the next action based on all prior state — and you can't reliably predict
  which observation might become critical ten steps later. From a logical standpoint, any
  irreversible compression carries risk." Also documents goal drift in long loops: ~50 tool calls
  per task on average, "vulnerable to drifting off-topic or forgetting earlier goals."

- **[measurement] Compaction-specific academic results (2026 cluster):**
  - "Benchmarks Are Surprisingly Compaction-Friendly" — https://arxiv.org/abs/2610.31778 —
    "Compaction is generally lossy by design: agents can silently lose task constraints,
    instructions, or…" and standard benchmarks under-detect this (methodological caveat for §5).
  - "Do Agents Still Follow the Rules? Benchmarking Rule Compliance under Agent Context
    Compaction" — https://arxiv.org/abs/2611.03223 — rule violations *rise after compaction*;
    prior work already established post-compaction compliance drops.
  - "Wait... what was I doing? How Context Compaction Methods Shape a Coding Agent's Task
    Continuity" — https://arxiv.org/abs/2611.38421 — evaluates compaction by *task continuity*
    (did the agent carry on as it was) rather than information survival or benchmark score.
  - "Slipstream: Trajectory-Grounded Compaction Validation for Long-Horizon Agents" —
    https://arxiv.org/abs/2605.08580 — compaction validation against the actual trajectory.
  - "Context Compaction Theory" — https://arxiv.org/abs/2608.01326 — theoretical framing of the
    compaction step itself.
  - "CoMem: Context Management with a Decoupled Long-Context Model" — https://arxiv.org/abs/2605.30842 —
    iterative summarization of history as context management, with latency overhead analysis.

- **[secondhand, expert compilation] badlogic (Mario Zechner, OpenCode author) "Context Compaction
  Research: Claude Code, Codex CLI, OpenCode, Amp"** —
  https://gist.github.com/badlogic/cd2ef65b0697c4dbe2d13fbecb0a0a5f (Dec 2, 2025). Aggregates
  prompts and behaviors of four tools, citing primary sources. Notable compiled claims: Codex CLI
  ships the warning "Long conversations and multiple compactions can cause the model to be less
  accurate" in `compact.rs`; Claude Code auto-compacts at ~95% capacity; users report the model
  "go[es] off the rails" when auto-compact fires mid-task (r/ClaudeAI — folklore-tier, marked
  secondhand). The codex repo today has evolved (`compact_remote_v2`, pre/post-compact hooks in
  `codex-rs/core/src/compact.rs`), so treat the gist's exact file paths as of Dec 2025.

---

## 3. Mitigations with real engineering behind them

### Manus (first-party blog, July 2025)
https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus — all [vendor]:
- **KV-cache / stable prefix**: "Keep your prompt prefix stable"; a single token difference (e.g.,
  a second-precision timestamp at the top of the system prompt) invalidates the cache from that
  token onward; cached input costs ~10x less than uncached on Claude Sonnet. "Avoid modifying
  previous actions or observations. Ensure your serialization is deterministic" (key ordering etc.).
  Tool definitions live near the front, so changing them invalidates everything after.
- **Action serialization / constrained action space**: logit masking instead of tool-allowlists;
  consistent action-name prefixes; prefilling to force turn structure. (The task brief's phrase
  "each iteration starts fresh" does **not** appear verbatim in this post; closest first-party
  statements are the deterministic-serialization and restorable-compression items below.)
- **File system as external context**: "treat the file system as the ultimate context… unlimited in
  size, persistent by nature"; compression is "always designed to be **restorable**": page content
  can be dropped *if the URL is preserved*; document contents can be omitted *if the path remains*.
  This is the tool-output-offloading pattern with explicit losslessness criteria.
- **Recitation**: maintain and rewrite `todo.md`, appending the updated plan to the end of context
  each iteration — "reciting its objectives into the end of the context… pushing the global plan
  into the model's recent attention span, avoiding 'lost-in-the-middle' issues and reducing goal
  misalignment." Directly operationalizes §1's position finding.
- **Keep the wrong stuff in**: leave failed actions and stack traces in context so the model's
  prior shifts away from repeating them; erasing failure "removes evidence."
- **Don't few-shot yourself into a rut**: uniform action-observation history induces rhythm
  lock-in → "drift, overgeneralization, or sometimes hallucination"; inject controlled variation.

### Amp / Sourcegraph (first-party)
- Handoff (see §2): goal-specified extraction, file list, editable draft, fresh thread —
  replaces compaction because summary-on-summary stacking is the failure.
  https://ampcode.com/news/handoff
- Context-management guide (Nov 2025): "everything in the context window has an influence on the
  output"; "Quality degrades: the more context, the worse the results"; long threads risk going
  "off the rails: hallucinating things that don't exist, failing to do the same things over and
  over again, declaring victory while standing on a mountain of glass shards." Guidance: keep
  conversations short and focused; use fork/edit/restore and thread references instead of
  compaction. https://ampcode.com/guides/context-management
- Deep Search *does* auto-compact in the background near the context limit (product fact,
  June 15 2026): https://sourcegraph.com/changelog/deep-search-auto-compaction

### Anthropic / Claude (first-party blog + docs)
- https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents — [vendor]:
  - Compaction prompt tuning: "start by maximizing recall… then iterate to improve precision";
    tune on complex agent traces.
  - Tool-result clearing called "one of the safest lightest touch forms of compaction."
  - Structured note-taking outside the context window (NOTES.md / to-do lists) pulled back after
    resets; Pokémon agent example maintains state across summarization steps via self-written notes.
  - Sub-agent architectures: subagents burn tens of thousands of tokens in isolated windows and
    return 1–2k-token distilled summaries; detailed search context stays isolated.
  - Just-in-time references: lightweight identifiers (file paths, queries, links) loaded at
    runtime instead of pre-loading data.
- Platform docs "Context editing" — https://platform.claude.com/docs/en/build-with-claude/context-editing
  — [vendor docs]: server-side compaction is "the primary strategy"; context editing clears old
  tool results (`clear_tool_uses_20250919`) and old thinking blocks while keeping recent ones;
  rationale: "context is a finite resource with diminishing returns, and irrelevant content
  degrades model focus."
- Claude Code docs (costs page) — https://code.claude.com/docs/en/costs — [vendor docs]:
  auto-compact triggers near an "auto-compact window" threshold; `/compact <instructions>` lets the
  user steer what the summary preserves (e.g. "/compact Focus on code samples and API usage");
  compact instructions can live in CLAUDE.md; compaction causes a prompt-cache rebuild
  (cost note).

### Factory (first-party)
- Anchored iterative summarization: persistent structured summary with explicit sections (session
  intent, file modifications, decisions, next steps); on each compaction only the newly truncated
  span is summarized and *merged* into the existing summary — "structure forces preservation… the
  summarizer must populate [each section] or explicitly leave it empty. This prevents the gradual
  information loss that occurs with freeform summarization." Contrast: Anthropic SDK compaction
  regenerates the full summary each time (7–12k chars, sections for analysis/files/pending tasks/
  current state); OpenAI `/responses/compact` produces opaque compressed representations at 99.3%
  compression that "you cannot read… to verify what was preserved" and "discards file paths as
  low-entropy content." https://factory.com/news/evaluating-compression +
  https://factory.com/articles/coding-agent-context-compaction — [vendor], with their own
  probe scores as partial measurement.
- Deferred Context Engine: keep tool schemas/skills/plugins out of the prompt until needed; startup
  carries a compact capability index; loaded capabilities stay warm. https://factory.com/news/deferred-context-engine — [vendor] (their token-savings figure existed but I did not capture it; do not quote without re-fetching).
- Context-window-problem post: repo overview summary injected at session start; hierarchical
  user/org memory; "treat context the way operating systems treat memory and CPU cycles."
  https://factory.com/news/context-window-problem — [vendor].

### Cognition (first-party)
- "Don't Build Multi-Agents" (June 2025) — https://cognition.ai/blog/dont-build-multi-agents — [vendor]:
  parallel subagents duplicate context and make conflicting decisions ("context isn't able to be
  shared thoroughly enough"); share *full agent traces*, not message snippets; a dedicated
  compression model can compress history "into key details, events, and decisions" for very long
  tasks; Claude Code's subagents are deliberately read-only Q&A so investigative work doesn't
  pollute the main history. Context fragmentation across agents is framed as a compounding-error
  source.

### OpenAI Codex CLI (primary source code, via secondary compilation)
- Compaction prompt (codex-rs `templates/compact/prompt.md`, as compiled in the badlogic gist):
  "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM
  that will resume the task… Include: current progress and key decisions; important context,
  constraints, or user preferences; what remains to be done (clear next steps); any critical data,
  examples, or references needed to continue." A summary prefix tells the resuming model the
  summary came from another model and to avoid duplicating work. Recent user messages (~20k tokens)
  are kept alongside the summary. Warning string: "Long conversations and multiple compactions can
  cause the model to be less accurate." — [secondhand for the exact strings; the repo's
  `compact.rs` (with pre/post-compact hooks) exists on main today, but the template paths have
  moved since the gist].
- OpenCode (sst/opencode, via same gist): compaction prompt asks for what was done / current work /
  files modified / next steps / constraints / decisions; separate "prune" mechanism protects the
  last ~40k tokens of tool output. — [secondhand].

---

## 4. Structured-summary practices — what has backing

- **Fixed-section summaries (task / constraints / files / next steps)**: Factory's anchored
  structured summary is the only *measured* (vendor-run) endorsement: sections act as checklists
  that "cannot silently drop file paths or skip over decisions"; their accuracy/context-awareness
  scores lead the comparison (4.04/4.01 vs Anthropic 3.74/3.56 vs OpenAI 3.43/3.64).
  https://factory.com/news/evaluating-compression — [vendor measurement]. Codex and OpenCode
  prompts encode the same sections (progress/decisions/constraints/next-steps/critical-data) —
  [secondhand-from-primary-source].
- **Task list / focus chain outside the compacted region**: Manus `todo.md` recitation — [vendor
  engineering, no published measurement]; Anthropic structured note-taking (NOTES.md, to-do lists)
  pulled back into context after resets — [vendor engineering + one qualitative agent example].
- **Quoting exact strings instead of paraphrasing**: supported indirectly and strongly by the
  measurement side — NoLiMa shows semantic (non-lexical) matching degrades fastest with length,
  and Factory's accuracy dimension explicitly grades "file paths, function names, errors" and
  observes that OpenAI's compression "discards file paths as low-entropy content" while their
  probe example rewards the exact endpoint/error code. No source *prescribes* verbatim quoting as
  a named technique; the practice is implied by (a) position/lexical-match findings and (b)
  Factory's retained-state list ("files already changed", "checks that passed"). Tag:
  [inference from measurement + vendor guidance].
- **Re-verifying summary claims against filesystem/git after compaction**: Factory's article is the
  explicit first-party statement: "Treat the working tree, patch, and test output as independent
  evidence. Before resuming a consequential edit, reconcile the summary with the repository. Avoid
  asking the agent to reconstruct exact file state entirely from memory." Their data supports the
  *need* (artifact tracking weakest for all methods, 2.19–2.45/5). Anthropic's just-in-time
  identifier pattern (re-load by path rather than trust in-context content) is the compatible
  mechanism. — [vendor guidance backed by vendor measurement].
- **Sub-agent isolation**: Anthropic (subagents return 1–2k-token summaries, detailed context stays
  isolated) and Cognition (full-trace sharing; subagents read-only) — [vendor engineering]. Note
  the tension: Anthropic recommends isolated subagents; Cognition argues isolated agents fragment
  context. Both are first-party; neither is measured.

---

## 5. Published evaluation methods for compaction quality

What exists:

1. **Factory probe-based evaluation** (vendor-run, fully published incl. rubrics and judge
   prompts): after compression, ask probe questions of four types — Recall ("what was the original
   error message?"), Artifact ("which files have we modified?"), Continuation ("what should we do
   next?"), Decision ("what did we decide about X?") — and grade responses with an LLM judge
   (GPT-5.2, following MT-Bench/Zheng et al. 2023 methodology) across six 0–5 dimensions:
   accuracy, context awareness, artifact trail, completeness, continuity, instruction following.
   36,611 messages, hundreds of compression points, identical prefixes fed to all three methods.
   Key methodological claims: ROUGE/embedding similarity "do not tell you whether an agent can
   continue working effectively"; compression ratio is "the wrong metric entirely" (tokens per
   task, not tokens per request).
   https://factory.com/news/evaluating-compression — [vendor measurement; self-interested].
2. **Academic, 2026 cluster** (all arXiv, all post-date most vendor posts):
   - Task-continuity evaluation of compaction methods — https://arxiv.org/abs/2611.38421
   - Rule-compliance benchmark under compaction — https://arxiv.org/abs/2611.03223
   - Trajectory-grounded compaction validation (Slipstream) — https://arxiv.org/abs/2605.08580
   - "Benchmarks Are Surprisingly Compaction-Friendly" — https://arxiv.org/abs/2610.31778
     (warning: standard task benchmarks may be insensitive to compaction damage; do not use
     benchmark score alone as a faithfulness check).
3. **Needles-after-compaction**: the closest published instruments are the Chroma/NoLiMa-style
   probe designs applied *after* a compression step (Factory's recall/artifact probes are exactly
   this pattern); I found no paper that runs a standard NIAH suite pre/post compaction as a
   named method. The 2611.38421 and 2605.08580 papers are the nearest academic analogues.
4. **Replay tests**: no published formalism found under that name. Factory's article describes the
   practical version: record task constraint/modified files/validation status/rejected approach/
   next action before compaction, then "ask the agent to continue without restating those facts"
   and check the result against the record. — [vendor guidance].

What does **not** exist (as of this search): a human-validated faithfulness metric for compaction;
an open, tool-agnostic benchmark suite for compaction quality outside Factory's vendor study and
the 2026 arXiv cluster; any measurement connecting compaction to end-to-end task drift in a public
benchmark (2610.31778 explicitly suggests current benchmarks hide this).

---

## 6. Searched for and NOT found (absence of evidence)

- **Cursor**: no first-party engineering post on compaction/summarization found. cursor.com's
  current changelog has no compaction entry; docs.cursor.com now resolves to a different product's
  docs in this environment; forum.cursor.com searches for compaction/summarization surface only
  third-party feature requests. Nothing citable.
- **Windsurf**: no first-party compaction/condensation post found. docs.windsurf.com content now
  redirects into Devin docs (docs.devin.ai); the old index listed "Memories & Rules" (auto-generated
  memories as the persistence mechanism) but no compaction mechanics. Devin's "Context Management"
  API section is Knowledge Notes/Playbooks (externalized memory), not compaction.
- **Manus "each iteration starts fresh"**: phrase not present in the July 2025 context-engineering
  post; if it exists it is in another Manus surface I could not locate.
- **Manus "recaching" as a named technique**: the post covers KV-cache hit-rate preservation and
  cache breakpoints, not a technique named "recaching."
- **Anthropic/Cursor/Windsurf numbers for compaction-induced drift**: no quantitative public
  measurement of drift caused by compaction from these vendors; Anthropic's claims are qualitative.
- **Academic work pre-2025 on compaction faithfulness specifically**: essentially nothing found;
  the field's measurement base is long-context degradation (2023–2025) plus the 2026 compaction
  cluster. Goal-drift papers (2505.02709, 2603.03258) do not isolate compaction as the cause.
- **Secondhand coverage located but not relied on**: HackerNoon "Sourcegraph's Amp Tries a New Fix
  for the Long Conversation Problem"; tessl.io blog on Amp handoff; r/ClaudeAI reports of
  auto-compact going off the rails (folklore tier).

## Source index (type)

| Source | URL | Type |
|---|---|---|
| Lost in the Middle (TACL 2023) | arxiv.org/abs/2307.03172 | measurement |
| NoLiMa (ICML 2025) | arxiv.org/abs/2502.05167 | measurement |
| RULER (COLM 2024) | arxiv.org/abs/2404.06654 | measurement |
| LongMemEval | arxiv.org/abs/2410.10813 | measurement |
| LLMs Get Lost in Multi-Turn Conversation | arxiv.org/abs/2505.06120 | measurement |
| Evaluating Goal Drift in LM Agents | arxiv.org/abs/2505.02709 | measurement |
| Inherited Goal Drift | arxiv.org/abs/2603.03258 | measurement |
| Context Engineering survey | arxiv.org/abs/2507.13334 | survey |
| Compaction cluster (2026) | arxiv.org/abs/2610.31778, /2611.03223, /2611.38421, /2605.08580, /2608.01326, /2605.30842 | measurement |
| Chroma Context Rot | research.trychroma.com/context-rot | measurement (vendor-run) |
| Factory compression study | factory.com/news/evaluating-compression | measurement (vendor-run) |
| Factory compaction guidance | factory.com/articles/coding-agent-context-compaction | vendor |
| Factory context-window problem / deferred engine | factory.com/news/context-window-problem, /news/deferred-context-engine | vendor |
| Anthropic context engineering | anthropic.com/engineering/effective-context-engineering-for-ai-agents | vendor |
| Anthropic context editing docs | platform.claude.com/docs/en/build-with-claude/context-editing | vendor docs |
| Claude Code costs/compaction docs | code.claude.com/docs/en/costs | vendor docs |
| Manus context engineering | manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus | vendor |
| Amp Handoff | ampcode.com/news/handoff | vendor |
| Amp context guide | ampcode.com/guides/context-management | vendor |
| Sourcegraph Deep Search compaction | sourcegraph.com/changelog/deep-search-auto-compaction | vendor |
| Cognition don't-build-multi-agents | cognition.ai/blog/dont-build-multi-agents | vendor |
| badlogic compaction research gist | gist.github.com/badlogic/cd2ef65b0697c4dbe2d13fbecb0a0a5f | secondhand (cites codex/opencode source) |