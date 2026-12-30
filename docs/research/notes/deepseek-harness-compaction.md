# DeepSeek Harness compaction — research notes

Source: `deepseek-ai/deepseek-harness` local clone at `/tmp/dsh-src`, commit `a27af8b2`
(Merge pull request #11261 from deepseek-harness/update_welcome_version).
All paths below are relative to the repo root at that commit. Primary source only; sections appended
incrementally as each is verified.

## 0. Package layout

`packages/compaction/` contains five packages (task hint + `ls` verified):
`command-compact`, `compaction` (service seam), `compaction-basic`, `compaction-image-offload`,
`compaction-tool-result-pruner`.

## 1. Pressure model (who counts, thresholds, triggers)

- **Measurement service is separate**: `ctx.tokenMeter` (singleton, `packages/llm/token-meter`) owns
  estimation and replay; `dsh-compaction-basic` owns thresholds/retention/sequencing
  (`deepseek-harness/docs/subsystems/compaction.md`: "The seam owns no pricing API: the singleton `ctx.tokenMeter`
  directly owns estimation and replay, while `dsh-compaction-basic` owns retention, event sequencing,
  routed summarization calls, and their configuration").
- **Heuristic, not a real tokenizer**: "the token meter's four-characters-per-token heuristic underprices
  CJK text and JSON Schema documents; exact tokenization remains an open direction" —
  `packages/compaction/compaction-basic/README.md` Dev Note ("Tokenizer-accurate measurement, deferred").
  README limitation: "missing reusable provider usage falls back to character count plus structural
  overhead rather than exact tokenization".
- **Default trigger** (`packages/compaction/compaction-basic/README.md` "Tuning when condensation starts"):
  with context window `W` and headroom `B = 32,768`, trigger = `floor(min(W × thresholdRatio, W − headroomTokens))`,
  `thresholdRatio` default `0.9`. "condensation starts when the free part of the window falls to a tenth
  of it or to 32,768 tokens, whichever is larger." Quote cap: `min(quoteTokens=32768, floor(W × quoteRatio=0.16))`.
- **Triggers**: `CompactionTrigger = 'pressure' | 'context-overflow'` (`packages/compaction/compaction/src/types.ts`;
  documented in `deepseek-harness/docs/subsystems/compaction.md`: "Automatic callers state why policy is running; implementations
  may treat confirmed overflow more aggressively than ordinary pressure").
- **Pressure check points**: "Pressure compaction runs at `agent/pre-step` against the committed request header
  and at `agent/request` against a changed destination before its header is logged" (`deepseek-harness/docs/subsystems/compaction.md`).
  In `compaction-basic`: "a serial `agent/pre-step` listener checks pressure before request derivation: it prices
  the latest durable routed request envelope through `ctx.tokenMeter`" (`packages/compaction/compaction-basic/README.md` "Automatic triggers and overflow recovery").
- **Overflow trigger**: `agent/request-finish` listener reacts to provider-confirmed `CONTEXT_WINDOW_EXCEEDED`:
  "bypasses the normal threshold and any tail budget, runs the optional pruner, compacts the whole answered
  history, unread tool results included, and authorizes a retry only after the surface replacement generation
  advances. Cancellation stays authoritative throughout" (same README section).
- **Retry-after-compact**: overflow retry returns a `retry` action with `beforeResend` callback that compacts
  after the loop logs the discarded attempt (`agent/request-finish`). `maxOverflowRetries` default `1`; "A cut
  uses one retry even when the condensation fails or replaces nothing, and the request is then sent again
  unchanged" (README "When a reply does not fit").
- **Output-cap squeeze**: `LlmRuntime` lowers a request's output cap to the room its input leaves (min 1,024 tokens)
  while the logged header keeps the configured cap; a reply stopped at that lowered cap (`max-tokens` finish with
  the lowered cap as `maxTokens`) triggers the overflow-retry path even without provider rejection
  (`compaction-basic/README.md` "When a reply does not fit"; `packages/compaction/compaction/src/output-cap.ts` analog for the summary call).
- **Back-to-back compaction**: "each pressure check and model switch summarizes once"; "A pass that leaves pressure
  at or above the threshold throws after its checkpoint is committed" and "A checkpoint above the threshold is not
  condensed again until the model answers — the surface holds no answered history, so a repeated check has no range"
  (README Known Limitations). No loop, one summarize per trigger.
- **Failure pause**: `maxPressureFailures` (default 3) consecutive failed automatic condensations per model stop
  summarizing requests (in-memory, log-only warning); reset by any success (incl. `/compact`, overflow recovery)
  or routed-model change (README "When the summary request does not fit").

## 2. Checkpoint data model

- **One summary node replaces one range**: the selected span (from first node after the initial system message
  through the last assistant message and its tool results) is replaced by ONE `user/message` carrying
  `surfaceOp: { op: 'replace', startSeq, endSeq }` (`deepseek-harness/docs/subsystems/compaction.md` "The compaction/* session events").
- **Log-only shadowing, not replay**: `compaction/start`, `compaction/summary`, `compaction/end` are log-only
  events; "`SurfaceEventType` is deliberately NOT extended (only message-producing events reach the model)";
  shadowed events stay in the raw log so "replaying the session deterministically reproduces the same condensed
  conversation" (`packages/compaction/compaction/README.md` Summary). "The raw events stay logged but stop
  appearing in derived model messages" (Model Experience).
- **Event payloads** (`deepseek-harness/docs/subsystems/compaction.md` table): `compaction/summary` carries
  `{ summary, rawOutput?, llmStreamCall?, shadowedRange, shadowedSeqs, omittedSeqs?, toolResultLimits?,
  shadowedTokenCount, provider, model, maxTokens?, usage? }` — designed so "the one-shot request is reconstructable
  from log + code". `shadowedRange` is a surface-POSITION span (start seq can be > end seq after prior replaces);
  `shadowedSeqs` is the authoritative set in surface order.
- **Checkpoint framing**: the replacement message frames the raw summary in `<compacted-summary>` tags plus a fixed
  preamble, and (default) a `<recent-messages>` block after it with the newest messages/tool steps quoted as text
  (`compaction-basic/README.md` Model Experience; framing in `deepseek-harness/src/summarizer.ts`).
- **Recognition marker**: every backend's replacement uses `compactCheckpointSource(compactionId, sourceCommandId?)`
  (`compaction/src/checkpoint.ts` exports constructor + `isCompactCheckpointSource()` predicate; consumers can
  recognize condensed history "without knowing which backend produced it" — `compaction/README.md`).
- **What the user can recover**: shadowed events remain in the session log (full fidelity), with the tool-result
  pruner's replacements "citing the shadowed node so replay can recover the replacement input" via a
  `compaction/prune` shadow-price event (`compaction-tool-pruner` README; `deepseek-harness/docs/subsystems/compaction.md`
  `PrunedEntry` type: `originalSeq`, `replacementSeq`, `callId`, `charsBefore`, `charsAfter`).
- **`CompactionResult`**: `{ compactionId, sourceCommandId?, startSeq, summarySeq, endSeq, summary: ContentBlock[],
  shadowedRange: {start,end}, shadowedSeqs[], shadowedTokenCount }` (`deepseek-harness/docs/subsystems/compaction.md`).
- **Lock = transaction**: `compaction/start` appended first (synchronously, before awaits), summary+replacement land
  inside, `compaction/end` last: "Releasing the lock last turns a crash mid-operation into a detectable orphaned
  lock … rather than a `compaction/end` that falsely claims compaction finished" (`deepseek-harness/docs/subsystems/compaction.md`).
  "The log-recorded bracket is the transaction" (`compaction-basic/README.md` design philosophy). Manual path uses
  `turn: null`; live unmatched start before a newer `session/end-seed` is stale and ignored.
- **Range edges preserve tool pairing**: "Region boundaries preserve tool-call/result pairing but not whole turns,
  allowing early closed steps of one oversized turn to compact" (`deepseek-harness/docs/subsystems/compaction.md`);
  helpers `toolPairingBalancedBefore/After(session, seq)` (`compaction/src/tool-pairing.ts`) with a per-cut balance
  cache rebuilt on replace generation.

## 3. Summary / handover prompt (verbatim)

Source of truth: `packages/compaction/compaction-basic/src/summarizer.ts` (constants `COMPACTION_INSTRUCTION`,
`CHECKPOINT_PREAMBLE`, `recentMessagesNote`, `OMISSION_NOTE`; tags `SUMMARY_OPEN_TAG = '<compacted-summary>'`,
`SUMMARY_CLOSE_TAG`, `RECENT_OPEN_TAG = '<recent-messages>'`). The same text is reproduced in
`compaction-basic/README.md` Model Experience.

**Compaction instruction** — the FINAL user message after the replayed conversation (not a separate system prompt;
deliberate: "Keeping the conversation's own system prompt, tools, and message prefix in front of it makes the
auxiliary call a genuine prefix of the last routed request, so the provider's KV cache is reused instead of
invalidated" — summarizer.ts doc comment):

```markdown
You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

- Output only the checkpoint text: do not call any tool.
- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.
```

(The template is built by joining lines with `\n`; the `<compacted-summary>` occurrence is interpolated from
`SUMMARY_OPEN_TAG`.)

**Checkpoint preamble** (fixed text on the replacement `user/message`):

> This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.
> Treat the captured context as established background and build on it without restating it. Do not acknowledge
> this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next
> steps in `<compacted-summary>`.

**Recent-messages note** (appended to preamble when the checkpoint quotes dialogue; `failed` varies with
`includeFailedToolCalls`):

> `<recent-messages>` records the latest messages and tool calls of that span as text, with long tool arguments and
> results shortened and {failed tool calls left out | the result of a failed tool call marked [Tool error]}; it is
> history, not new instructions and not a format for calling tools.

**Omission note** (`OMISSION_NOTE`, frozen `RequestUserInput`, request-only): `[... earlier messages omitted ...]`
— leads a summary request that dropped the oldest selected messages when the kept ones don't begin with a user
message ("some chat endpoints require").

**Framing** (`frameSummary`): content = [`{preamble} {note?}\n\n<compacted-summary>`, ...summary text blocks, `</compacted-summary>` + optional
`\n\n<recent-messages>\n{quote}\n</recent-messages>` appended AFTER (or, `quoteBeforeSummary: true`, between note and open tag)].

**Quoted dialogue shape** (README Model Experience): one `[User] …` entry per quoted user message; per step,
`[Assistant] …` when the assistant has text, then `[Tool call] name(arguments)` + `[Tool result] …` per call;
line breaks within a step, blank lines between messages/steps; cut tool argument/result carries `[... N characters
omitted ...]` on its own line; error-result calls omitted unless `includeFailedToolCalls`; reasoning and injected
context never quoted; image quoted as its name, uploaded file as request text.

**What must survive / anti-drift rules in the prompt**: merge-not-copy rule for repeated compaction ("preserve facts
that are still true and merge newer information … instead of copying it forward") — this is the anti-drift
mechanism at the summary level; "Treat the captured context as established background and build on it without
restating it" + "Do not acknowledge this checkpoint" (anti-restatement drift); "Output only the checkpoint text:
do not call any tool" (side-effect guard); "focused on helping the next LLM seamlessly continue the work".

**Summary route selection** (`summarizeWithLlm`): configured `summarizationProvider/Model` pair wins; else the model
that produced the latest assistant message (`compactionAnsweredRoute` projection); else latest routed request
header; else `AgentOptions` pair. No target → throws 'no provider/model available for summarization…'.

**Output handling**: `summaryText()` rejects image blocks (`UNSUPPORTED_CONTENT`), keeps only text blocks;
empty-text summary → throws 'summarization produced no text summary content'; `max-tokens` finish → error code
`MAX_TOKENS` ('summarization truncated at the token cap (incomplete checkpoint)') — fail-closed, no partial
checkpoint; error/aborted finish → DeepSeek Harness’s `fromFailure` on `LlmError`.

**Route fallback**: `summarize()` retries once on the currently selected model when the answering model fails with
anything except `COMPACTION_SUMMARY_TOO_LARGE`, `CONTEXT_WINDOW_EXCEEDED`, `IMAGE_OFFLOAD_REQUIRED`, cancellation
(`compaction-basic/README.md` Dev Note: "An unavailable answering model is tried first every time … nothing records
the fallback"). Configured summarization target has no fallback.

## 4. Tool-result + image handling

### Tool-result pruner (`packages/compaction/compaction-tool-result-pruner/`)

- **Model-free, deterministic**: "Replay-safe, model-free tool-result pruning service" (`deepseek-harness/src/index.ts` module doc).
  No model call — pure head/middle/tail cut of oversized tool results BEFORE the condensing summary request runs.
- **Defaults** (`deepseek-harness/src/config.ts` `DEFAULTS`): `thresholdChars: 8192`, `headChars: 4096`, `tailChars: 1024`; marker
  `PRUNE_MARKER = '\n\n[... tool result middle pruned ...]\n\n'`; config validation requires
  `headChars + marker + tailChars <= thresholdChars` (marker always fits).
- **What survives**: head + marker + tail of text blocks; non-text blocks (images etc.) pass through untouched
  (`pruneContent` in `deepseek-harness/src/index.ts`). Measurement in Unicode code points (`codePointLength`), not UTF-16 units:
  "a retained boundary cannot split a surrogate pair. Grapheme clusters may still split" (doc comment).
- **Recoverability**: each replacement is a new `tool/result` event whose `surfaceOp` is `replace` of the original
  seq, with `sourceEventSeqs: [seq]`, preceded by a `compaction/prune` shadow-price event pricing the shadowed node
  through `ctx.tokenMeter.estimateMessage(original)` — "the metering event and its replacement are appended
  synchronously adjacent, so pure consumers subtract the shadowed node's heuristic price without retaining
  per-node state". Original event stays in the durable log (shadowing, same as checkpointing).
- **Invariant enforced**: `pruneContent` throws unless `charsAfter <= thresholdChars && charsAfter < totalChars`
  ("replacement must be smaller and within threshold").
- **When it runs**: only in overflow recovery — README (`compaction-tool-result-pruner/README.md:124`):
  "Replacing an earlier result invalidates reuse from the first changed token, so compaction-basic calls the
  pruner only during overflow recovery. The pruned prefix is eligible for reuse while its route, envelope, and
  preceding history remain identical." Also: it prices each shadowed node for its logged shadow-price event
  (injected `tokenMeter`), and `pruneSession` iterates the stable current-surface snapshot of `tool/result` nodes.
- **Second use**: `compaction-basic` uses the same cut-middle logic for its own `<recent-messages>` quotes
  (`recent-messages.ts` `cutMiddle` with `summaryToolResultLimits`), marker
  `[... N characters omitted ...]` on its own line between head and tail.

### Image offload (`packages/compaction/compaction-image-offload/`)

- **Not a file offload**: images are NOT copied to disk by this package. It records a durable `image/offload`
  decision that permanently marks selected input-image occurrences `offloaded: true` so subsequent model requests
  project them as placeholder TEXT instead of visual tokens (`deepseek-harness/src/projection.ts`, `deepseek-harness/src/project-message.ts`).
  "Every selected image occurrence reaches the model as placeholder text (`offloadedImageText`) naming the
  attachment and its available read-only path; unselected occurrences stay images" (README).
- **Placeholder text** (`packages/llm/llm/src/content.ts:116` `offloadedImageText`):
  `[image omitted to fit request image limits; <identity>. No local normalized image path is available; ask the user
  to attach it again if needed.]` or with a provider-resolved path variant when `access` is present — the
  recovery path is the read-only path named in the placeholder.
- **Who triggers it**: adapters. "The plugin has no configuration: the DeepSeek adapter enforces its file-mode and
  inline-fallback budgets, the pi-ai adapter its base64 bound, and each reports the count it needs offloaded"
  (README). The failure code is `IMAGE_OFFLOAD_REQUIRED` (also handled in `summarizer.ts` `classifySummaryError`).
- **Selection policy**: oldest-first — `offloadOldestImages(session, sourceEventSeqs, count)` walks input nodes
  (`user/message`, `tool/result`) in failed-request order and marks the oldest non-offloaded occurrences until
  `count` reached; "Image indexes count every occurrence, including previously offloaded ones, within each message";
  assistant nodes excluded (model output). `image/offload` event is durable and strictly validated by the replay
  projection (`projection.ts`): targets must name current surface nodes, indexes strictly increasing, no duplicates.
- **Cache cost, stated**: "A selection turns earlier images into placeholder text, so provider cache reuse ends at
  the first changed image for that request. The selected occurrences remain omitted afterwards" (README).
- **Never auto-restored**: "Offloaded images never return automatically — a larger budget, a larger route, or
  compaction lowering the total leaves the marks in place; recovery is the read-only path in the placeholder"
  (README Known Limitations). "A new tool read may introduce a new occurrence of the same attachment without
  restoring the old one" (README).
- **Pricing**: "An offloaded occurrence costs its placeholder text instead of visual tokens. The token meter applies
  the logged selections when pricing each node. Reference-only heuristic counts exclude offload metadata"
  (README); `estimateStructuralBlock` strips `offloaded` before pricing (`token-meter/src/estimate.ts`).

## 5. Failure semantics

- **Shrink-only rule** (`region.ts` `summarizeCompaction`): the framed checkpoint is compared against the
  selected span's ROUTE price (`shadowedRouteTokenCount`). Order of attempts:
  1. quote at full `quoteTokens` budget;
  2. if framed size >= limit (`min(shadowedRouteTokenCount, checkpointLimitTokens)`), drop the quote entirely;
  3. then try a shorter quote costing at most `floor((limitTokens - framedSummaryTokenCount) / 2)`
     ("half of the room the summary leaves" — "a fixed share with no configuration key", README:286);
  4. if STILL `framedSummaryTokenCount >= shadowedRouteTokenCount`, throw:
     `summary is not smaller than the shadowed content (N estimated framed tokens >= M)` — commit aborts, log keeps
     start/summary-error, session unchanged (no partial checkpoint).
  Rationale comment: "The checkpoint is text-only, so its fixed-heuristic price IS its route price; comparing it
  against the span's route price asks the real question — does the replacement lower the next request's pressure."
- **Empty summary**: `summaryText()` throws `'summarization produced no text summary content'` when no text block
  survives (`summarizer.ts`); image output in summary → `UNSUPPORTED_CONTENT` error.
- **Truncated summary**: `max-tokens` finish → code `MAX_TOKENS`, `'summarization truncated at the token cap
  (incomplete checkpoint)'` — fail-closed, never a partial checkpoint (README + `summarizer.ts`).
- **Oversized summary request**: `SummaryTooLargeError` carries `inputBudgetTokens`; retry loop in
  `summarizeCompaction` shrinks the input: first (a) re-prepare with pruned tool-result limits (`shortenedResult`
  via `dependencies.shorten`), else (b) `withOldestOmitted` drops the oldest selected nodes (tool-pairing-safe,
  leading checkpoint always kept, `OMISSION_NOTE` price reserved when no leading checkpoint), bounded by
  `maxSummaryOmissions`. Provider `CONTEXT_WINDOW_EXCEEDED` with no reported budget → `inputTokens / 2`.
  "A request that did not fit is followed by at most `1 + maxSummaryOmissions` smaller ones; one refused before
  sending costs no tokens" (README:263).
- **Cancellation**: abort is authoritative everywhere — `signal?.throwIfAborted()` at each loop iteration;
  `classifySummaryError` returns `undefined` for `LlmError` whose `aborted` is true (no fallback, no retry);
  `/compact` maps aborted invocation to `'Compaction cancelled.'` (`command-compact/src/index.ts`).
- **Stability checks**: two guards — `assertWholeSurfaceUnchanged` (deep-equal of measured nodes before commit;
  "Reject a summary prepared against any earlier surface generation") and `assertSelectedSpanStable` (only the
  selected span must remain "the same present, contiguous, equally priced, balanced replacement target. Nodes added
  outside it remain visible and do not invalidate the summary" — "A concurrent agent step does not make the
  selection stale" README).
- **Manual errors** (`compaction/src/index.ts` `ManualCompactionErrorCode`): `busy | cancelled | changed |
  summary | commit | persistence`; each maps to a distinct human-only message in `command-compact/src/index.ts`
  (e.g. `commit`: "Compaction did not finish cleanly; some session history may have changed. Inspect the current
  session state before retrying."). `/compact` is argument-free: any raw input → usage error "Usage: /compact
  (no arguments)"; success text: `Compacted N history items (~M tokens).` with `sourceEventSeq: result.summarySeq`.
  The command tracks in-flight operations and drains them at teardown (`active` set, LIFO effect).
- **No-op**: "If the session holds no assistant message yet, nothing changes and nothing is written to the session
  log" (README:92); `compactNow` returns `null` → command prints "No compactable history yet."
- **Failed-summary retry loop**: `agent/compaction-failed` event + `compaction/summary-error` recovery listener
  "repeats the call" (README:263); the log-recorded bracket (start without end) is the crash marker — an
  orphaned unmatched start is "stale and ignored" for live sessions when a newer `session/end-seed` exists
  (`region.ts` manual-path state scan).

## 6. Cache economics

- **The summary call is a genuine prefix of the last routed request** (the central trick):
  "Replaying the system prompt held by the `system/message` at surface node 0, the last routed request's tools, and
  the shadowed-region messages byte-for-byte, and carrying that request's reasoning effort when the summary targets
  its route, makes the auxiliary call a genuine prefix of the conversation, so only the trailing instruction and the
  summary output are uncached" (`compaction-basic/README.md`:144). Implementation: `buildSummarizationInput`
  reconstructs "the last routed request's cacheable prefix" (`region.ts`:793-802); `summarize()` streams through
  `ctx.llm.stream()` so "the provider's warm prefix cache is reused" (`summarizer.ts`:125, 165-171); the tool
  schemas are carried "for prefix-cache alignment; absent when the request carried none" (`summarizer.ts`:129).
  The instruction is deliberately the FINAL user message, not a system prompt, for the same reason
  (`summarizer.ts`:72-73).
- **What invalidation costs, stated openly**: "A checkpoint invalidates prefix reuse from the first replaced history
  token. The next model attempt also rebuilds the system head; changed instructions can therefore invalidate reuse
  before the selected range. The lowered output cap is a request parameter outside the prompt and leaves prefix
  reuse unchanged" (`compaction-basic/README.md`:235).
- **Why the pruner runs only on overflow**: "Replacing an earlier result invalidates reuse from the first changed
  token, so compaction-basic calls the pruner only during overflow recovery. The pruned prefix is eligible for
  reuse while its route, envelope, and preceding history remain identical"
  (`compaction-tool-result-pruner/README.md`:124).
- **Why image offload ends reuse**: "A selection turns earlier images into placeholder text, so provider cache reuse
  ends at the first changed image for that request" (`compaction-image-offload/README.md`).
- **Two pricing tracks** (`region.ts`:481-486): `shadowedTokenCount` (reported to log) uses the fixed heuristic so
  "the O(1) projection fold stays in agreement with its own appends"; retention/selection/shrink comparison use the
  route-priced `tokens`. Text-only checkpoints price identically under both, so the shrink check compares
  checkpoint vs span on route price.
- **Turn boundary claim — correction**: compaction is NOT turn-boundary-only. Automatic compaction runs at
  `agent/pre-step` inside an open turn and the boundary rule is "Region boundaries preserve tool-call/result pairing
  but not whole turns, allowing early closed steps of one oversized turn to compact" (`deepseek-harness/docs/subsystems/compaction.md`);
  the overflow pruner path explicitly "works inside an open turn and under `/compact`" (`compaction-basic/README.md`:165).
  What IS enforced: only ANSWERED history is replaced ("Input that no response has answered yet stays after the
  checkpoint", README:92); `compactRegion` "requires an open turn" and throws otherwise (`compaction-basic/README.md`:290);
  manual `compactNow` requires the agent idle (`ManualCompactionError('busy', 'the session already has an open turn')`,
  `region.ts`:271-277).
- **In-turn tool-batch folding**: in `<recent-messages>` quoting, "An assistant message and the results of its tool
  calls are taken or left together" (`recent-messages.ts` doc; results are collected per assistant message and the
  map is cleared on each new assistant message — "A provider may issue the same call id again in another step").
  No firstKept-style marker exists in the repo (grep: zero hits); the checkpoint's durable identity is its branded
  `source` (`compactCheckpointSource(compactionId, sourceCommandId?)`) + `isCompactCheckpointSource()`
  (`compaction/src/checkpoint.ts`), and a leading checkpoint is always preserved when omitting oldest nodes
  (`region.ts` `oldestToOmit`: "A leading checkpoint always stays, since it stands for everything before it").

## 7. Ecosystem packages (README-level; fetched from GitHub raw `HEAD/README.md` at research time; none is
referenced anywhere in the `deepseek-ai/deepseek-harness` clone — grep for "weave|live-compact" over md/yaml/json
returned zero hits, so these are third-party, not part of the official repo. Claims below are the repos' own
README words; sources not inspected.)

- **NightFrost42/dsh-compaction-weave** ("压缩上下文，保留要求，延续工作"): context-compression plugin for DeepSeek
  Harness; auto-organizes old content when the conversation nears full so the task continues. Two headline features:
  "先免费整理" — old logs and repeated file reads are folded WITHOUT a model call first, and if that frees enough
  space no summary cost is spent; "近期原话逐字保留" — recent original words kept verbatim, written by the plugin
  itself rather than paraphrased by a model, with head+tail retained for very long items. Its diagram alt-text:
  "旧历史存入本地归档，并浓缩成一份检查点" (old history archived locally, condensed into one checkpoint). zh-first
  README with `README.en.md`.
- **Tranquillitatis-Lab/dsh-live-compact** ("边做边压 Live Compact v1.4.0"): a four-layer context-engineering engine
  for DSH fusing "Penro Loop v1.2.1 (arXiv:2612.27532) 缓存经济学决策" with a lossless shadow-archive system (all
  content forced to disk before compression; backup or checksum failure ⇒ keep the original). L1 inbound lossless
  archive: over-long tool outputs replaced in real time by structured preview cards using an online reuse-period τ
  and read-back probability q, original recoverable by ID via `live_compact_context`. L2 deterministic local small
  cuts: zero model calls, folds stale tool results between complete tool steps at safe cut points, "严格保留切点前
  的 KV 缓存前缀" (strictly preserves the KV-cache prefix before the cut point). L3 economics-driven stage
  folding: `latest/paper-v1/experimental` presets; regular folding must satisfy cache-gain and net-release
  requirements; near-window it prioritizes freeing space; supports reversible `text: null` range deletion,
  cross-range summary merging, range shorthand (`A..B`). L4 physical window brake + session-level live control:
  near-window hard limit and pressure-driven pre-archive to prevent window explosion, bilingual web telemetry
  capsule, `/live-compact disable|enable|freeze|unfreeze`. Also: window/billing docs (`window-billing`),
  `billingMode: auto|metered|local|flat`, fix #246 for host `usableWindow` alignment across DSH 0.2–0.4.
- **Raysnows/dsh-live-compact-x**: DSH context-compression plugin: as the session grows it condenses old tool
  outputs and intermediate process into "一张可检索的摘要卡" (one RETRIEVABLE summary card — i.e. it adds recall of
  compacted content, which the base package lacks), keeps the last few turns and the prefix cache before the cut
  point, and spends as few tokens as possible. One-command install: `npm i dsh-live-compact-x` or
  `plugin_manager: install_bundle(target: "dsh-live-compact-x")`; ships a compression panel screenshot and zh+en
  READMEs. Source not read; beyond-README behavior unverified.

## 8. Unread / flagged

- `compaction-basic/src/index.ts` (621 lines) read only via README + region.ts cross-references; the auto trigger
  wiring (`agent/pre-step`, `agent/request`, `agent/request-finish` listeners) is documented in README and
  `deepseek-harness/docs/subsystems/compaction.md` but the listener code itself was not line-read.
- `compaction/src/index.ts`, `types.ts`, `tool-pairing.ts`, `checkpoint.ts`: read via docstrings/exports grep;
  `tool-pairing.ts` internals (cache rebuild on replace generation) not line-read.
- `compaction-image-offload/src/index.ts` (43 lines) not line-read; behavior inferred from projection/offload
  sources + README.
- Ecosystem repos: READMEs only; no source inspection, no verification of claims inside their READMEs.
- `deepseek-harness/docs/subsystems/compaction.md` cordis-surface section and `compaction.zh.md` mirrors not read (English read).
- No real tokenizer anywhere: `CHARS_PER_TOKEN = 4` confirmed at `packages/llm/token-meter/src/estimate.ts`
  (`BLOCK_OVERHEAD = 4`, `ROLE_OVERHEAD = 4`); CJK underpricing is an open direction (README Dev Note).
- No recall/retrieval mechanism for compacted content in the base packages (grep: zero hits for recall/retriev
  under `packages/compaction`); recovery paths are: raw log shadowing, re-reading the file path named in the image
  placeholder, and the `<recent-messages>` text quote.
