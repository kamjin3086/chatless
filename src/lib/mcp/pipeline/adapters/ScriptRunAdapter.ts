import { invoke } from '@tauri-apps/api/core';
import {
  isScriptTool,
  SCRIPT_MAX_SOURCE_BYTES,
  SCRIPT_MAX_TIMEOUT_MS,
  SCRIPT_SERVER,
  type ScriptRunReceipt,
} from '@/lib/mcp/nativeTools/androidScript';
import {
  cancelScriptJobs,
  isScriptExecutionEnabled,
  isScriptNetworkEnabled,
} from '@/lib/mcp/scriptGrant';
import { isAndroidTauri } from '@/lib/utils/runtimePlatform';
import type { ToolAdapter } from '../ToolAdapter';
import type { ToolInvocation } from '../ToolInvocation';

/**
 * Routes `script__run` to the embedded QuickJS engine (#324).
 *
 * The execution grant is re-checked here even though the contribution's
 * availability already hides the tool when it is off: a grant revoked while a
 * step was in flight must not execute, and a stale tool list must not either.
 * A missing receipt is an unknown side effect - the snippet may have written
 * workspace or attached-root files (#325) - so it throws into the pipeline's
 * unknown-effect path instead of reporting a failure the engine never gave us.
 */
export class ScriptRunAdapter implements ToolAdapter {
  readonly server = SCRIPT_SERVER;

  canHandle(invocation: ToolInvocation): boolean {
    return isScriptTool(invocation.server, invocation.tool) && isAndroidTauri();
  }

  /**
   * A stopped message must not leave the engine running: the registry holds
   * one cancel token per active job for this conversation.
   */
  cancelRunning(invocation: ToolInvocation): Promise<void> {
    return cancelScriptJobs(invocation.conversationId).then(() => undefined);
  }

  async execute(invocation: ToolInvocation): Promise<unknown> {
    const args = (invocation.args ?? {}) as {
      source?: unknown;
      timeoutMs?: unknown;
    };
    if (typeof args.source !== 'string' || args.source.length === 0) {
      return {
        ok: false,
        error: {
          code: 'INVALID_SOURCE',
          message:
            'script__run needs a non-empty `source` string with the JavaScript to run.',
        },
      };
    }
    if (args.source.length > SCRIPT_MAX_SOURCE_BYTES) {
      return {
        ok: false,
        error: {
          code: 'SOURCE_TOO_LARGE',
          message: `script__run source exceeds ${SCRIPT_MAX_SOURCE_BYTES} bytes.`,
        },
      };
    }
    if (!(await isScriptExecutionEnabled(invocation.conversationId))) {
      return {
        ok: false,
        error: {
          code: 'SCRIPT_GRANT_REQUIRED',
          message:
            'Script execution is disabled for this conversation. Enable it in Settings > Security, or ask the user to grant it.',
        },
      };
    }
    const networkEnabled = await isScriptNetworkEnabled(
      invocation.conversationId,
    );
    const timeoutMs =
      typeof args.timeoutMs === 'number' &&
      Number.isInteger(args.timeoutMs) &&
      args.timeoutMs > 0
        ? Math.min(args.timeoutMs, SCRIPT_MAX_TIMEOUT_MS)
        : undefined;

    const receipt = await invoke<ScriptRunReceipt>('script_run', {
      payload: {
        conversationId: invocation.conversationId,
        source: args.source,
        timeoutMs,
        networkEnabled,
      },
    }).catch(() => undefined);
    if (receipt === undefined) {
      throw new Error(
        'The script run could not be confirmed. It may have written files; do not retry automatically.',
      );
    }
    return receipt;
  }
}
