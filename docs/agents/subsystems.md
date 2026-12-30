# Where the subsystems meet

A map for the seams that cost exploration to find. Not a tour of `src` - one line per
place where two subsystems have to agree, because that is where a change starts.

Paths here exist on the branch this file landed on, and each symbol is named with the file
that defines it. Work that is in flight is named by issue/PR instead of by path, so the map
stays true until it lands and gets its row.

## Tool calls (native track and prompt track)

The chain, in order, for a single turn:

| Step | Where |
|---|---|
| Which track this run is on | `src/lib/mcp/agentLoop/resolveAgentToolCapability.ts`, over the capability table in `src/lib/llm/config/tool-call-config.ts` |
| What the model is told | `src/lib/mcp/injection/promptBuilder.ts` - the agent contract on both tracks, plus one tool-channel block when the run is on the prompt track |
| What the request carries | `src/lib/mcp/agentLoop/AgentLoopRunner.ts` - `tools` for the native track, none for the prompt track |
| Turning answer text back into calls | `src/lib/chat/stream/promptTrack.ts`, over `src/lib/llm/adapters/ToolChannelParser.ts`; the text that survives reaches the UI through `src/lib/chat/stream/handlers/ContentEventHandler.ts` |
| The formats it reads | `src/lib/mcp/toolInstruction/formats/pipeline.ts` and `handlers/` - a format is a handler, not a branch |
| What the UI gets | `src/lib/chat/stream/handlers/ToolCallEventHandler.ts` → `src/lib/chat/segments.ts` → `src/components/chat/ToolCallCard.tsx`; the wording is `presentToolCard` in `src/components/chat/toolCardPresentation.ts` |

A card state is a value in `segments.ts`'s `ToolCallStatus`; wording lives beside the card, not
in the stream layer.

## Approval and grants

One answer, three different durable effects, and the split is the thing a change has to respect.

| Step | Where |
|---|---|
| Asking, and waiting | `src/components/chat/ToolCallCard.tsx` renders the question; `src/lib/mcp/pipeline/approvalWait.ts` holds the round-trip (registered before the pending row is written, so a Stop while waiting still settles) |
| What an answer means | `planFilesystemPromotion` and `planShellPromotion` in `src/lib/mcp/pipeline/policy/policy.ts` - pure, six cells, no default branch (ADR-0002) |
| Whether it may run while planning | `isPlanOnlyAllowed` and `isReplayableRead`, both derived from the one table in `src/lib/mcp/pipeline/policy/toolRisk.ts` (ADR-0003) |
| Where `always` lands | filesystem: the allowlist the Rust side enforces, `src-tauri/src/sandbox/mod.rs` (ADR-0004); shell: `setGlobalAccess` in `src/lib/mcp/accessPolicy.ts` |
| Where `unrestricted` lands | per-conversation grants in `src/store/conversationAccessStore.ts`, written from `ToolExecutionPipeline.filesystemGate` and `ToolExecutionPipeline.serverGate` - a narrow grant per directory / shell / tool, knowledge's three reads collapsing into one bucket - never a mute of everything (ADR-0002 amendment) |
| The record | `agent_approvals`, created by `src/lib/migrations/scripts/017_agent_approvals.ts` - one row per call, whose durable state is a `status`; the answer itself is not a column |

The planner's `conversationUnrestricted` column was removed as dead (#251): nothing read it. The
conversation answer is executed only as the narrow grants above - a directory grant, a shell
grant, a per-tool grant, knowledge's reads collapsed into one bucket - so no field on the
planner is left to misread as a mute.
### Android tools

Four native capabilities exist only on Android, and they are a builtin extension: one
`android` extension with one tool group each (#269). The seam that matters is still the gate,
but it is now the registry's, not a parallel table's.

| Piece | Where |
|---|---|
| The capability descriptions | `src/lib/extensions/android/contribution.ts` - four groups (`android_countdown`, `android_document`, `android_photos`, `android_directory`), each with its tools, a declared risk, an `availability` predicate and a lazy `loadAdapter` |
| What the platform can run | `assembly.isExtensionEnabled` answers the platform question live, so the extension is registered on every platform and enabled only where the Kotlin commands exist; the presence questions (`hasAndroidAuthorizedFolders`, `hasAndroidDocumentAttachment`, `hasAndroidPhotoBatchSelection`) arrive as closures injected in `src/lib/extensions/assembly.ts`, because a contribution may not import a native entry point itself |
| What is advertised | injection reads `availableGroups` in `src/lib/mcp/injection/promptBuilder.ts`; `src/lib/mcp/pipeline/adapters/ToolsRegistryAdapter.ts` lists the enabled view, so a capability the chat does not hold is still discoverable (the model can ask for it) but is not injected, and a load record cannot revive it (`stickyWhenLoaded: false`) |
| What is allowed without approval | `ToolExecutionPipeline.serverGate` asks `androidNativeCall` - the manifest's answer to "is this one of the phone's own calls?" - and hands that to `decideServerCall` as `nativeAuthorized`, so the rule (these ask no card, because the user authorized the folder, batch or document outside the chat) stays one line in the policy function and the name list lives in exactly one place (ADR 0001, ADR 0003) |
| The tools themselves | the same four adapters in `src/lib/mcp/pipeline/adapters/`, reached through the contribution's factory on first execution and never during discovery; `adapters/index.ts` no longer names them, so routing order is not a hand-maintained list |
| What the card says | the `presentation` metadata each tool declares in the contribution (title key, kind, which argument is worth showing); `src/components/chat/toolCardPresentation.ts` renders it generically and no longer names the phone's servers - a card for a tool no longer available still reads the registered view, so history keeps the wording it had |
| The server names | claimed by the registry: `serverClaim` for the executor guard, `assembly.claimedExternalServerNames()` for config-time renaming and the external-server filter in the catalog. Claim is about the application, not the platform, so a desktop refuses the names too and a synchronized configuration cannot hand one to an unrelated provider |

The gate keeps its two levels. Availability is per chat (a document attachment, a photo batch),
per app (an authorized folder, which is what #227/#228 decided) or per platform (the clock).
Authorization is per platform: a call outside the current chat's scope is refused by the
executor with a named error (`DOCUMENT_UNAVAILABLE`, `DIRECTORY_NOT_SELECTED`,
`PHOTOS_NOT_SELECTED`, `PHOTOS_UNAVAILABLE`) rather than raising an approval card the user
cannot act on. Adding a capability means adding one group to the extension; the registry
cross-checks every declared risk against `policy/toolRisk.ts` at build time, so a claim that
drifts from the one risk table fails the build instead of quietly widening what runs
unapproved (ADR 0003).

The phone also loses two desktop servers. `fs` and `shell` are absent from its `core` group,
because `mobile.rs` registers neither the `filesystem_*` commands nor the process ones - and
`src/lib/mcp/nativeTools/mobileUnsupported.ts` is the single list both halves read: the catalog
(no tool to call) and `ToolExecutionPipeline` (a call from an old conversation or a prompt-track
model fails with `ANDROID_TOOL_UNAVAILABLE` and the alternative, before the gate and before any
grant). The platform named in the prompt comes from `getRuntimePlatform()`, which answers `android`
for the phone; its `runtime-environment` block has no `Shell:` line and no command examples, so
the model is never told to reach for `bash` (ADR 0006).

## Model list and enablement

One flag decides whether a model may be picked, and one list is what every screen reads.
The seam is that the endpoint, the disk and the open panels cannot each keep their own
answer - #273 made the user's tick authoritative and the list only updated when asked.

| Step | Where |
|---|---|
| The decision | `enabled` on a model row; the rules (absence is "no decision", built-in seeds read enabled) are in `src/lib/provider/modelEnablement.ts` |
| Where it is stored | `<provider>_model_enabled` and `<provider>_models_last_fetch_at` in `provider-models-meta.json`, beside the label map - `setModelEnablement` and `setModelsLastFetchAt` in `src/lib/storage.ts` |
| The list the app reads | `modelRepository` in `src/lib/provider/ModelRepository.ts` - `setEnablement` writes ticks and republishes; a written tick counts as a list change in `isSameModelList`, or the early return drops it before it reaches the disk |
| The panel that writes | `src/components/settings/ModelEnablementDialog.tsx` (title 选择模型), opened from the model dropdown's 管理模型 row and from the phone chooser's count row |
| The write | `ApplyModelEnablementUseCase` in `src/lib/provider/usecases/ApplyModelEnablement.ts` - one write, then a broadcast; only a selection that used a switched-off model is cleared (current conversation ends with no model, the global default is cleared, one toast counts them) |
| The chooser's offer rule | `src/lib/provider/modelPickerVisibility.ts`, one spelling for desktop and phone: a provider with nothing enabled is still offered as a row that cannot be picked |

**Nothing fetches on its own.** Opening the chooser, mounting the settings model list and a
successful connection check used to each pull a list nobody asked for; all three are gone
(`refreshAutoProviderModels` and `isAutoRefreshProvider` went with them). A list is pulled
when the user presses 立即更新 in the panel or 刷新模型列表 in the model row, and once more
by itself: enabling a provider whose list is empty pulls it (`EnsureProviderEnabled` in
`src/lib/provider/usecases/EnsureProviderEnabled.ts`), because there is nothing to pick
otherwise. A connection check takes models only when the caller asks with `withModels`
(`src/lib/provider/check-controller.ts`) - passing it is now explicit, since a check answers
one question and it is not "what does the endpoint offer".

**A refresh merges; it never replaces.** `planModelListMerge` in `src/lib/provider/modelEnablement.ts`
settles what one answer means: offered ids arrive unticked, ids the endpoint stopped offering
are retired, an answer with nothing in it is an outage and keeps the list whole, and a fetch
that failed touches nothing. A retirement is the only case that deletes side records -
label, strategy, parameters and capability overrides go with the row, while a per-model API
key is kept on purpose. A built-in seed is never retired, and a removal set bigger than
`MODEL_REMOVAL_CONFIRMATION_LIMIT` (20) or bigger than half the stored list is held as
pending state on the service until the panel's 确认移除这些模型 dialog is answered; the
rows stay on the list, marked 远端已下线, until then.

## Parameters and the wire

- Storage: `src/lib/parameterBagCodec.ts` encodes sparse v2 records (absent, set, omit).
  `src/types/model-params.ts` derives the flat editor types and defaults from the twelve
  rows of `MODEL_PARAMETER_FLAGS`. Add a regular parameter there and in its control.
- Send, regenerate and preview: `mergeSessionParameterOptions` in
  `src/lib/chat/sendParameterMerge.ts` calls `ModelParametersService.assembleChatOptions`
  in `src/lib/model-parameters.ts`. It resolves both scopes in one traversal before the
  output-budget and provider rules run.
- Which provider takes which field, and what it is called: `src/lib/llm/provider-field-support.ts`
  (`PROVIDER_CONFIGS`, `mapProviderFields`) is the one table, read by the dialogs **and** by every
  provider under `src/lib/llm/providers/` - #142 closed that gap through #184 and #187. What must
  never reach the wire is a narrower, separate rule: `src/lib/llm/wireOptions.ts`.
- Which thinking field a model reads when the mapping table has never met it: the model's advanced
  options may carry a `thinkingCarrier` declaration (#128), next to the sibling-model-name template:

  ```json
  { "thinkingCarrier": { "field": "enable_thinking" } }
  { "thinkingCarrier": { "field": "thinking_budget", "budgets": { "off": 0, "low": 1024 } } }
  ```

  Only `enable_thinking`, `reasoning_effort` and `thinking_budget` are accepted
  (`parseThinkingCarrier` in `src/lib/llm/thinkingLevels.ts`); the declaration replaces the generic
  guess for endpoints nothing is known about, is provenance the user wrote (never endpoint-verified),
  cannot be overridden by a session or message bag, and is stripped at the request boundary like
  every other app-only name.

## Output budget and history compaction

Two parameter-looking things are not both request knobs, and that split is the part worth
remembering:

- **Output length belongs to the provider and the model.** In automatic mode `max_tokens` is
  **not sent at all** - `ModelParametersService.applyOutputBudget` in
  `src/lib/model-parameters.ts` is the single decision point, and a user-set value is
  clamped to the effective window by `resolveOutputBudget` in
  `src/lib/llm/outputBudget.ts`. The one protocol that requires the field is Anthropic:
  `AnthropicProvider` fills its own floor (window/8, clamped to 1024-8192, otherwise the
  manual default) and does not pretend that was a user setting.
- **The context window controls local input budgeting**, not a provider output knob. The
  effective window is the smaller of the reported and user-set limits when both are known.
  Without a known window, history compaction is skipped; result envelopes still have a
  size ceiling. Usage here is a local estimate, not provider billing data.

Before each round, `AgentRunControlPlane.assembleRoundMessages` in
`src/lib/mcp/agentLoop/AgentRunControlPlane.ts` applies the window budget after safety margin,
output reserve, prefix and tool schemas. Automatic summarization defaults to 80% of this
budget; a manual request can force a cut. Keep complete units, including matched tool
rounds, not just user boundaries. Disabling automatic summarization does not disable reuse
of a validated checkpoint. Summary generation is a separate low-priority model call.
Run checkpoints (`kind: context_summary`) are persisted via
`src/lib/mcp/agentLoop/AgentRunEventStore.ts`; the conversation cache is process-local.
A matching fingerprint protects the raw prefix from reprocessing, **not** the wording of
the summary: an incremental update can rewrite the old summary. If a background rewrite
fails and the intact projection fits, it can be deferred, including reuse of an old checkpoint
without a new compaction callback. Over-budget history cannot use that fallback.

`src/components/chat/ContextCompactionNotice.tsx` marks the rounds that used a summary
(`chatUi.compaction.summary`); that notice lives in `src/store/contextCompactionStore.ts`, which
holds at most 50 conversation ids (`MAX_NOTICES`) - older markers age out on their own, so an old
round stops showing the notice without anything being deleted.

## Lost tool results, incorrect success, or repeated attachment reads

Start with the [pre-fix evidence and follow-up tests](../acceptance/ledger-and-recovery-audit.md).
Inspect the assembled request in a synthetic fixture, not only the UI card or saved event.
Desktop and Android share this path. A browser-only run bypasses Tauri offload.

| Symptom | Trace and invariant |
|---|---|
| Failed tool looks successful | `src/lib/mcp/agentLoop/AgentLoopRunner.ts` determines execution failure before storage and records it alongside the stored result. `src/lib/mcp/toolResultAttachments.ts` returns `stored` for persistence and `resultStatus` for execution. A legacy attachment's `ok: true` proves neither execution nor task completion. Check both model projections and the separate regeneration digest; uncertainty is not permission to retry. |
| ID gone after compaction | Follow the successful write and index insert → runner-issued `resultAttachmentId` → `src/lib/mcp/pipeline/context/taskLedger.ts` → `src/lib/mcp/pipeline/context/runTaskLedger.ts`. Only the newest four handles are retained, separately from the last twelve calls. No preview bodies, model-authored IDs or arbitrary tool payload IDs. Old events without provenance are not backfilled. |
| ID visible but read denied | `src/lib/mcp/pipeline/adapters/ToolResultAdapter.ts` supplies the conversation and current run. The recursive query in `readToolResultAttachment` requires the same conversation and an attachment owned by this run or an ancestor. A handle is not a grant. Check lineage and deletion before investigating file cleanup; never broaden the query to the entire conversation. |
| Reading a page creates another attachment or skips text | `src/lib/mcp/pipeline/context/resultEnvelope.ts` fits the serialized page to 16,000 UTF-16 code units **including** metadata and JSON escaping. Model projection fits the encoded message again. Follow the **displayed** `nextOffset`, not the requested limit or byte count. If shortened, the page is incomplete. Never split a surrogate pair. |
| Preview still overflows | `resultWireBudget` in `src/lib/mcp/pipeline/context/ContextWindowManager.ts` targets 40% of variable input for a batch of result envelopes. `src/lib/mcp/pipeline/context/ConversationEventLog.ts` shares it among outstanding calls with a 512-character floor. This is not a guarantee for huge arguments, many calls or arbitrary inline results. Inspect both tool-role and text-wrapper requests. |

The ledger is historical user-role data between the summary and intact tail, never system
policy or part of the shared checkpoint. Only explicit continuation inherits its bounded
facts. Queued input is not a correction until delivered. Model notes are advisory. The
note fits the smallest of 1,536 estimated tokens, 12% of input budget and remaining space;
handles can be dropped under pressure. Check a deferred rewrite as well as a fresh summary.
Do not add a model call to reconstruct missing handles.

**Offline regression check** (no live model needed):

```sh
pnpm exec vitest run docs/acceptance/attachment-continuity.audit.test.ts \
  src/lib/mcp/__tests__/toolResultAttachments.test.ts \
  src/lib/mcp/__tests__/toolResultRecovery.audit.test.ts \
  src/lib/mcp/pipeline/context/__tests__/taskLedger.test.ts \
  src/lib/mcp/agentLoop/__tests__/taskLedgerRoundTrip.test.ts \
  src/lib/mcp/agentLoop/__tests__/AgentLoopRunner.test.ts \
  src/lib/mcp/nativeTools/__tests__/mobileToolSet.test.ts
```

### Open performance follow-up: whole-file reads (P2)

Each authorized page calls `readTextFile` before slicing. Only explicit attachment reads
pay this cost, not every turn, offload or summary. The reader defaults to 8,000 UTF-16
units and clamps requested lengths to 1,000–16,000 before envelope fitting. For a file
of B bytes and k pages read, roughly k × B bytes are read and decoded across calls,
not necessarily fetched from disk
or resident simultaneously. A page limit bounds the response, not peak working memory.

Before replacing the reader, compare first, middle and repeated pages of synthetic ASCII,
CJK and emoji files on desktop and Android. Measure latency, bytes transferred and peak
memory without logging content. Escalate on reproducible stalls, timeouts or memory kills.

**Preferred path (B, not implemented): native range reads with a sparse position index.**
Keep `tool_result__read` and its UTF-16 cursor contract. Seeking directly to that byte
offset corrupts non-ASCII pages; scanning from zero repeats work, and caching whole files
retains the very memory this change should save.

1. **Index on write.** For large immutable attachments, record pairs of cumulative UTF-16
   units and UTF-8 byte positions, starting at `(0, 0)`. Sample at character boundaries
   roughly every 4,096 UTF-16 units (a starting point to benchmark, not a protocol constant).
   Bind the versioned index to the attachment and its recorded content hash. Publish it
   atomically; index failure must not invalidate a successfully stored result.
2. **Read in Rust.** Retain the conversation and run-lineage check and app-data confinement.
   Never accept a model-supplied filesystem path or widen permissions. Find the last indexed
   position at or before the requested offset, seek there, decode forward to the correct
   boundary and return only a bounded page. Handle UTF-8 sequences split across buffers,
   surrogate pairs and EOF. Keep both envelope limits and derive `nextOffset` from the
   text actually shown, not from bytes read ahead.
3. **Migrate lazily.** For old files or missing, stale or malformed indexes, fall back to
   the existing authorized reader and rebuild on demand. Do not rehash the full file on
   every page. Retire indexes with their attachments, including interrupted writes and
   deletion races. A missing or unauthorized attachment must never trigger a fallback read.
4. **Accept against the old reader.** Compare random pages and complete reassembly on both
   platforms, including escaped text, boundary emoji, legacy files and corrupt indexes.
   Verify cross-run denial and deletion. For indexed reads near EOF, measure that bytes
   decoded scale with the index interval plus page size, not total file size; check peak
   memory and latency against the baseline before enabling the new path.

## Window and chrome

- The preset UI is `src/components/settings/PersonalizationSettings.tsx`. The work-area clamp
  landed in #171: `src/lib/window/windowFit.ts` on the web side, `window_fit.rs` in `src-tauri/src/`
  on the native side, with `src/lib/window/windowState.ts` and `windowControls.ts` beside them.
- Known traps: `docs/tauri-window-pitfalls.md`; screenshotting is `scripts/shot/`.

## Interface language (zh-CN / en-US)

The UI is bilingual, and the seam is that three things have to agree: the dictionaries,
the store that holds the choice, and the components that render it.

| Step | Where |
|---|---|
| The copy | `src/i18n/locales/zh-CN.ts` and `en-US.ts`; the shared key set is `src/i18n/types.ts` (`TranslationKey`) |
| The contract between them | `src/i18n/__tests__/index.test.ts` - same keys both sides, same `{placeholders}` per key |
| The choice and its persistence | `src/store/localeStore.ts` (`locale`, `t`, `initialized`); `<html lang>` is set from it via `getHtmlLang` |
| Reading it in a component | `useTranslation()` in `src/i18n/useTranslation.ts`; outside React, `useLocaleStore.getState().t` |
| Applying it without a reload | components must read `t` at render time - a label built once at module scope keeps the language it was built in |

Three consequences that are easy to miss from inside a component:

- **A new key is three edits**: both dictionaries and `types.ts`. The dictionary files
  are append-only for formatting reasons - a reflow of one is a 2,000-line diff.
- **Anything persisted as text is frozen in the language it was written in**. Stopped-run
  markers, send-failure reasons and seeded knowledge data are stored strings, so they
  render as stored; translating them at render time needs the event, not the sentence.
- **Model-facing text is not UI text.** Prompts stay English regardless of the interface
  language (`docs/prompt-language.md`), and `src/lib/prompts/__tests__/prompt-language.test.ts`
  also checks the one prompt assembled in the send path.
- **Provider and catalogue labels travel with the language too**: `src/lib/models.json`
  carries `descriptionEn` beside the Chinese description, and the model managers pick
  per locale. A model *name* is an identifier and is never translated.

Verification, in order: `npx vitest run src/i18n src/lib/prompts`, then
`node scripts/e2e/i18n-locale-acceptance.mjs` against a built binary (`CHATLESS_E2E_APP`)
with a WebDriver on `127.0.0.1:4444` - it switches language in the real window, walks every
route and settings tab, and fails on Chinese interface copy left behind.

## Where the rules live

- Agent behaviour and the PR bar: `docs/agents/maintenance.md`.
- Product identity and what may enter the core: `docs/agents/constraints.md`.
- Model-facing prompt language: `docs/prompt-language.md`.
- What a tool call may do and who decides: `docs/default-permissions.md`, with
  `docs/adr/0001-tool-policy-is-pure-pipeline-owns-side-effects.md` (the decision is a pure
  function), `docs/adr/0002-always-keeps-two-meanings-promotion-grid-enumerated.md` (what each
  approval answer means, per scope), `docs/adr/0003-one-tool-risk-table-two-predicates.md` (one
  risk table behind two predicates) and `docs/adr/0004-rust-allowlist-is-the-filesystem-enforcement-point.md`
  (where filesystem enforcement actually lives). The words themselves are normative in
  `GLOSSARY.md`: approval, risk, permission and prompt language each have one name there.
