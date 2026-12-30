# Context compaction: Chatless vs. other agents

Synthesis of the five research notes in this directory (pi, deepseek-harness, Anthropic,
open-source condensers, drift evidence), compared against Chatless's actual implementation.
Chatless facts verified against `src/lib/mcp/pipeline/context/ContextWindowManager.ts`,
`src/lib/mcp/agentLoop/AgentRunControlPlane.ts`, `src/lib/chat/contextUsage.ts` at the time
of writing. Source notes carry the citations; this document carries the comparison and the
borrow list.

## 1. Chatless before the ledger changes (historical snapshot)

- **Budget**: `floor(window × (1 − 0.08 safety)) − outputReserve − fixedOverhead(prefix + tool
  schemas)`. Triggers at `used ≥ budget × compactThreshold` (default 80%), or immediately on a
  manual `forceCompact`. Window unknown → never compact, never guess.
- **Tail**: keep the last 8 messages, but the boundary may only land on a *complete unit*
  (user message, plain assistant message, or an assistant tool-call round whose every call has
  a tool result). Whole units are trimmed until the tail fits `budget × 0.85`.
- **Summary**: one free-form system instruction — "user goals and constraints, key findings
  with their sources, actions already taken and their side effects, what is still open, and
  how far the reading got. Never invent anything." — at temperature 0.2, output capped at
  `max(512, min(reserve, capacity × 0.25))`. Injected as a `[Conversation summary]` system
  message ahead of the kept tail.
- **Incremental**: checkpoint = `{summary, coveredMessages, sha256(covered prefix)}`. If the
  prefix fingerprint matches, direct reuse keeps the old summary verbatim. Incremental
  updates send the old summary with the new segment and can rewrite it. Long prefixes are summarized in budget-sized
  segments.
- **Failure policy**: no statistics-only fallback (a failed summary must not erase
  constraints). Summary fails but input still fits → defer (`summaryDeferred`, next round
  skips re-summarizing). Hard error only when one complete unit genuinely exceeds budget.
  Original history is never touched; compaction only changes what the model receives.
- **Checkpoint durability**: per-run rows in `agent_run_checkpoints`; the conversation-level
  checkpoint the manual path reuses is an in-memory map (lost on restart).
- **Not present**: tool-output truncation at ingestion, mechanical file tracking, in-band
  "you were compacted" notice, compaction model override, manual-compaction focus
  instructions, summary-quality guards beyond empty/budget checks.

## 2. Dimension table

| Dimension | Chatless | pi | deepseek-harness | gemini-cli | cline | codex | openhands | aider | letta |
|---|---|---|---|---|---|---|---|---|---|
| Trigger | 80% of computed budget | window − 16K reserve | min(0.9W, W−32K) + overflow trigger | 50% of limit | 0.9 of input budget | 65% async | size/token/event | tiny budget ≤8K hist | memory threshold |
| Tail rule | 8 msgs, complete-unit boundary | 20K tokens, valid cut point | tool batches whole-or-nothing | last 30% verbatim, 3 tool turns protected | 20K tokens | 64K retained budget + pinned | keep_first 2–4 | tail ≤ half | newest ~30% |
| Summary format | free-form prose | exact 6 sections | 4 numbered items | XML state_snapshot, 7 sections | Goal/State/Highlights/Next/Files | 4 bullets | structured + task IDs | first-person narrative | 7 numbered sections / 100 words |
| Verbatim anchors | instruction only ("never invent") | "preserve exact file paths, function names, error messages" ×2 | "verbatim when exact wording matters" | artifact_trail + file_system_state | machine `## Files` | "avoid duplicating work" | PRESERVE TASK IDs | MUST include filenames | "preserve identifiers verbatim" |
| Recompression | fingerprint-gated reuse or incremental merge | merge-rewrite, may drop stale | merge-not-copy, shrink-only | fold prior snapshot | fold latest summary | fresh checkpoint | replace half | recursive, depth>3 | recursive ×0.8 |
| Mechanical artifact list | none | read/modified-files XML | quote shape + offload markers | file_system_state | ## Files | retained tool outputs | — | — | evicted/in-context lists |
| Tool output handling | none at ingestion | bash trunc + file pointer | pruner 8/4/1K head-mid-tail, recoverable | 50K budget → last 30 lines + temp file | 2K chars while compacting | retained outputs | per-event trunc | — | — |
| In-band compaction notice | none | explicit prefix message | preamble + omission note | security rule | sidecar display | "another LLM started" | — | prefix sentence | system_alert |
| Quality guards | empty + budget check | reject length-stop, reject tool calls | shrink-only, 3-fail pause, 1 overflow retry | 2-pass self-critique | output 8K raised from 4K | trailing-summary required | hard reset retries | weak-model fallback | recursive cap |
| Cache economics | ignored | cache writes off for summaries | summary call = true prefix of last request | — | — | drop-first-item to keep prefix | — | — | — |
| Focus instructions | none | /compact [instructions] | /compact command | manual /compress | manual summarize | manual trigger | — | — | — |
| Compaction model | session model | session model, hook override | session model | cheaper alias | — | — | — | weak model | — |

## 3. The two systems worth studying (per the maintainer's pick)

### pi
The summary is a **work checkpoint, not a transcript**: exact six sections (Goal / Constraints &
Preferences / Progress with Done·In-Progress·Blocked / Key Decisions / Next Steps / Critical
Context), and the instruction repeats "Preserve exact file paths, function names, and error
messages" in both the initial and update prompts. File lists are extracted **mechanically**
(`<read-files>`/`<modified-files>` XML accumulated across compactions) — paths can never be
paraphrased away because no model ever rewrites them. A truncated (`stopReason: "length"`) or
tool-calling summary is rejected outright rather than persisted. The model is told in-band that
history was compacted. Bash output is truncated **at ingestion** with a pointer to the full
file, so the agent can re-read instead of carrying everything.

### deepseek-harness
Compaction is a **log-only shadowing surface**: a checkpoint assistant message replaces shadowed
turns in the derived projection; raw events stay in the event log and replay deterministically.
Four rules make it conservative: (1) tool batches are taken or left as a whole, (2) the summary
call is built as a **true prefix of the last routed request** so DeepSeek's prefix cache still
hits, (3) compaction only applies if the replacement is **strictly smaller** than what it
shadows (otherwise it throws), (4) the handover prompt says "treat as established background;
build on top without restating; do not acknowledge this notice." Oversized tool outputs are
pruned head/middle/tail with a recoverability marker; images are offloaded with re-read
placeholders and never auto-returned. Overflow is a separate trigger that bypasses thresholds,
squeezes the output cap once, and retries exactly once.

## 4. Where Chatless is already ahead

1. **Fingerprint-gated reuse.** Unchanged covered raw messages need not be sent again.
   An incremental merge can still lose details from an earlier summary.
2. **Complete-unit boundaries.** Stricter than pi's cut rules and dsh's batch folding: an
   assistant tool-call round is only a boundary when every call is answered.
3. **Local estimate.** `onUsage` measures serialized length divided by 2.5, rounded up.
   Provider token accounting is separate.
4. **Defer instead of fail.** `summaryDeferred` keeps the run moving when a summary fails but
   the input still fits; nobody else models this case this gracefully.
5. **No statistics-only fallback.** Matches dsh's "never replace the raw surface with a
   statistics-only summary"; aider is the outlier that continues with full history on failure.

## 5. Borrow list (ranked by value/cost)

1. **Structured summary sections + verbatim-anchor rule.** Replace the free-form instruction
   with fixed sections (Goal / Constraints / Progress: done·in-progress·blocked / Decisions /
   Next steps / Critical context) plus "preserve exact file paths, function names, identifiers
   and error messages verbatim; do not paraphrase them." One string change; the evidence notes
   (NoLiMa, lost-in-the-middle) say paraphrase is exactly what degrades recall. Keeps Chatless's
   append-only reuse — only the *new* segment is summarized, so sections stay cheap.
2. **In-band compaction notice.** One system line at the summary: "History before this point
   was compacted. Treat the summary as established background; build on it; do not restate or
   acknowledge it." pi and dsh both do this; it stops the model from re-deriving or
   second-guessing compacted state.
3. **Mechanical file list.** Chatless tool calls already carry paths in their arguments. Extract
   read/modified files deterministically from the covered segment and append a
   `<files-touched>` block to the summary. Zero model cost, kills the most common drift
   (paraphrased or dropped paths). pi and cline both do exactly this.
4. **Tool-output ingestion cap + re-read pointer.** Audit the existing Tauri offload
   and attachment reader rather than introducing a second storage path.
5. **Summary quality guards.** Explicitly reject an empty summary (exists) and a summary that
   hit the token cap — the provider already raises `IncompleteResponseError` on
   `finish_reason: "length"`; wire it into the compaction path so a truncated summary can
   never become a checkpoint (pi's rule).
6. **Manual-compaction focus instructions.** `/compact`-style: "compress, with extra attention
   to X." Cheap UI + prompt append; pi and dsh both support it.
7. **(Larger) Task ledger outside the compacted region.** Anthropic's progress-file pattern,
   Manus's end-of-context recitation, cline's `userRunSpan`: keep the current goal/next-steps
   in a structure that compaction never touches, and re-inject it after. This is the only
   mitigation with direct evidence against *goal* drift (as opposed to detail drift).
8. **(Larger) Compaction model override.** A cheaper/faster model for summaries (gemini's
   alias, pi's hook, aider's weak model). Chatless's summary currently runs on the session
   model at temperature 0.2.

## 6. Deliberately not borrowed

- **Unprotected merge-rewrite**: model summaries can drift even with fingerprint checks.
- **dsh's prefix-cache-shaped summary call**: clever, but it couples the summary request to the
  live request shape; Chatless's scheduler/priority model doesn't need it, and the benefit is
  DeepSeek-specific.
- **dsh's shrink-only throw**: Chatless already errors when the compacted result exceeds budget;
  a separate shrink check would add a failure mode without new protection.
- **gemini's 50% threshold**: too aggressive for interactive chat; Chatless's 80% + estimated
  usage is better calibrated. gemini's own notes show it compensates with verbatim-30% and
  protected turns.

## 7. Provenance

- `pi-compaction.md` — local package dist/docs (upstream TS not diffed).
- `deepseek-harness-compaction.md` — clone at commit a27af8b2; `compaction-basic/src/index.ts`
  wiring inferred from README + region.ts (flagged in the note).
- `oss-agent-condensers.md` — local clones; OpenHands `oh/` and aider/gemini extracts have
  unpinned commits (flagged in the note); cline 3.x focus-chain absent in the 4.1.30 tree.
- `anthropic-compaction.md` — official docs + Claude Code binary strings (behavior inferred
  from strings, not source).
- `compaction-drift-evidence.md` — arXiv + first-party engineering posts; vendor claims
  tagged as such.