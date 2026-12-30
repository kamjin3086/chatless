# Long-run ledger and tool-result recovery audit

Scope: December 2026 working snapshot following the first task ledger implementation. Synthetic inputs only. No production behavior, schema, permission or model defaults changed.

- [x] Check the original offline scoring and continuity tests before expansion.
- [x] Add paired long-run probes with reversals and exact scoring.
- [x] Run local models and distinguish measurements from deterministic assertions.
- [x] Trace file storage, registration, replay and cleanup on both platforms.
- [x] Verify paging and continuation with synthetic fixtures.
- [x] Review the isolated changes and run project gates.

## Local evaluation

Run one local model per process. Omit `CHATLESS_LEDGER_LONG` for the original three-cut, independently summarized experiment. Without explicit opt-in these tests make no model requests.

```sh
CHATLESS_LEDGER_EVAL=1 CHATLESS_LEDGER_LONG=1 \
CHATLESS_LEDGER_URL=http://127.0.0.1:8101/v1 CHATLESS_LEDGER_MODEL=Qwen4-35B-A3B \
pnpm exec vitest run --config docs/acceptance/vitest.config.ts docs/acceptance/ledger-fidelity.audit.test.ts
```

The [fixture](ledger-long-fixture.ts) has 106 events: four user inputs, six invocation events and 96 observations. Eight forced cuts use the real control plane in text-wrapper mode. The probes share a single summary and tail per round; only the historical ledger note is removed for the baseline. Probe order alternates. Each probe asks for the original project ID, current policy ID, publication state, two tool names by outcome and exact current report path. Three policy reversals include a Unicode path. Each answer has six exact-match fields. These are correlated recall checks, not 48 independent tasks, a measure of actual tool behavior or proof of compliance. Probe answers never enter subsequent history.

## Follow-up regression coverage

For current behavior, failure triage, the offline test command and the outstanding whole-file read cost, see the [maintenance guide](../agents/subsystems.md#lost-tool-results-incorrect-success-or-repeated-attachment-reads). The scores below are historical measurements, not release thresholds.

The observations below describe the **pre-fix** snapshot. The linked tests now check the repaired behavior: a bounded projection of newly recorded attachment handles survives lossy summaries and explicit continuations; reader pages fit the serialized storage ceiling and use the displayed cursor; previews and page text share a per-batch input allowance. Storage success no longer implies execution success, including in regenerated digests of legacy envelopes. Old events without a runner-issued handle are not retroactively promoted into ledger references. The 4,096-token fixture is a regression case, not a guarantee that every call batch fits. Full-file native reads remain a separate performance question.

## Storage and retrieval

- `src/lib/mcp/agentLoop/AgentLoopRunner.ts` computes the failure flag before externalization. The attachment contains the serialized value returned by the pipeline, not necessarily the original dataset. For example, `src-tauri/src/filesystem/commands.rs` can return a selected line range or capped matches. Reading the saved payload cannot recover data already omitted upstream.
- `src/lib/mcp/toolResultAttachments.ts` uses a 16,000 UTF-16 code-unit inline ceiling in Tauri. The preview is roughly 4,000 units at each end, independent of the active token budget. The backing text is under application data and metadata is indexed in SQLite. The non-Tauri branch returns the input unchanged. Desktop and Android capabilities allow application-data reads and writes. The core registry advertises the reader; Android's mobile filter excludes desktop filesystem and shell servers, not the result reader. This is a source check, not device validation.
- Running the production recursive SELECT in an in-memory SQLite fixture admitted the owner and its child, not its parent, a sibling, an unrelated run or another conversation. Visibility follows recorded parent links, not merely conversational proximity. Migration 016 cascades metadata deletes. The pending cleanup queue and `src-tauri/src/tool_result_cleanup.rs` handle conversation file cleanup separately; a metadata cascade alone is not physical deletion.
- The [continuity audit](attachment-continuity.audit.test.ts) reproduces reference loss in both native tool and text-wrapper projections: a synthetic envelope and ID are visible before compaction, but after a deliberately lossy summary the event log alone retains the ID. The ledger retains the failed call, not its handle. Before compaction, this single preview plus short fixture already costs over 3,200 estimated tokens. This is not a provider token count.
- Every page uses `readTextFile` on the whole attachment before slicing. For a file of size N and page size P, reading all pages can transfer roughly N times ceil(N/P) from native storage. Each individual page is bounded, but native I/O is not proportional to page size. No native performance benchmark was run.
- The event's `isError` flag is separate from the serialized envelope. Both raw projections serialize the output, where `ok: true` means saved, not executed successfully. The ledger can retain failures but does not by itself fix the pre-compaction ambiguity.

## Measurements and priorities

The final Qwen4-35B-A3B paired trial scored 22/48 without the note and 48/48 with the note. By round: 6, 0, 2, 2, 3, 3, 3, 3 versus eight sixes. An exploratory run using only bare tool names scored 32/48 in both arms. The final scorer accepts the exact bare name or its two known namespace encodings; it rejects arbitrary namespaces and substring matches. The exploratory answers were not retained or rescored. The separate Qwen3.8-Flash-Next-instruct trial timed out. Other endpoint availability failures are not recall scores. No cross-model conclusion is supported.

The deterministic stress test in `src/lib/mcp/agentLoop/__tests__/taskLedgerRoundTrip.test.ts` injects ten lossy summaries, ten delivered revisions and two continuation handoffs in each projection. It checks the assembled request, not actual model compliance. The handoffs use the event carrier directly; no real interruption or process restart was performed.

1. Preserve bounded authorized attachment references outside generated summaries and keep original execution status separate from storage status. Do not copy the preview into the ledger. Never bypass the existing lineage check.
2. Budget the serialized preview and reader envelope, including escaping and the retained round. Both projections rejected an offloaded final result in a 4,096-token window with 1,024 reserved. The adapter round-trip audit in `src/lib/mcp/__tests__/toolResultRecovery.audit.test.ts` also reproduced a new attachment instead of a page for both 16,000 plain characters and 8,000 quotes. The nested envelope has no top-level next offset. Ordinary pages reassembled across an emoji boundary. These tests use in-memory filesystem and database doubles; the failing expectations have since been inverted.
3. Consider native bounded reads after measuring large-file I/O. Keep offsets compatible with existing UTF-16 boundaries. No new permission or storage layer is warranted by this audit.
