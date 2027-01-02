# Lossless text-tool delivery and safe answer recovery

**Status:** Proposed, not implemented. Rechecked 2027-01-01 against `57c08d0` **plus the local Android fixes** on `feat/platform-builtin-skills`. The local recovery, telemetry and text normalization changes are not all in that commit. Recheck the actual integration base before coding. [Implementation plan](../plans/2027-01-01-text-tool-delivery.md).

## Evidence and limits

At 17:53:48 the OpenAI-compatible endpoint returned HTTP 200, `finish_reason=stop`, 47 reasoning characters and 103 content characters. The request used prompt tools, no native schemas, and one image in an older user turn. The last user turn was text. Chatless recorded 47 thinking characters, zero content, zero calls and no recovery. The tool did not run. Do not interpret `contentChars` at the runner as raw wire length.

Two independent failures were reproduced. Replaying the sanitized chunk boundaries through the provider lost the body. Direct extraction of that same body returned `default` / `script__run` without arguments. The base thinking strategy gates both XML markers, but its MCP parser only recognizes one; clearing the gated buffer on a miss prevents the later not-executed path. Separately, the recovery guard checks for images anywhere in history. A runner probe with identical thinking-only output made one request with a historical image and two without it.

The earlier search failures (30,042 ms and 347 ms) belong to a different turn. Duration alone does not identify a timeout, credentials problem or upstream fault. There is no evidence that either caused the clock failure.

## Decisions

1. **One owner for text calls.** Providers decode transport, preserve native tool metadata, distinguish reasoning from answer text and enforce turn boundaries. Only the prompt track recognizes executable text calls. Native, disabled, regeneration and answer-only modes never promote textual examples to actions. Reasoning, user text, document excerpts and tool results are never parsed as assistant instructions. An answer-only pass may detect and reject an attempted call, not dispatch it.
2. **No silent loss or double dispatch.** Each candidate in assistant content has one outcome: literal text, one parsed request, or a visible not-executed result. Preserve surrounding prose. An incomplete transport is not a completed call. Never run a partial call. A bad candidate must not disappear because another one parsed. Finalize once per step even with repeated completion markers. The runner still commits before effects and the existing policy remains authoritative.
3. **Compatibility without guessing.** Keep the canonical prompt protocol. Add the observed nested function/parameter dialect as input only. Use the existing name resolver and current eligible tools, never an invented `default` server. Preserve exact string arguments, including source code. Reject ambiguous names, duplicate keys and uncertain conversions; do not repair code or infer permissions. Existing canonical forms and native IDs must keep their semantics.
4. **Recovery is not tool repair.** A valid call gets its real tool result. A malformed call gets a not-executed card. Only clean reasoning-only completion can request one extra answer. Current-turn images still exclude recovery. For older images, construct a request-local text-only projection, explicitly say images are unavailable, and never send their bytes, URLs or carrier fields again in that pass. If safe projection cannot be proven, skip and report why. Never edit durable history or weaken recipient checks. Keep cancellation, regeneration, steering and budget rules.
5. **Observable, not invasive.** Log bounded counts and enumerated outcomes at the provider and runner boundaries, including recovery skips. No raw messages, reasoning, code, images, arguments, search queries, headers or credentials in new diagnostics. Keep search investigation independent; classify before changing behavior.

## Scope and acceptance

The same semantics apply on Android and desktop. No new dependencies, tool grants, execution engine, prompt-only workaround, automatic search fallback or retry of side effects. Serialized request size is informational. The ship criterion is that the sanitized incident reaches the authorized clock adapter once, supplies the result to the next model step, and renders an answer without raw markup, a duplicate card or a recovery request. An unauthorized attempt must have zero native invocations. Verify malformed, quoted, split and repeated inputs independently. Offline replay is required and does not replace physical-device or live-model acceptance.

A regex patch alone leaves the upstream gate and native-track ambiguity in place. A wholesale provider rewrite would also disturb unrelated transport and thinking logic. Move ownership in one tested cutover, with the syntax extension, recovery and search work independently reversible.
