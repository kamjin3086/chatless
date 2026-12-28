import { ToolCallCoordinator } from '@/lib/mcp/ToolCallCoordinator';
import { type ApprovalDecision, type PendingApprovalScope } from '@/store/authorizationStore';
import { EVERYDAY_DIRECTORY_PERMISSIONS } from '@/lib/filesystemAllowlist/permissions';
import { resolveAccess } from '@/lib/mcp/accessPolicy';
import { conversationToolKey, hasConversationToolGrant, getConversationDirectoryGrant, isConversationAutomatic, useConversationAccessStore } from '@/store/conversationAccessStore';
import { shouldAutoAuthorize } from '@/lib/mcp/authorizationConfig';
import { mobileUnsupportedReason } from '@/lib/mcp/nativeTools/mobileUnsupported';
import { getAgentExperienceConfig } from '@/lib/mcp/experience/agentExperienceConfig';
import {
  isPositiveFiniteNumber,
  NATIVE_KILL_GRACE_MS,
  resolveToolTimeoutMs,
  ToolDeadlineError,
  withExecutionDeadline,
} from './toolDeadline';
import { findUnresolvedAliasInValues, resolveAllowlistPath } from '@/lib/filesystemAllowlist';
import { useFilesystemAllowlistStore } from '@/store/filesystemAllowlistStore';
import {
  grantCallScopedPaths,
  syncFilesystemAllowlistToBackend,
  type CallScopedGrant,
} from '@/lib/filesystemAllowlist/backendSync';
import { markError, markPendingAuth, markSuccess } from './ToolCardUpdater';
import type { ToolAdapter } from './ToolAdapter';
import { ToolInvocation } from './ToolInvocation';
import { appendWorkspaceToolStep } from '@/lib/agentWorkspace/manifestService';
import { buildFatalErrorHints, buildHelpfulNonOkMessage, detectFatalFailure, isNonFatalNonOkResult, markKnownFailure } from './toolResultDiagnostics';
import { isDirectorySemanticFsTool, isFilesystemServer, isShellServer, normalizeServerName } from '@/lib/mcp/toolNaming';
import { filesystemOp, isPlanOnlyAllowed, isReplayableRead } from './policy/toolRisk';
import { androidNativeCall } from '@/lib/extensions/assembly';
import { dirnameOf, hasFilesystemPaths, resolveFilesystemCall } from './policy/resolveCall';
import { buildAuthDeniedResult } from './present';
import { waitForCallApproval } from './approvalWait';
import { allowsTemporaryServerApproval, decideFilesystemCall, decideServerCall, planFilesystemPromotion, planShellPromotion } from './policy/policy';
import type { AllowlistDirectory } from '@/lib/filesystemAllowlist';

function normalizeSlashPath(p: unknown): string {
  if (typeof p === 'string') return p.trim().replace(/\\/g, '/');
  if (typeof p === 'number' || typeof p === 'boolean' || typeof p === 'bigint') return String(p).trim();
  return '';
}

// 门用 ready / halted 记录告诉 run() 是继续还是原样返回这个结果；模块级一份，
// 免得每扇门自己发明一种"提前结束"的写法。
const halt = (result: unknown) => ({ kind: 'halted' as const, result });

export type ToolExecutionPipelineDeps = {
  adapters: ToolAdapter[];
};

function isDirectoryScopedFilesystemTool(tool: string): boolean {
  return isDirectorySemanticFsTool(tool);
}

/**
 * 统一工具执行管线：去重 -> 授权 -> 执行 -> 更新卡片 -> 返回结果
 *
 * 多工具顺序和下一模型步由 AgentLoopRunner 统一承担；Pipeline 只负责一次调用。
 */
/**
 * One line per tool call into the console, which is what the phone's log export carries.
 *
 * Before this, an exported log could say that a run happened but not which call failed or with
 * what answer, so a report from a phone that is not plugged in could not be read. Failures are
 * the interesting half, so they keep the code and the message the model was handed; successes
 * stay one short line each.
 */
function logToolCall(
  invocation: ToolInvocation,
  result: unknown,
  ms: number,
): void {
  const name = `${invocation.server}__${invocation.tool}`;
  const record = result as
    | { error?: { code?: string; message?: string }; skipped?: boolean; reason?: string }
    | null;
  if (record?.error) {
    console.warn(
      `[tool] ${name} FAILED ${ms}ms ${record.error.code ?? 'ERROR'} :: ${clip(record.error.message ?? '', 300)}`,
    );
    return;
  }
  if (record?.skipped) {
    console.info(`[tool] ${name} skipped ${ms}ms ${record.reason ?? ''}`.trim());
    return;
  }
  console.info(`[tool] ${name} ok ${ms}ms args=${clip(safeArgs(invocation.args), 160)}`);
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function safeArgs(args: unknown): string {
  try {
    return JSON.stringify(args ?? {});
  } catch {
    return '{…}';
  }
}

export class ToolExecutionPipeline {
  private coordinator = ToolCallCoordinator.getInstance();
  private adapters: ToolAdapter[];

  constructor(deps: ToolExecutionPipelineDeps) {
    this.adapters = deps.adapters;
  }

  private findAdapter(invocation: ToolInvocation): ToolAdapter | null {
    for (const a of this.adapters) {
      if (a.canHandle(invocation)) return a;
    }
    return null;
  }

  async run(invocation: ToolInvocation, signal?: AbortSignal): Promise<unknown> {
    const started = Date.now();
    const result = await this.runInner(invocation, signal);
    logToolCall(invocation, result, Date.now() - started);
    return result;
  }

  private async runInner(invocation: ToolInvocation, signal?: AbortSignal): Promise<unknown> {
    const { assistantMessageId, server, tool, args, callId } = invocation;
    if (this.coordinator.isMessageCancelled(assistantMessageId)) {
      return { skipped: true, reason: 'CANCELLED', messageId: assistantMessageId };
    }
    const cardId = invocation.ensureCardId();
    if (this.coordinator.isToolCardCancelled(assistantMessageId, cardId)) {
      return { skipped: true, reason: 'CARD_CANCELLED', messageId: assistantMessageId, cardId };
    }
    const lockResult = invocation.lockKey
      ? { acquired: true, key: invocation.lockKey }
      : this.coordinator.tryAcquireToolCallLock({
          messageId: assistantMessageId,
          server,
          tool,
          args,
          callId,
          cardId,
          source: 'execute',
        });

    // 去重（若未拿到锁则直接返回）
    if (!lockResult.acquired) {
      return { skipped: true, reason: 'DUPLICATE_CALL', callKey: lockResult.key };
    }
    const callKey = lockResult.key;

    const adapter = this.findAdapter(invocation);
    if (!adapter) {
      const msg = `No adapter for tool: ${server}.${tool}`;
      markError({ assistantMessageId, server, tool, cardId }, msg);
      this.coordinator.markToolCallComplete(callKey, 'failed');
      return { error: 'NO_ADAPTER', message: msg };
    }

    // 手机上没有桌面那套 fs / shell 后端（mobile.rs 未注册这些命令），在审批
    // 与建立授权之前挡下，并把可用的替代品说清楚。
    const unsupported = mobileUnsupportedReason(server, tool);
    if (unsupported) {
      markError({ assistantMessageId, server, tool, cardId }, unsupported);
      this.coordinator.markToolCallComplete(callKey, 'failed');
      return { ok: false, error: { code: 'ANDROID_TOOL_UNAVAILABLE', message: unsupported, server, tool } };
    }

    if (invocation.planOnly && !isPlanOnlyAllowed(server, tool)) {
      const blocked = {
        ok: false,
        error: {
          code: 'PLAN_ONLY_BLOCKED',
          message: `Plan-only mode forbids tools with side effects: ${server}.${tool}`,
          server,
          tool,
        },
      };
      markError({ assistantMessageId, server, tool, cardId }, blocked.error.message);
      this.coordinator.markToolCallComplete(callKey, 'failed');
      return blocked;
    }

    // 授权 + filesystem allowlist gate（统一文件系统安全边界）
    let execInvocation: ToolInvocation = invocation;
    let revokeCallGrants: (() => Promise<void>) | undefined;
    // Session working directories and single approvals are granted for this
    // call only. They must never be written into the persisted allowlist.
    const callGrants: CallScopedGrant[] = [];
    let sessionWorkDir: string | undefined;
    const srvLower = normalizeServerName(server);

    if (isShellServer(srvLower)) {
      const prepared = await this.prepareShellCall({ invocation, server, tool, cardId, callKey, callId, assistantMessageId });
      if (prepared.kind === 'halted') return prepared.result;
      execInvocation = prepared.invocation;
      sessionWorkDir = prepared.sessionWorkDir;
    }


    if (isFilesystemServer(srvLower)) {
      const gate = await this.filesystemGate({ invocation, server, tool, cardId, callKey, callId, assistantMessageId });
      if (gate.kind === 'halted') return gate.result;
      execInvocation = gate.invocation;
      if (gate.sessionWorkDir) sessionWorkDir = gate.sessionWorkDir;
      callGrants.push(...gate.grants);
    } else {
      const gate = await this.serverGate({ invocation, execInvocation, server, tool, cardId, callKey, callId, assistantMessageId });
      if (gate.kind === 'halted') return gate.result;
    }

    // Register the grants for this call right before it can touch disk. They
    // are revoked in the finally block below, so an approval never outlives the
    // call it was given for.
    if (sessionWorkDir) {
      // The session folder is created on first real use. The model is about to
      // touch files or run a command with this directory as its cwd, so it has to
      // exist now - a chat that never gets here leaves no folder behind.
      //
      // Only an app-managed @WorkDir reaches this block. A project folder is
      // resolved separately and never receives the default session grant.
      try {
        const { useConversationAttachmentStore } = await import('@/store/conversationAttachmentStore');
        const attachments = useConversationAttachmentStore.getState();
        if (attachments.isSessionDirInUse(invocation.conversationId)
          && !attachments.isWorkspaceMaterialized(invocation.conversationId)) {
          const { ensureConversationWorkspaceMaterialized } = await import('@/lib/agentWorkspace/workspaceService');
          await ensureConversationWorkspaceMaterialized(invocation.conversationId);
        }
      } catch (error) {
        console.warn('[ToolExecutionPipeline] 准备工作目录失败:', error);
      }
      callGrants.push({
        path: sessionWorkDir,
        permissions: { read: true, write: true, create: true, delete: false },
      });
    }
    if (callGrants.length) {
      try {
        revokeCallGrants = await grantCallScopedPaths(callGrants, { runId: assistantMessageId, callId });
      } catch (error) {
        // Never execute a call when its grants were not established. Preserve
        // the recovery action shown when a conversation grant cannot be revalidated.
        const sessionScopeChanged = callGrants.some((grant) => grant.expectedCanonicalPath !== undefined);
        const message = sessionScopeChanged
          ? '已授权的目录或目标无法重新验证，请撤销本会话授权后重试。'
          : `Failed to establish the call-scoped filesystem grant: ${error instanceof Error ? error.message : String(error)}`;
        const failure = {
          ok: false,
          resultStatus: 'failed',
          error: { code: sessionScopeChanged ? 'SESSION_SCOPE_CHANGED' : 'CALL_SCOPE_FAILED', message, server, tool },
        };
        markError({ assistantMessageId, server, tool, cardId }, message);
        try {
          await appendWorkspaceToolStep({
            conversationId: invocation.conversationId,
            assistantMessageId,
            cardId,
            callId,
            server,
            tool,
            args: (execInvocation.args || args || {}) as any,
            result: failure,
          });
        } catch {
          // ignore
        }
        this.coordinator.markToolCallComplete(callKey, 'failed');
        return failure;
      }
    }

    try {
      return await this.executeAndReport({ signal, invocation, execInvocation, adapter, server, tool, cardId, callKey, callId, assistantMessageId });
    } finally {
      await revokeCallGrants?.().catch(() => {});
    }
  }

  /**
   * One approval round-trip. Marks the card pending, waits for the answer, then
   * hands back either the answer or the result the caller must return: the
   * cancellation checks, the denial card and its workspace step used to be
   * written twice, once per branch, which is how they started to drift.
   */
  private async requestApproval(params: {
    assistantMessageId: string
    conversationId: string
    server: string
    tool: string
    cardId: string
    callKey: string
    callId?: string
    args: Record<string, unknown>
    scope?: Record<string, unknown>
    approvalScope?: PendingApprovalScope
    denyMessage: string
    denyFs?: { op?: string; inputPath?: string; resolvedPath?: string; suggestDir?: string }
  }): Promise<{ kind: 'approved'; answer: ApprovalDecision; revision: number } | { kind: 'halted'; result: unknown }> {
    const { assistantMessageId, conversationId, server, tool, cardId, callKey, callId } = params;
    markPendingAuth({ assistantMessageId, server, tool, cardId });
    const approval = await waitForCallApproval({
      id: `${assistantMessageId}:${cardId}`,
      runId: assistantMessageId,
      conversationId,
      callId,
      server,
      tool,
      args: params.args,
      scope: params.scope,
      approvalScope: params.approvalScope,
      isCancelled: () => this.coordinator.isMessageCancelled(assistantMessageId),
    });

    if (this.coordinator.isMessageCancelled(assistantMessageId)) {
      this.coordinator.markToolCallComplete(callKey, 'failed');
      return { kind: 'halted', result: { skipped: true, reason: 'CANCELLED', messageId: assistantMessageId } };
    }
    if (this.coordinator.isToolCardCancelled(assistantMessageId, cardId)) {
      this.coordinator.markToolCallComplete(callKey, 'failed');
      return { kind: 'halted', result: { skipped: true, reason: 'CARD_CANCELLED', messageId: assistantMessageId, cardId } };
    }
    if (!approval.approved) {
      markError({ assistantMessageId, server, tool, cardId }, params.denyMessage);
      this.coordinator.markToolCallComplete(callKey, 'failed');
      const denied = buildAuthDeniedResult({
        server,
        tool,
        message: 'User denied authorization',
        conversationId,
        assistantMessageId,
        cardId,
        args: params.args,
        fs: params.denyFs,
      });
      try {
        await appendWorkspaceToolStep({
          conversationId,
          assistantMessageId,
          cardId,
          callId,
          server,
          tool,
          args: params.args,
          result: denied,
        });
      } catch {
        // ignore
      }
      return { kind: 'halted', result: denied };
    }
    return { kind: 'approved', answer: approval.decision, revision: approval.revision };
  }

  /**
   * Non-filesystem tools use conversation approval on top of existing server
   * policy. Administrative operations with mandatory prompts are not promoted.
   */
  private async serverGate(params: {
    invocation: ToolInvocation
    execInvocation: ToolInvocation
    server: string
    tool: string
    cardId: string
    callKey: string
    callId?: string
    assistantMessageId: string
  }): Promise<{ kind: 'ready' } | { kind: 'halted'; result: unknown }> {
    const { invocation, execInvocation, server, tool, cardId, callKey, callId, assistantMessageId } = params;
    const args = invocation.args as Record<string, unknown> | undefined;

    const isShell = isShellServer(server);
    // Shell trust comes from the access policy: the persisted switch or the
    // choice this conversation's user already made on an approval card.
    const autoAuth = isShell
      ? (await resolveAccess('shell', invocation.conversationId)) === 'unrestricted'
      : await shouldAutoAuthorize(server);
    const effectiveArgs = (execInvocation.args || args || {}) as any;
    const temporaryEligible = allowsTemporaryServerApproval(server, tool);
    const conversationApproved = temporaryEligible && (isConversationAutomatic(invocation.conversationId)
      || hasConversationToolGrant(invocation.conversationId, server, tool));
    if (!conversationApproved && decideServerCall({
      server, tool, autoAuthorize: autoAuth,
      // Whether this call belongs to the phone's own tools is the manifest's answer, read
      // here so the policy function stays a function of its arguments (ADR 0001). The phone
      // authorized these outside the chat, so they ask no card.
      nativeAuthorized: androidNativeCall(server, tool),
    }) === 'ask') {
      const approval = await this.requestApproval({
        assistantMessageId, conversationId: invocation.conversationId,
        server, tool, cardId, callKey, callId,
        args: (effectiveArgs || {}) as Record<string, unknown>,
        approvalScope: isShell
          ? { kind: 'shell', command: String(effectiveArgs?.command || ''), automaticEligible: true }
          : { kind: 'tool', toolKey: conversationToolKey(server, tool),
              label: conversationToolKey(server, tool) === 'knowledge:read' ? '知识库读取' : `${server}.${tool}`, automaticEligible: temporaryEligible },
        denyMessage: '用户拒绝授权此工具调用',
      });
      if (approval.kind === 'halted') return halt(approval.result);

      if (temporaryEligible && approval.answer === 'unrestricted') {
        useConversationAccessStore.getState().grantTool(invocation.conversationId, conversationToolKey(server, tool), approval.revision);
      }
      // Preserve the existing, explicitly selected persistent shell preference.
      if (isShell) {
        const promotion = planShellPromotion({ answer: approval.answer });
        if (promotion.globalUnrestricted) {
          try {
            const { setGlobalAccess } = await import('@/lib/mcp/accessPolicy');
            await setGlobalAccess('shell', 'unrestricted');
          } catch (error) {
            console.warn('[ToolExecutionPipeline] persisting shell trust failed:', error);
          }
        }
      }
    }

    return { kind: 'ready' };
  }

  /**
   * The outer execution guard for one dispatch. An adapter that enforces its
   * deadline natively (the shell hands its timeout to the sandbox, which kills
   * the process tree there) gets that deadline plus a grace margin, so the
   * known timeout result lands before the guard could report an unknown
   * effect. Everything else gets the run-settings tool timeout, with the
   * 30 minute design fallback when no finite positive value is available.
   */
  private async executionDeadlineMs(
    adapter: ToolAdapter,
    invocation: ToolInvocation,
  ): Promise<number> {
    const native = adapter.executionDeadlineMs
      ? await adapter.executionDeadlineMs(invocation)
      : undefined;
    if (isPositiveFiniteNumber(native)) return native + NATIVE_KILL_GRACE_MS;
    return resolveToolTimeoutMs();
  }

  /**
   * 执行并记账：按"只有读操作可重放"的规则重试、更新工具卡片、把失败收拢成模型用得上
   * 的回执。这里的返回值就是 run() 的返回值；包裹调用方的 try/finally 负责回收这一次
   * 调用被授予的权限，所以审批不会活到下一次调用。
   */
  private async executeAndReport(params: {
    signal?: AbortSignal;
    invocation: ToolInvocation
    execInvocation: ToolInvocation
    adapter: ToolAdapter
    server: string
    tool: string
    cardId: string
    callKey: string
    callId?: string
    assistantMessageId: string
  }): Promise<unknown> {
    const { invocation, execInvocation, adapter, server, tool, cardId, callKey, callId, assistantMessageId } = params;
    const args = invocation.args as Record<string, unknown> | undefined;

    const cfg = await getAgentExperienceConfig();
    // Only reads are replayable: a timeout after a write, shell command, or
    // unknown MCP operation does not tell us whether the side effect happened.
    // The read-replay budget stays in the experience config; the run settings'
    // retry budget is the model-step one and is never pooled into tool replay.
    const readOnlyRetry = isReplayableRead(server, tool);
    const maxRetries = readOnlyRetry && typeof cfg.maxToolRetries === 'number'
      ? Math.max(0, Math.min(5, cfg.maxToolRetries))
      : 0;

    const toolId = { server, tool };

    const isRetryable = (message: string): boolean => {
      const m = String(message || '').toLowerCase();
      // 常见瞬态失败：超时/网络抖动/后端忙
      if (m.includes('timeout') || m.includes('timed out') || m.includes('超时')) return true;
      if (m.includes('econnreset') || m.includes('etimedout') || m.includes('network')) return true;
      // Design B: retry transport drops and temporary 502/503/504 - 429 is a
      // rate limit, not a transient failure, and is deliberately not retried.
      if (m.includes('502') || m.includes('503') || m.includes('504')) return true;
      // 偶发：资源占用/锁
      if (m.includes('ebusy') || m.includes('resource busy') || m.includes('temporarily')) return true;
      return false;
    };

    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

    let attempt = 0;
    let lastErr = '';
    while (attempt <= maxRetries) {
      if (this.coordinator.isMessageCancelled(assistantMessageId)) {
        this.coordinator.markToolCallComplete(callKey, 'failed');
        return { skipped: true, reason: 'CANCELLED', messageId: assistantMessageId };
      }
      if (this.coordinator.isToolCardCancelled(assistantMessageId, cardId)) {
        this.coordinator.markToolCallComplete(callKey, 'failed');
        return { skipped: true, reason: 'CARD_CANCELLED', messageId: assistantMessageId, cardId };
      }

      try {
        // The deadline is resolved per dispatch, after any approval: approval
        // time never counts against the execution deadline.
        const deadlineMs = await this.executionDeadlineMs(adapter, execInvocation);
        if (params.signal?.aborted) {
          this.coordinator.markToolCallComplete(callKey, 'failed');
          return { skipped: true, reason: 'CANCELLED', messageId: assistantMessageId };
        }
        const raw = await withExecutionDeadline(adapter.execute(execInvocation), deadlineMs, params.signal);
        const result: any = raw as any;

        // ok=false 但包含部分失败细节：不异常重试；直接标记为 error 并把细节回灌给模型/用户
        if (result && typeof result === 'object' && typeof result.ok === 'boolean' && result.ok === false && isNonFatalNonOkResult(toolId, result)) {
          const extra = buildHelpfulNonOkMessage(toolId, result);
          const enriched = {
            ...result,
            error: {
              code: 'TOOL_PARTIAL_FAILURE',
              message: extra.message,
              hints: extra.hints,
              server,
              tool,
            },
          };

          markError({ assistantMessageId, server, tool, cardId }, extra.message);
          try {
            await appendWorkspaceToolStep({
              conversationId: invocation.conversationId,
              assistantMessageId,
              cardId,
              callId,
              server,
              tool,
              args: (execInvocation.args || args || {}) as any,
              result: enriched,
            });
          } catch {
            // ignore
          }
          this.coordinator.markToolCallComplete(callKey, 'completed');
          return enriched;
        }

        const failure = detectFatalFailure(toolId, result);
        if (this.coordinator.isToolCardCancelled(assistantMessageId, cardId)) {
          this.coordinator.markToolCallComplete(callKey, 'failed');
          return { skipped: true, reason: 'CARD_CANCELLED', messageId: assistantMessageId, cardId };
        }
        if (failure) {
          // A structured failure said exactly what went wrong. Passing it on
          // unchanged keeps stdout/stderr, exit codes and edit candidates
          // visible; re-throwing here used to erase them and reclassify a known
          // failure as an unknown side effect.
          const failed = markKnownFailure(toolId, result, failure);
          markError({ assistantMessageId, server, tool, cardId }, failure);
          try {
            await appendWorkspaceToolStep({
              conversationId: invocation.conversationId,
              assistantMessageId,
              cardId,
              callId,
              server,
              tool,
              args: (execInvocation.args || args || {}) as any,
              result: failed,
            });
          } catch {
            // ignore
          }
          this.coordinator.markToolCallComplete(callKey, 'failed');
          return failed;
        }
        markSuccess({ assistantMessageId, server, tool, cardId }, result);
        try {
          await appendWorkspaceToolStep({
            conversationId: invocation.conversationId,
            assistantMessageId,
            cardId,
            callId,
            server,
            tool,
            args: (execInvocation.args || args || {}) as any,
            result,
          });
        } catch {
          // ignore
        }
        this.coordinator.markToolCallComplete(callKey, 'completed');
        return result;
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        if (this.coordinator.isToolCardCancelled(assistantMessageId, cardId)) {
          this.coordinator.markToolCallComplete(callKey, 'failed');
          return { skipped: true, reason: 'CARD_CANCELLED', messageId: assistantMessageId, cardId };
        }
        const canRetry = !params.signal?.aborted && attempt < maxRetries && isRetryable(lastErr);
        if (canRetry) {
          attempt += 1;
          // 轻量退避，避免立即撞同样的错误
          await sleep(300 * attempt);
          continue;
        }

        // 最终失败：返回“可行动”的结构化错误，避免 AI 乱猜
        // A deadline hit on a call whose side effect is unknown must not read
        // as "retry this": the model is told to verify, never to replay.
        const timedOutUncertain = e instanceof ToolDeadlineError && !readOnlyRetry;
        const hints = timedOutUncertain
          ? [
              `The call exceeded its ${e.deadlineMs}ms execution deadline and its side effect is unknown.`,
              'Do not replay this call. Verify the target state with a read-only call before deciding the next step.',
            ]
          : buildFatalErrorHints(toolId, lastErr);
        const summary = {
          ok: false,
          // 保持兼容：仍提供扁平字段（旧逻辑可能读取它们）
          error: 'TOOL_EXEC_FAILED',
          message: lastErr,
          attempts: attempt + 1,
          maxRetries,
          hints,
          // 新增：结构化错误（便于 UI/模型直接读懂）
          errorDetails: {
            code: readOnlyRetry ? 'TOOL_EXEC_FAILED' : 'TOOL_RESULT_UNKNOWN',
            message: lastErr,
            hints,
            attempts: attempt + 1,
            maxRetries,
            server,
            tool,
          },
          resultStatus: readOnlyRetry ? 'failed' : 'unknown',
        };
        markError({ assistantMessageId, server, tool, cardId }, lastErr);
        try {
          await appendWorkspaceToolStep({
            conversationId: invocation.conversationId,
            assistantMessageId,
            cardId,
            callId,
            server,
            tool,
            args: (execInvocation.args || args || {}) as any,
            result: summary,
          });
        } catch {
          // ignore
        }
        this.coordinator.markToolCallComplete(callKey, 'failed');
        return summary;
      }
    }

    // 理论上不会走到这里
    const hints = buildFatalErrorHints(toolId, lastErr || 'Unknown error');
    const summary = {
      ok: false,
      error: 'TOOL_EXEC_FAILED',
      message: lastErr || 'Unknown error',
      attempts: maxRetries + 1,
      maxRetries,
      hints,
      errorDetails: {
        code: 'TOOL_EXEC_FAILED',
        message: lastErr || 'Unknown error',
        hints,
        attempts: maxRetries + 1,
        maxRetries,
        server,
        tool,
      },
    };
    markError({ assistantMessageId, server, tool, cardId }, summary.message);
    this.coordinator.markToolCallComplete(callKey, 'failed');
    return summary;
  }

  /**
   * 文件系统门：把路径解析成真实目标、按 allowlist 与免问状态决定放行还是发审批卡片，
   * 再把用户的回答换成这一次调用真正需要的授予。判定本身在 policy/，这里只做读 store、
   * 等用户、落盘这些副作用。解析或授予失败统一回 FILESYSTEM_GATE_FAILED，与原实现一致：
   * 不把异常吞成"没这回事"。
   */
  /**
   * Resolve the conversation's working directory independently from permission.
   * Only an app-managed session folder contributes an implicit scoped grant.
   */
  private async resolveResolveDirs(invocation: ToolInvocation): Promise<{
    directories: AllowlistDirectory[]
    dirs: AllowlistDirectory[]
    workingDir?: string
    sessionWorkDir?: string
  }> {
    const allowlist = useFilesystemAllowlistStore.getState();
    await allowlist.load();
    const dirsForResolve = [...allowlist.directories] as AllowlistDirectory[];
    const { useConversationAttachmentStore } = await import('@/store/conversationAttachmentStore');
    const attachments = useConversationAttachmentStore.getState();
    const workingDir = attachments.getWorkingDir(invocation.conversationId);
    const sessionWorkDir = workingDir && !attachments.getMountedDir(invocation.conversationId) ? workingDir : undefined;
    if (sessionWorkDir) {
      dirsForResolve.unshift({
        id: `session:${invocation.conversationId}:workdir`,
        path: sessionWorkDir,
        alias: 'WorkDir',
        permissions: { read: true, write: true, create: true, delete: false },
        source: 'workdir',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    return { directories: allowlist.directories, dirs: dirsForResolve, workingDir, sessionWorkDir };
  }

  private async filesystemGate(params: {
    invocation: ToolInvocation
    server: string
    tool: string
    cardId: string
    callKey: string
    callId?: string
    assistantMessageId: string
  }): Promise<
    | { kind: 'ready'; invocation: ToolInvocation; sessionWorkDir?: string; grants: CallScopedGrant[] }
    | { kind: 'halted'; result: unknown }
  > {
    const { invocation, server, tool, cardId, callKey, callId, assistantMessageId } = params;
    const args = invocation.args as Record<string, unknown> | undefined;
    let nextInvocation = invocation;
    let sessionWorkDir: string | undefined;
    const grants: CallScopedGrant[] = [];

    const op = filesystemOp(tool);

    // 不带任何路径参数的文件系统调用不走解析、不读 allowlist、也不进审批——与原行为一致。
    if (hasFilesystemPaths(args)) {
      try {
        const resolvedDirs = await this.resolveResolveDirs(invocation);
        const dirsForResolve = resolvedDirs.dirs;
        const { workingDir } = resolvedDirs;
        sessionWorkDir = resolvedDirs.sessionWorkDir;

        // Keep the backend in step with the user's persistent settings only.
        // The session working directory travels as a call-scoped grant below,
        // so it never becomes a lasting backend authorization.
        try {
          await syncFilesystemAllowlistToBackend(resolvedDirs.directories as any);
        } catch {
          // ignore: best-effort sync
        }

        const resolution = resolveFilesystemCall({
          invocation, cardId, directories: dirsForResolve as AllowlistDirectory[], workingDir,
        });

        // 别名没解析出来（未授权/拼错）或路径解析不了：直接给出结构化错误，
        // 不把原始字符串交给后端——那正是字面量 "@WorkDir" 目录的由来。
        if (resolution.kind === 'reject') {
          return halt(await this.rejectUnresolvedAlias({
            assistantMessageId, conversationId: invocation.conversationId, server, tool, cardId, callKey, callId,
            args: (args || {}) as any,
            alias: resolution.alias,
            reason: resolution.reason,
          }));
        }

        nextInvocation = resolution.invocation;

        // 主路径与其命中的目录：权限检查与授权卡片都从这里取。
        const primaryAbsolutePath = resolution.primaryPath;

        const forceApproval = op === 'delete';
        // The user's chosen trust level decides whether this call may ask.
        // "unrestricted" skips the prompt; the backend still validates every
        // path it receives.
        const accessLevel = await resolveAccess('fs', invocation.conversationId);
        const sessionDirectory = getConversationDirectoryGrant(invocation.conversationId, primaryAbsolutePath, op);
        // Allowlisted operations already skip routine prompts. Automatic mode
        // must not convert a filesystem scope prompt into a new path grant.
        const unrestricted = accessLevel === 'unrestricted' || !!sessionDirectory;
        const policy = decideFilesystemCall({
          op, primaryPath: primaryAbsolutePath, directory: resolution.directory, unrestricted,
        });
        const needsCallGrant = policy.needsCallGrant;
        let approved = false;
        let decision: ApprovalDecision = 'once';
        let approvalRevision: number | undefined;

        if (policy.kind === 'ask') {
          // "以后都允许" is only meaningful for a folder we can grant, so a
          // delete reports its parent but never offers that choice.
          const approvableDirectory = policy.approvableDirectory;
          // 看着和策略里的 approvableDirectory 是同一个表达式，但它多一层归一，且只喂给
          // 模型可见的拒绝文案。复用策略那份要么改动授权路径（安全相关），要么改动模型
          // 文案（契约禁止），都比容忍这点重复更贵，所以两边各算各的。
          const suggestDir = normalizeSlashPath(resolution.directory?.path) || dirnameOf(primaryAbsolutePath);
          const approval = await this.requestApproval({
            assistantMessageId, conversationId: invocation.conversationId,
            server, tool, cardId, callKey, callId,
            args: (args || {}) as Record<string, unknown>,
            scope: { operation: op, path: primaryAbsolutePath, directory: approvableDirectory || undefined },
            approvalScope: { kind: 'filesystem', op, path: primaryAbsolutePath,
              directory: approvableDirectory },
            denyMessage: `用户拒绝授权此文件系统操作（${op}）：${suggestDir || primaryAbsolutePath}`,
            denyFs: { op, inputPath: resolution.requestedPath, resolvedPath: primaryAbsolutePath, suggestDir },
          });
          if (approval.kind === 'halted') return halt(approval.result);
          approved = true;
          decision = approval.answer;
          approvalRevision = approval.revision;

          // Turn the user's choice into trust that lasts as long as they asked
          // for: "always" joins the persistent allowlist (never with delete),
          // "unrestricted" remembers this scope until the session grant is revoked.
          const promotion = planFilesystemPromotion({
            answer: decision, approvableDirectory, isDelete: forceApproval,
          });
          if (promotion.rememberDirectory) {
            try {
              const { ensureAllowlistedDirectory } = await import('@/lib/filesystemAllowlist/autoAuthorize');
              await ensureAllowlistedDirectory({
                path: promotion.rememberDirectory,
                source: 'manual',
                permissions: EVERYDAY_DIRECTORY_PERMISSIONS,
              });
            } catch (error) {
              console.warn('[ToolExecutionPipeline] remembering directory failed:', error);
            }
          }
        }

        // Anything the persistent allowlist does not cover needs a grant for
        // this call, whether the user approved one call or turned prompts off.
        if (needsCallGrant && (approved || unrestricted)) {
          try {
            const hasDirArg = typeof (args as any)?.dir === 'string';
            const dirScopedByTool = isDirectoryScopedFilesystemTool(tool);
            // A delete is bound to the exact target. Writes and creates need
            // the containing directory because the file may not exist yet.
            // Re-grant the original authorized root, never a symlink's new target.
            const grantPath = sessionDirectory?.path
              || (hasDirArg || dirScopedByTool || op === 'delete' ? primaryAbsolutePath : dirnameOf(primaryAbsolutePath));
            grants.push({
              path: grantPath,
              expectedCanonicalPath: sessionDirectory?.path,
              onGranted: decision === 'unrestricted' ? (canonicalPath) => {
                if (canonicalPath) useConversationAccessStore.getState().grantDirectory(invocation.conversationId, {
                  path: canonicalPath, operations: op === 'delete' ? ['delete'] : ['read', 'write', 'create'], recursive: op !== 'delete',
                }, approvalRevision);
              } : undefined,
              permissions: {
                read: op === 'read' || op === 'delete',
                write: op === 'write',
                create: op === 'create',
                delete: op === 'delete',
              },
            });
          } catch {
            // ignore: best-effort
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        markError({ assistantMessageId, server, tool, cardId }, msg);
        this.coordinator.markToolCallComplete(callKey, 'failed');
        const gateFailed = {
          ok: false,
          error: {
            code: 'FILESYSTEM_GATE_FAILED',
            message: msg,
            server,
            tool,
            args: args || {},
          },
        };
        try {
          await appendWorkspaceToolStep({
            conversationId: invocation.conversationId,
            assistantMessageId,
            cardId,
            callId,
            server,
            tool,
            args: args || {},
            result: gateFailed,
          });
        } catch {
          // ignore
        }
        return halt(gateFailed);
      }
    }

    return { kind: 'ready', invocation: nextInvocation, sessionWorkDir, grants };
  }

  /**
   * shell_executor 的前置解析：workingDir 与 command 里的 @WorkDir / @Alias 换成真实
   * 路径，好让审批卡片和后端看到同一个目录。解析本身是 best-effort，失败就保持原参数，
   * 交给后面的校验与授权处理；但替换后仍残留的别名既不是路径也不是命令，必须在这里挡掉，
   * 否则 `cd @WorkDir` 会创建出一个字面量目录。
   */
  private async prepareShellCall(params: {
    invocation: ToolInvocation
    server: string
    tool: string
    cardId: string
    callKey: string
    callId?: string
    assistantMessageId: string
  }): Promise<{ kind: 'ready'; invocation: ToolInvocation; sessionWorkDir?: string } | { kind: 'halted'; result: unknown }> {
    const { invocation, server, tool, cardId, callKey, callId, assistantMessageId } = params;
    const args = invocation.args as Record<string, unknown> | undefined;
    let nextInvocation = invocation;
    let sessionWorkDir: string | undefined;

    try {
      const resolvedDirs = await this.resolveResolveDirs(invocation);
      const dirsForResolve = resolvedDirs.dirs;
      const shellWorkDir = resolvedDirs.workingDir;
      sessionWorkDir = resolvedDirs.sessionWorkDir;

      const execArgs: Record<string, unknown> = { ...(args || {}) };

      // 解析 workingDir 参数中的别名
      const workingDirInput = typeof (args as any)?.workingDir === 'string' ? String((args as any).workingDir) : '';
      if (workingDirInput) {
        const shellResolved = resolveAllowlistPath({ inputPath: workingDirInput, directories: dirsForResolve as any, workingDir: shellWorkDir });
        execArgs.workingDir = shellResolved.absolutePath;
      } else if (shellWorkDir) {
        // The tool description promises @WorkDir as the default. Resolving it
        // here, before the approval gate, means the card and the backend see
        // the same directory instead of the backend falling back silently.
        execArgs.workingDir = shellWorkDir;
      }

      // 解析 command 参数中的 @WorkDir / @Alias 别名
      const commandInput = typeof (args as any)?.command === 'string' ? String((args as any).command) : '';
      if (commandInput && commandInput.includes('@')) {
        let resolvedCommand = commandInput;
        // 替换 @WorkDir 别名（支持 @WorkDir、@WorkDir/、@WorkDir\）
        if (shellWorkDir) {
          // 使用全局替换，支持多种后缀形式
          resolvedCommand = resolvedCommand.replace(/@WorkDir(?=[\/\\]|$|\s|"|')/gi, () => shellWorkDir);
        }
        // 替换其他 @Alias 别名（格式：@AliasName 或 @AliasName/path）
        for (const dir of dirsForResolve) {
          if (dir.alias && dir.path) {
            const aliasName = String(dir.alias);
            // 使用动态正则，匹配 @AliasName 后跟路径分隔符、空白、引号或字符串结尾
            const pattern = new RegExp(`@${aliasName}(?=[/\\\\]|$|\\s|"|')`, 'g'); // eslint-disable-line no-useless-escape
            resolvedCommand = resolvedCommand.replace(pattern, String(dir.path).replace(/\\/g, '/'));
          }
        }
        if (resolvedCommand !== commandInput) {
          execArgs.command = resolvedCommand;
        }
      }

      // An alias that survived substitution is not a path and not a command:
      // refuse it here so nothing creates a literal "@WorkDir" folder.
      const unresolved = findUnresolvedAliasInValues([
        execArgs.workingDir,
        typeof execArgs.command === 'string' ? execArgs.command : '',
      ]);
      if (unresolved) {
        return { kind: 'halted', result: await this.rejectUnresolvedAlias({
          assistantMessageId, conversationId: invocation.conversationId,
          server, tool, cardId, callKey, callId, args: (args || {}) as any, alias: unresolved,
          sessionWorkDir: shellWorkDir }) };
      }

      nextInvocation = new ToolInvocation({
        assistantMessageId: invocation.assistantMessageId,
        conversationId: invocation.conversationId,
        server: invocation.server,
        tool: invocation.tool,
        args: execArgs,
        provider: invocation.provider,
        model: invocation.model,
        historyForLlm: invocation.historyForLlm,
        originalUserContent: invocation.originalUserContent,
        callId: invocation.callId,
        cardId,
        lockKey: invocation.lockKey,
        providerData: invocation.providerData,
        planOnly: invocation.planOnly,
      });
    } catch (error) {
      // Never execute with a fallback cwd when the requested directory failed to resolve.
      return { kind: 'halted', result: await this.rejectUnresolvedAlias({
        assistantMessageId, conversationId: invocation.conversationId,
        server, tool, cardId, callKey, callId, args: args ?? {}, alias: '',
        reason: error instanceof Error ? error.message : String(error),
      }) };
    }

    return { kind: 'ready', invocation: nextInvocation, sessionWorkDir };
  }

  /**
   * Refuses a call whose path or command still carries an unresolved `@Alias`.
   *
   * Passing it on is how a command like `cd @WorkDir` created a literal
   * `@WorkDir` folder, so this returns a structured result the model can act on
   * and never dispatches to an adapter.
   */
  private async rejectUnresolvedAlias(params: {
    assistantMessageId: string;
    conversationId: string;
    server: string;
    tool: string;
    cardId: string;
    callKey: string;
    callId?: string;
    args: Record<string, unknown>;
    alias: string;
    reason?: string;
    sessionWorkDir?: string;
  }): Promise<unknown> {
    const label = params.alias || '未知别名';
    const message = params.reason
      ? `${params.reason}（路径里的别名为 ${label}）`
      : `${label} 未被解析：该别名没有对应的已授权目录。`;
    const hint = params.sessionWorkDir
      ? `可以用相对路径，或直接用 @WorkDir（当前指向 ${params.sessionWorkDir}）。`
      : '可以用绝对路径，或让用户先附加一个目录再使用 @WorkDir。';

    const failure = {
      ok: false,
      error: {
        code: 'UNRESOLVED_ALIAS',
        message: `${message} ${hint}`,
        alias: params.alias || undefined,
        server: params.server,
        tool: params.tool,
      },
      resultStatus: 'failed' as const,
    };

    markError({ assistantMessageId: params.assistantMessageId, server: params.server, tool: params.tool,
      cardId: params.cardId }, failure.error.message);
    this.coordinator.markToolCallComplete(params.callKey, 'failed');
    try {
      await appendWorkspaceToolStep({
        conversationId: params.conversationId,
        assistantMessageId: params.assistantMessageId,
        cardId: params.cardId,
        callId: params.callId,
        server: params.server,
        tool: params.tool,
        args: params.args,
        result: failure,
      });
    } catch {
      // ignore
    }
    return failure;
  }
}

