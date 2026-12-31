/**
 * Stopping a run must stop the work (#324): a script that outlives its
 * message burns memory and workspace writes nobody asked for. The pipeline
 * tells adapters that own background jobs to stop them when the signal
 * aborts; adapters without the hook keep the old behaviour untouched.
 */
import { describe, expect, it, vi } from 'vitest';
import { ToolExecutionPipeline } from '../ToolExecutionPipeline';
import { ToolInvocation } from '../ToolInvocation';
import type { ToolAdapter } from '../ToolAdapter';

vi.mock('@/lib/agentWorkspace/manifestService', () => ({
  appendWorkspaceToolStep: async () => {},
}));
vi.mock('../ToolCardUpdater', () => ({
  markError: vi.fn(),
  markPendingAuth: vi.fn(),
  markSuccess: vi.fn(),
}));

function invocation(): ToolInvocation {
  return new ToolInvocation({
    provider: 'openai-compatible',
    model: 'fixture',
    historyForLlm: [],
    originalUserContent: 'run something',
    conversationId: 'conv-abort',
    assistantMessageId: 'msg-abort',
    callId: 'call-abort',
    server: 'script',
    tool: 'run',
    args: { source: '1 + 1' },
  });
}

function stubAdapter(
  execute: () => Promise<unknown>,
  cancelRunning?: ToolAdapter['cancelRunning'],
): ToolAdapter {
  return {
    server: 'script',
    canHandle: () => true,
    execute,
    ...(cancelRunning ? { cancelRunning } : {}),
  };
}

describe('stopping a run cancels in-flight script work (#324)', () => {
  it('calls the adapter cancel hook when the signal aborts mid-run', async () => {
    const cancelRunning = vi.fn().mockResolvedValue(undefined);
    let release: (value: unknown) => void = () => {};
    const stuck = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const pipeline = new ToolExecutionPipeline({
      adapters: [stubAdapter(() => stuck, cancelRunning)],
    });
    const controller = new AbortController();
    const runPromise = pipeline.run(invocation(), controller.signal);
    // Let the pipeline reach execute, then stop the message.
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    release({ ok: true, result: 2 });
    await runPromise;
    expect(cancelRunning).toHaveBeenCalledTimes(1);
  });

  it('leaves adapters without the hook alone', async () => {
    const pipeline = new ToolExecutionPipeline({
      adapters: [stubAdapter(async () => ({ ok: true, result: 1 }))],
    });
    const controller = new AbortController();
    const runPromise = pipeline.run(invocation(), controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const result = await runPromise;
    expect(result).toBeDefined();
  });
});
