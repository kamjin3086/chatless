/**
 * The script adapter (#324): argument bounds, the grant re-check, and the
 * unknown-side-effect rule. A missing receipt is not a failure - the snippet
 * may have written workspace files - so it throws into the pipeline's
 * unknown-effect path instead of inventing an outcome.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolInvocation } from '../../ToolInvocation';
import { decodeTextCall } from '@/lib/llm/adapters/decodeTextCall';
import { CLOCK_BODY } from '@/lib/llm/providers/__tests__/clockFrames';
import { SCRIPT_RUN_TOOL_DEFINITION } from '@/lib/mcp/nativeTools/androidScript';
import { ScriptRunAdapter } from '../ScriptRunAdapter';
import { SCRIPT_SERVER } from '@/lib/mcp/nativeTools/androidScript';

const probes = vi.hoisted(() => ({
  invoke: vi.fn(),
  granted: vi.fn(),
  network: vi.fn(),
  platform: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: probes.invoke }));
vi.mock('@/lib/mcp/scriptGrant', () => ({
  isScriptExecutionEnabled: probes.granted,
  isScriptNetworkEnabled: probes.network,
  cancelScriptJobs: probes.cancel,
}));
vi.mock('@/lib/utils/runtimePlatform', () => ({
  isAndroidTauri: probes.platform,
}));

function invocation(args: Record<string, unknown>, tool = 'run') {
  return new ToolInvocation({
    provider: 'openai-compatible',
    model: 'gpt-fixture',
    historyForLlm: [],
    originalUserContent: 'q',
    assistantMessageId: 'run-x',
    conversationId: 'conv-x',
    server: SCRIPT_SERVER,
    tool,
    args,
  });
}

describe('ScriptRunAdapter', () => {
  beforeEach(() => {
    probes.invoke.mockReset();
    probes.granted.mockReset();
    probes.network.mockReset();
    probes.platform.mockReset();
    probes.cancel.mockReset();
    probes.platform.mockReturnValue(true);
    probes.granted.mockResolvedValue(true);
    probes.network.mockResolvedValue(false);
  });

  it.each([
    CLOCK_BODY,
    '<use_mcp_tool><server_name>script</server_name><tool_name>script__run</tool_name><arguments>{"code":"clock.now()"}</arguments></use_mcp_tool>',
  ])(
    'routes the phone text protocol into script_run only after a grant check: %s',
    async (raw) => {
      const calls = decodeTextCall(raw, [
        {
          name: 'script__run',
          parameters: (
            SCRIPT_RUN_TOOL_DEFINITION.input_schema as { schema: unknown }
          ).schema,
        },
      ]);
      expect(calls).toEqual([
        { server: 'script', tool: 'run', args: { source: 'clock.now()' } },
      ]);
      const request = invocation(calls[0].args!, calls[0].tool);
      const adapter = new ScriptRunAdapter();
      expect(adapter.canHandle(request)).toBe(true);
      probes.granted.mockResolvedValueOnce(false);
      expect(await adapter.execute(request)).toMatchObject({
        ok: false,
        error: { code: 'SCRIPT_GRANT_REQUIRED' },
      });
      expect(probes.invoke).not.toHaveBeenCalled();
      probes.invoke.mockResolvedValue({ ok: true, result: { unixMs: 42 } });
      expect(await adapter.execute(request)).toMatchObject({
        ok: true,
        result: { unixMs: 42 },
      });
      expect(probes.invoke).toHaveBeenCalledWith('script_run', {
        payload: expect.objectContaining({
          source: 'clock.now()',
          networkEnabled: false,
        }),
      });
    },
  );

  it('only handles the script server on the phone', () => {
    const adapter = new ScriptRunAdapter();
    expect(adapter.canHandle(invocation({ source: '1' }))).toBe(true);
    expect(adapter.canHandle(invocation({ source: '1' }, 'list'))).toBe(false);
    probes.platform.mockReturnValue(false);
    expect(adapter.canHandle(invocation({ source: '1' }))).toBe(false);
  });

  it('refuses a missing or oversized source without invoking', async () => {
    const adapter = new ScriptRunAdapter();
    for (const args of [
      {},
      { source: '' },
      { source: 'x'.repeat(256 * 1024 + 1) },
    ]) {
      const result = (await adapter.execute(invocation(args))) as {
        ok: boolean;
        error: { code: string };
      };
      expect(result.ok).toBe(false);
      expect(result.error.code).not.toBe('SCRIPT_GRANT_REQUIRED');
    }
    expect(probes.invoke).not.toHaveBeenCalled();
  });

  it('refuses a revoked or missing grant with SCRIPT_GRANT_REQUIRED', async () => {
    probes.granted.mockResolvedValue(false);
    const adapter = new ScriptRunAdapter();
    const result = (await adapter.execute(invocation({ source: '1 + 1' }))) as {
      ok: boolean;
      error: { code: string };
    };
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('SCRIPT_GRANT_REQUIRED');
    expect(probes.invoke).not.toHaveBeenCalled();
  });

  it('passes the receipt through and clamps the timeout', async () => {
    probes.invoke.mockResolvedValue({ ok: true, result: 2 });
    const adapter = new ScriptRunAdapter();
    const result = await adapter.execute(
      invocation({ source: '1 + 1', timeoutMs: 999_999 }),
    );
    expect(result).toEqual({ ok: true, result: 2 });
    expect(probes.invoke).toHaveBeenCalledWith('script_run', {
      payload: {
        conversationId: 'conv-x',
        source: '1 + 1',
        timeoutMs: 120_000,
        networkEnabled: false,
      },
    });
  });

  it('passes the independent network grant to the engine', async () => {
    probes.network.mockResolvedValue(true);
    probes.invoke.mockResolvedValue({ ok: true, result: 'ok' });
    const adapter = new ScriptRunAdapter();
    await adapter.execute(
      invocation({ source: 'fetch("https://example.test")' }),
    );
    expect(probes.invoke).toHaveBeenCalledWith('script_run', {
      payload: {
        conversationId: 'conv-x',
        source: 'fetch("https://example.test")',
        timeoutMs: undefined,
        networkEnabled: true,
      },
    });
  });

  it('still requires script execution when only network is granted', async () => {
    probes.granted.mockResolvedValue(false);
    probes.network.mockResolvedValue(true);
    const adapter = new ScriptRunAdapter();
    const result = (await adapter.execute(invocation({ source: '1' }))) as {
      ok: boolean;
      error: { code: string };
    };
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('SCRIPT_GRANT_REQUIRED');
    expect(probes.invoke).not.toHaveBeenCalled();
  });

  it('cancelRunning cancels the jobs of this conversation', async () => {
    probes.cancel.mockResolvedValue(1);
    const adapter = new ScriptRunAdapter();
    await adapter.cancelRunning!(invocation({ source: '1 + 1' }));
    expect(probes.cancel).toHaveBeenCalledWith('conv-x');
  });

  it('throws on an unconfirmable run so the pipeline pauses on unknown effect', async () => {
    probes.invoke.mockRejectedValue(new Error('command missing'));
    const adapter = new ScriptRunAdapter();
    await expect(adapter.execute(invocation({ source: '1' }))).rejects.toThrow(
      /could not be confirmed/,
    );
  });
});
